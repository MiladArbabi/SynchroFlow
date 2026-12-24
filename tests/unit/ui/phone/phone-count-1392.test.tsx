/**
 * GH-1392 M3.2a — the computer's Count operation recovery, used by a phone session. One recovery, two HTTP clients:
 * a lost answer is settled by asking what happened, never by sending the count again.
 * The computer's side is pinned by tests/unit/ui/wms/recountRecoveryApi.rc1330.test.ts.
 */
import {
  createRecountRecoveryOver, readPendingRecount, type RecountHttp,
} from '../../../../modules/wms/src/ui/recountPendingRecovery';

const TASK = '12345678-1234-4234-8234-123456789abc';
const LINE = '22345678-1234-4234-8234-123456789abc';
const CLAIM = '32345678-1234-4234-8234-123456789abc';
const scope = { shopId: 7, userId: 9 };
const payload = { line_id: LINE, counted_quantity: 3, count_method: 'bin_quantity' };
const base = `/wms/recount-tasks/${TASK}`;

/** The server's side: one receipt per operation. */
let receipts: Map<string, any>;
let http: jest.Mocked<RecountHttp>;
let live: boolean;
const recovery = (over = scope) => createRecountRecoveryOver(over, 'phone-session-1', http, () => live, () => true);
const receiptOf = (request: any, status: string) => ({ status, shop_id: 7, operator_id: 9, operation_identity: request.operation_id,
  request, ...(status === 'recorded' ? { result: { recount_line_id: LINE, recorded: true } } : {}) });
const counts = () => http.post.mock.calls.filter(([url]) => url.endsWith('/count'));

beforeEach(() => {
  localStorage.clear();
  live = true;
  receipts = new Map();
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: async (_k: string, _o: object, run: any) => run({}) } });
  http = {
    get: jest.fn(async (url: string) => receipts.get(url.split('/').pop()!)
      ?? { status: 'unresolved', operation_identity: url.split('/').pop() }),
    post: jest.fn(async (url: string, body: any) => {
      if (url.endsWith('/resolve')) {
        const answer = receipts.get(body.operation_id) ?? receiptOf(body, 'not_committed');
        receipts.set(body.operation_id, answer);
        return answer;
      }
      receipts.set(body.operation_id, receiptOf(readPendingRecount(scope)!.request, 'recorded'));
      return { recount_line_id: LINE, recorded: true };
    }),
  };
});

it('saves a count through the phone\'s client, with paths relative to the API (CO-1)', async () => {
  await expect(recovery().submit(TASK, 'count', CLAIM, payload)).resolves
    .toEqual({ action: 'count', result: { recount_line_id: LINE, recorded: true } });
  expect(counts()).toEqual([[`${base}/lines/${LINE}/count`,
    expect.objectContaining({ claim_generation: CLAIM, counted_quantity: 3, count_method: 'bin_quantity' })]]);
  expect(recovery().read()).toBeNull();
});

it('a lost answer to a saved count is found again and never sent twice (CO-2)', async () => {
  const save = http.post.getMockImplementation()!;
  http.post.mockImplementationOnce(async (url, body) => { await save(url, body); throw new Error('no answer'); });
  await expect(recovery().submit(TASK, 'count', CLAIM, payload)).rejects.toThrow();
  // The page was reloaded: a new recovery for the same session finds the operation.
  await expect(recovery().submit(TASK, 'count', CLAIM, payload)).rejects.toThrow();
  await expect(recovery().resolve()).resolves.toMatchObject({ status: 'recorded' });
  expect(counts()).toHaveLength(1);
  expect(recovery().read()).toBeNull();
});

it('a count that never arrived is closed first; only then is a new one sent (CO-3)', async () => {
  http.post.mockRejectedValueOnce(new Error('no answer'));
  await expect(recovery().submit(TASK, 'count', CLAIM, payload)).rejects.toThrow();
  const lost = recovery().read()!;
  await expect(recovery().resolve()).resolves.toEqual({ status: 'not_committed', pending: lost, retained: true });
  await expect(recovery().submit(TASK, 'count', CLAIM, payload, lost)).resolves.toMatchObject({ action: 'count' });
  const [first, second] = counts().map(([, body]) => (body as any).operation_id);
  expect(second).not.toBe(first);
  expect(receipts.get(first).status).toBe('not_committed');
});

it('another shop or worker sees nothing of it, and an ended session can do nothing (CO-4)', async () => {
  http.post.mockRejectedValueOnce(new Error('no answer'));
  await expect(recovery().submit(TASK, 'count', CLAIM, payload)).rejects.toThrow();
  expect(recovery({ shopId: 8, userId: 9 }).read()).toBeNull();
  expect(recovery({ shopId: 7, userId: 10 }).read()).toBeNull();
  live = false;
  const asked = http.get.mock.calls.length;
  expect(() => recovery().read()).toThrow();
  await expect(recovery().resolve()).rejects.toThrow();
  await expect(recovery().submit(TASK, 'count', CLAIM, payload)).rejects.toThrow();
  expect(http.get).toHaveBeenCalledTimes(asked);
  expect(counts()).toHaveLength(1);
  expect(readPendingRecount(scope)).not.toBeNull();
});

it('a session without its shop cannot start a count at all (CO-5)', async () => {
  const unbound = recovery({ shopId: undefined as unknown as number, userId: 9 });
  await expect(unbound.submit(TASK, 'count', CLAIM, payload)).rejects.toThrow();
  expect(http.post).not.toHaveBeenCalled();
});
