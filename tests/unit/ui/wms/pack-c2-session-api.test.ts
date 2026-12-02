import { createPackSessionApi, printPackInvoiceOnce } from '../../../../apps/frontend/src/pages/wms/packSessionApi';
const session = (id = 's1', generation = 1) => ({ id, generation, operator_id: 1, custody_ack_required: false,
  pick_batch_id: 'batch', lasyncro_order_id: 'order' });
const setup = () => {
  const http = { get: jest.fn(), post: jest.fn(), patch: jest.fn() };
  http.post.mockResolvedValue({ data: { pack_session: session() } });
  return { http, api: createPackSessionApi(http as any) };
};
it('open/resume retains issued id and generation; generic, LSU, LSO, exceptions and decisions carry it', async () => {
  const { http, api } = setup(); await api.open('batch', 'order'); await api.open('batch', 'order');
  expect(api.session('order')).toEqual(session());
  await api.scan('batch', { lasyncro_order_id: 'order', quantity_confirmed: 1 });
  await api.freeScan('LSU-ONE', 'order'); await api.freeScan('LSO-ONE', 'order');
  await api.exception('batch', 'order', { lasyncro_line_item_id: 'line' });
  await api.decision({ lasyncro_order_id: 'order', lasyncro_line_item_id: 'line' });
  expect(http.post.mock.calls.slice(2)).toHaveLength(5);
  for (const [, body] of http.post.mock.calls.slice(2)) expect(body.pack_session_id).toBe('s1');
  expect(http.post.mock.calls.some(([url]) => url.endsWith('/pack/claim'))).toBe(false);
});
it('tokenless contents fail locally; only an LSU free-order start persists the server-issued session', async () => {
  const { http, api } = setup();
  await expect(api.scan('batch', { lasyncro_order_id: 'order' })).rejects.toMatchObject({ code: 'PACK_SESSION_REQUIRED' });
  await expect(api.freeScan('LSO-INVOICE')).rejects.toMatchObject({ code: 'PACK_SESSION_REQUIRED' });
  expect(http.post).not.toHaveBeenCalled(); await api.freeScan('LSU-ONE');
  expect(http.post).toHaveBeenCalledWith('/api/v1/wms/pack/free-scan', { scanned_value: 'LSU-ONE' });
  expect(api.session('order')).toEqual(session());
  await api.freeScan('LSU-TWO', 'order'); expect(http.post.mock.lastCall[1].pack_session_id).toBe('s1');
});
it('authorization never transfers ownership; explicit takeover rotates, acknowledgement and release use its token', async () => {
  const { http, api } = setup(); http.patch.mockResolvedValue({ data: {} });
  await api.authorize('batch', 'order', 'peer', 1, 'Physical handoff'); expect(api.session('order')).toBeUndefined();
  expect(http.post).not.toHaveBeenCalled();
  http.post.mockResolvedValue({ data: { pack_session: session('s2', 2) } });
  await api.takeover('batch', 'order', 'peer');
  expect(http.post.mock.lastCall[1]).toEqual({ expected_session_id: 'peer' });
  await api.acknowledge('batch', 'order'); expect(http.post.mock.lastCall[1]).toEqual({ pack_session_id: 's2' });
  await api.release('batch', 'order'); expect(http.post.mock.lastCall[1]).toEqual({ pack_session_id: 's2' });
  expect(api.session('order')).toBeUndefined();
});
it('a stale response cannot replace a newer generation; a superseded write invalidates without replay', async () => {
  const { http, api } = setup(); let resolveOld!: (v: unknown) => void;
  http.post.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }));
  const old = api.open('batch', 'order'); http.post.mockResolvedValueOnce({ data: { pack_session: session('s2', 2) } });
  await api.takeover('batch', 'order', 'peer'); resolveOld({ data: { pack_session: session() } }); await old;
  expect(api.session('order')?.id).toBe('s2');
  const error = { response: { data: { error: 'PACK_SESSION_SUPERSEDED' } } };
  http.post.mockRejectedValueOnce(error); const before = http.post.mock.calls.length;
  await expect(api.scan('batch', { lasyncro_order_id: 'order' })).rejects.toBe(error);
  expect(http.post.mock.calls.length - before).toBe(1); expect(api.session('order')).toBeUndefined();
});
it('retryable conflicts preserve the refusal and never automatically replay a scan', async () => {
  const { http, api } = setup(); await api.open('batch', 'order');
  const error = { response: { data: { error: 'PACK_RETRYABLE_CONFLICT', retryable: true } } };
  http.post.mockRejectedValueOnce(error); const before = http.post.mock.calls.length;
  await expect(api.scan('batch', { lasyncro_order_id: 'order' })).rejects.toBe(error);
  expect(http.post.mock.calls.length - before).toBe(1);
});
it('concurrent asynchronous invoice triggers and subsequent resume dispatch only once', async () => {
  let finish!: () => void; const print = jest.fn(() => new Promise<void>((r) => { finish = r; }));
  const a = printPackInvoiceOnce('shop-c2', 'invoice-c2', print);
  const b = printPackInvoiceOnce('shop-c2', 'invoice-c2', print);
  await Promise.resolve(); expect(print).toHaveBeenCalledTimes(1); finish(); await Promise.all([a, b]);
  await printPackInvoiceOnce('shop-c2', 'invoice-c2', print); expect(print).toHaveBeenCalledTimes(1);
});
