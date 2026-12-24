/**
 * GH-1392 M3.3a — Pick recovery on a phone. One stored save, settled by asking the server what happened. Only the worker
 * can try again (D7): that asks first, and repeats exactly the same request only when it is safe. Server proof: tests/integration/wms/phone-pick-1392.test.ts.
 * The computer's side is pinned by tests/unit/ui/wms/WmsOperationsPage.pick-recovery-*.
 */
import { createPickRecoveryOver, readPendingPick, type PickHttp, type PickPendingDraft } from '../../../../modules/wms/src/ui/pickPendingRecovery';
import { isUncertainPickOutcome } from '../../../../modules/wms/src/ui/pages/PickSessionPage';
import { PhoneError } from '../../../../apps/frontend/src/phone/phoneApi';
import { saveUnconfirmed, whatIsSaved } from '../../../../apps/frontend/src/phone/savedWork';

const [BATCH, LINE, VARIANT, ALLOCATION, CLAIM] = [1, 2, 3, 4, 5].map(n => `${n}2345678-1234-4234-8234-123456789abc`);
const scope = { shopId: 7, userId: 9 };
const item: any = { lasyncro_line_item_id: LINE, lasyncro_variant_id: VARIANT, reservation_allocation_id: ALLOCATION,
  location_code: 'C-12', quantity: 2, product_title: 'Wool Socks' };
const legacy = { ...item, reservation_allocation_id: null };
const pick = (of = item): PickPendingDraft => ({ kind: 'pick', item: of, body: { lasyncro_line_item_id: LINE, lasyncro_variant_id: VARIANT,
  ...(of.reservation_allocation_id ? { reservation_allocation_id: ALLOCATION } : {}), location_code: 'C-12', quantity_confirmed: 2 } });
const shortage: PickPendingDraft = { kind: 'exception', item, body: { lasyncro_line_item_id: LINE, lasyncro_variant_id: VARIANT,
  reservation_allocation_id: ALLOCATION, location_code: 'C-12', exception_type: 'short_pick', stage: 'pick', quantity_required: 2, quantity_found: 1 } };

/** The server's side: at most one record for the item. */
let recorded: { kind: string; body: any } | null;
let http: jest.Mocked<PickHttp>;
const noAnswer = () => new PhoneError();
const refused = (status: number, code: string) => new PhoneError(status, { code, error: code });
const receipt = () => {
  const { kind, body } = recorded!;
  const found = kind === 'pick' ? body.quantity_confirmed : body.quantity_found;
  return { status: 'recorded', operation_type: kind, pick_batch_id: BATCH, lasyncro_line_item_id: LINE, lasyncro_variant_id: VARIANT,
    operation_identity: kind === 'pick' ? `pick:${BATCH}:${body.reservation_allocation_id ?? LINE}` : `exception:${body.device_event_id}`,
    reservation_allocation_id: body.reservation_allocation_id ?? null, location_code: 'C-12', operator_id: 9, quantity_required: 2,
    quantity_confirmed: found, quantity_found: found, lasyncro_unit_ids: [], scan_id: 's1', inventory_movement_id: 'm1',
    pick_exception_id: kind === 'pick' ? null : 'e1', exception_type: body.exception_type ?? null,
    device_event_id: kind === 'pick' ? null : body.device_event_id };
};
const save = async (url: string, body: any) => {
  if (recorded) throw refused(409, 'PICK_SCAN_ALREADY_RECORDED');
  recorded = { kind: url.endsWith('/scan') ? 'pick' : 'exception', body };
  return { ok: true };
};
const recovery = () => createPickRecoveryOver(scope, http, isUncertainPickOutcome);
const stored = () => readPendingPick(7, 9, BATCH);

beforeEach(() => {
  localStorage.clear();
  recorded = null;
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_k: string, _o: object, run: any) => run({}) } });
  http = {
    get: jest.fn(async () => ({ pick_claim_generation: CLAIM, outcome: recorded ? receipt() : { status: 'unresolved', operation_identity: '' } })),
    post: jest.fn(save),
  };
});
const lose = (when: 'before' | 'after') => http.post.mockImplementationOnce(async (url, body) => {
  if (when === 'after') await save(url, body);
  throw noAnswer();
});

it.each([['pick', pick(), '/wms/pick/scan'], ['shortage', shortage, `/wms/batch/${BATCH}/exception`]])(
  'stores a %s before sending it, and forgets it once saved', async (_name, draft, url) => {
    let during: unknown;
    http.post.mockImplementationOnce(async (to, body) => { during = stored()?.body; return save(to, body); });
    await expect(recovery().submit(BATCH, CLAIM, draft)).resolves.toMatchObject({ status: 'recorded' });
    expect(http.post.mock.calls).toEqual([[url, during]]);
    expect(during).toMatchObject({ ...draft.body, pick_batch_id: BATCH, pick_claim_generation: CLAIM, device_event_id: expect.any(String) });
    expect(stored()).toBeNull();
  });

it('a saved pick whose answer was lost is found, and nothing is sent again (A5)', async () => {
  lose('after');
  await expect(recovery().submit(BATCH, CLAIM, pick())).resolves.toMatchObject({ status: 'recorded', receipt: { quantity_confirmed: 2 } });
  expect(http.post).toHaveBeenCalledTimes(1);
  expect(http.get.mock.calls[0]).toEqual([`/wms/batch/${BATCH}/pick-session`, expect.objectContaining({
    headers: { 'X-Pick-Claim-Generation': CLAIM }, params: expect.objectContaining({ operation_type: 'pick', reservation_allocation_id: ALLOCATION }) })]);
  expect(stored()).toBeNull();
});

it.each([['pick', pick()], ['shortage', shortage]])('a %s that never arrived waits for the worker, who sends the identical request (A6)', async (_name, draft) => {
  lose('before');
  await expect(recovery().submit(BATCH, CLAIM, draft)).resolves.toMatchObject({ status: 'unknown', needsHelp: false });
  // Asking again, also after a reload, sends nothing.
  for (let i = 0; i < 3; i++) await expect(recovery().settle(BATCH)).resolves.toMatchObject({ status: 'unknown' });
  expect(http.post).toHaveBeenCalledTimes(1);
  expect(saveUnconfirmed()).toBe(true);
  await expect(recovery().submit(BATCH, CLAIM, draft)).rejects.toThrow();
  await expect(recovery().tryAgain(stored()!)).resolves.toMatchObject({ status: 'recorded' });
  const [first, second] = http.post.mock.calls;
  expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  expect(http.post).toHaveBeenCalledTimes(2);
  expect(stored()).toBeNull();
});

it('the original arriving just before the repeat is one recorded pick (A7)', async () => {
  lose('before');
  await recovery().submit(BATCH, CLAIM, pick());
  const pending = stored()!;
  http.post.mockImplementationOnce(async (url, body) => { await save(url, body); return save(url, body); });
  await expect(recovery().tryAgain(pending)).resolves.toMatchObject({ status: 'recorded' });
  expect(stored()).toBeNull();
});

it('does not send again what turns out to be recorded, or what is no longer the stored save', async () => {
  lose('before');
  await recovery().submit(BATCH, CLAIM, pick());
  const pending = stored()!;
  recorded = { kind: 'pick', body: pending.body };
  await expect(recovery().tryAgain(pending)).resolves.toMatchObject({ status: 'recorded' });
  await expect(recovery().tryAgain(pending)).resolves.toEqual({ status: 'none' });
  expect(http.post).toHaveBeenCalledTimes(1);
});

it('without an answer about the first save, nothing is sent again', async () => {
  lose('before');
  await recovery().submit(BATCH, CLAIM, pick());
  http.get.mockRejectedValue(noAnswer());
  await expect(recovery().tryAgain(stored()!)).resolves.toMatchObject({ status: 'unknown', needsHelp: false });
  expect(http.post).toHaveBeenCalledTimes(1);
});

it('a line without a reservation is never repeated: the save is kept and the worker is pointed to help', async () => {
  lose('before');
  await expect(recovery().submit(BATCH, CLAIM, pick(legacy))).resolves.toMatchObject({ status: 'unknown', needsHelp: true });
  await expect(recovery().tryAgain(stored()!)).resolves.toMatchObject({ status: 'unknown', needsHelp: true });
  expect(http.post).toHaveBeenCalledTimes(1);
  expect(stored()).not.toBeNull();
});

it.each([[409, 'PHONE_TASK_NOT_ACTIVE'], [400, 'INVALID'], [401, 'PHONE_SESSION_ENDED']])('a refusal (%s %s) saved nothing and is not kept', async (status, code) => {
  http.post.mockRejectedValueOnce(refused(status, code));
  await expect(recovery().submit(BATCH, CLAIM, pick())).resolves.toMatchObject({ status: 'refused', error: { code } });
  expect(http.get).not.toHaveBeenCalled();
  expect(stored()).toBeNull();
});

it.each([[500, 'X'], [503, 'X'], [409, 'PICK_SCAN_OUTCOME_UNCERTAIN']])('%s %s is not a refusal: the save stays unknown', async (status, code) => {
  http.post.mockRejectedValueOnce(refused(status, code));
  await expect(recovery().submit(BATCH, CLAIM, pick())).resolves.toMatchObject({ status: 'unknown' });
  expect(stored()).not.toBeNull();
});

it('a refused repeat ends the wait only once the server also says nothing was recorded', async () => {
  lose('before');
  await recovery().submit(BATCH, CLAIM, pick());
  const read = http.get.getMockImplementation()!;
  http.get.mockImplementationOnce(read).mockRejectedValueOnce(noAnswer());
  http.post.mockRejectedValueOnce(refused(409, 'PHONE_TASK_NOT_ACTIVE'));
  await expect(recovery().tryAgain(stored()!)).resolves.toMatchObject({ status: 'unknown' });
  http.post.mockRejectedValueOnce(refused(409, 'PHONE_TASK_NOT_ACTIVE'));
  await expect(recovery().tryAgain(stored()!)).resolves.toMatchObject({ status: 'refused', error: { code: 'PHONE_TASK_NOT_ACTIVE' } });
  expect(stored()).toBeNull();
});

it('"recorded" counts only when the record is this save', async () => {
  lose('before');
  await recovery().submit(BATCH, CLAIM, pick());
  recorded = { kind: 'pick', body: { ...pick().body, quantity_confirmed: 1 } };
  await expect(recovery().tryAgain(stored()!)).resolves.toMatchObject({ status: 'unknown', needsHelp: true });
  expect(http.post).toHaveBeenCalledTimes(1);
  // Another claim's answer says nothing about this one.
  recorded = { kind: 'pick', body: pick().body };
  http.get.mockResolvedValueOnce({ pick_claim_generation: 'another', outcome: receipt() });
  await expect(recovery().settle(BATCH)).resolves.toMatchObject({ status: 'unknown' });
  expect(stored()).not.toBeNull();
});

it.each(['PICK_OWNERSHIP_REVOKED', 'PICK_GENERATION_STALE', 'PICK_BATCH_NOT_PICKING'])('when the claim is over (%s) the save is let go, and not called saved', async code => {
  lose('before');
  await recovery().submit(BATCH, CLAIM, pick());
  http.get.mockRejectedValueOnce(refused(409, code));
  await expect(recovery().settle(BATCH)).resolves.toMatchObject({ status: 'closed', code });
  expect(http.post).toHaveBeenCalledTimes(1);
  expect(stored()).toBeNull();
});

it('once the task left this phone, a save that was not recorded is let go; one that was is still found', async () => {
  for (const when of ['before', 'after'] as const) {
    recorded = null;
    lose('before');
    await recovery().submit(BATCH, CLAIM, pick());
    if (when === 'after') recorded = { kind: 'pick', body: stored()!.body };
    await expect(recovery().settle(BATCH, { left: true })).resolves.toMatchObject({ status: when === 'after' ? 'recorded' : 'closed' });
    expect(stored()).toBeNull();
  }
  expect(http.post).toHaveBeenCalledTimes(2);
  recorded = null;
  lose('before');
  await recovery().submit(BATCH, CLAIM, pick());
  http.get.mockRejectedValueOnce(noAnswer());
  await expect(recovery().settle(BATCH, { left: true })).resolves.toMatchObject({ status: 'unknown' });
  expect(stored()).not.toBeNull();
});

it('no screen says everything is saved while a pick is unknown (A9)', async () => {
  expect(whatIsSaved()).toBe('Everything you confirmed is saved.');
  lose('before');
  await recovery().submit(BATCH, CLAIM, pick());
  expect(saveUnconfirmed()).toBe(true);
  expect(whatIsSaved()).toMatch(/isn’t confirmed/);
  await recovery().tryAgain(stored()!);
  expect(whatIsSaved()).toBe('Everything you confirmed is saved.');
});

it('nothing is sent when the save cannot be stored first', async () => {
  const setItem = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
  try { await expect(recovery().submit(BATCH, CLAIM, pick())).rejects.toMatchObject({ code: 'PICK_PENDING_STORAGE_FAILED' }); }
  finally { setItem.mockRestore(); }
  expect(http.post).not.toHaveBeenCalled();
});
