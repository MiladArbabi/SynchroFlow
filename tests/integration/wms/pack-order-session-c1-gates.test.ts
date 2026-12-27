/**
 * SF-PACK-B2-1-ORDER-SESSION-IMPL-C1 — targeted gates that the ratified RED
 * contract (pack-order-session-b2-1.test.ts) does not cover directly:
 *
 *   G1 owner/lead P2-1 gate — cancellation during Pack: the Pack queue is built
 *      from batch membership + authoritative order status, so a cancelled order
 *      is absent (even though its orphaned `active` session row remains), and
 *      every later session operation and Pack write on it is refused with zero
 *      writes. A sibling order stays independently packable.
 *   G2 the batch-level Pack claim is retired (410) and writes nothing.
 *   G3 batch pack-complete never consults pick_batches.packed_by; existing
 *      refusals keep their answers and the session gate holds behind them.
 *   G4 Pack-stage exceptions and decision requests refresh session activity
 *      only when accepted; refused (forged) attempts change nothing.
 *
 * Real routes, real middleware, sf_app under FORCE RLS, disposable DB only.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { getOrRotateOpenUsagePeriod } from 'api-src/api/billing/usagePeriod.service';
import { unwindCancelledOrder } from 'api-src/services/wms/cancellationUnwind.service';
import { app, claim, complete, fixture, seedOrder } from './pick-assign-sf-01.fixture';

const mockDispatchNotification = jest.fn().mockResolvedValue(undefined);
jest.mock('api-src/services/notifications/notificationDispatch.service', () => ({
  dispatchNotification: (...args: unknown[]) => mockDispatchNotification(...args),
}));
jest.setTimeout(240_000);
afterAll(async () => { await db.destroy(); });

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

/** One batch of `count` generic orders (quantity 2 each), Picked at the root and Pick-completed. */
async function genericBatch(count: number) {
  const fx = await fixture();
  const shopId = fx.shop.shopId;
  await withTenant(shopId, async (trx) => {
    const sub = { tier: 'core', allow_overage: true, billing_provider: 'stripe', stripe_customer_id: 'cus_b2s_c1' };
    const existing = await trx('shop_subscriptions').where({ shop_id: shopId }).first('id');
    if (existing) await trx('shop_subscriptions').where({ shop_id: shopId }).update(sub);
    else await trx('shop_subscriptions').insert({ shop_id: shopId, ...sub });
    const period = await getOrRotateOpenUsagePeriod(trx, shopId);
    await trx('shop_usage_metrics').where({ id: period.id, shop_id: shopId }).update({ shipped_orders: 10 });
  });
  const v = fx.variants[0];
  const orders: string[] = [];
  for (let i = 0; i < count; i++) orders.push(await seedOrder(shopId, v, 2));
  const rel = await request(app).post('/api/v1/wms/batch/release').set(bearer(fx.shop.ownerToken))
    .send({ priority_order_ids: orders, exclusive: true });
  expect(rel.status).toBe(201);
  const batchId = rel.body.pick_batch_id as string;
  const allocs = await withTenant(shopId, (trx) => trx('pick_reservation_allocations')
    .where({ shop_id: shopId, pick_batch_id: batchId }).select('*'));
  const gen = (await claim(fx.C.token, batchId)).body.pick_claim_generation;
  for (const a of allocs) {
    const pick = await request(app).post('/api/v1/wms/pick/scan').set(bearer(fx.C.token)).send({
      pick_batch_id: batchId, lasyncro_line_item_id: a.lasyncro_line_item_id, lasyncro_variant_id: a.lasyncro_variant_id,
      reservation_allocation_id: a.allocation_id, location_code: a.location_code, quantity_confirmed: Number(a.quantity),
      pick_claim_generation: gen,
    });
    expect(pick.status).toBe(201);
  }
  expect((await complete(fx.C.token, batchId, gen)).status).toBe(200);
  const variant = await withTenant(shopId, (trx) => trx('variants')
    .where({ shop_id: shopId, lasyncro_variant_id: v.lasyncro_variant_id }).first('barcode'));
  const lines = await withTenant(shopId, (trx) => trx('order_line_items').whereIn('lasyncro_order_id', orders)
    .select('lasyncro_order_id', 'lasyncro_line_item_id', 'lasyncro_variant_id'));
  const lineOf = (orderId: string) => lines.find((l: any) => l.lasyncro_order_id === orderId);
  return { fx, shopId, batchId, orders, barcode: variant.barcode as string, lineOf };
}
type G = Awaited<ReturnType<typeof genericBatch>>;

const orderPath = (g: G, o: string) => `/api/v1/wms/batch/${g.batchId}/pack/orders/${o}`;
const open = (g: G, token: string, o: string) => request(app).post(`${orderPath(g, o)}/open`).set(bearer(token)).send({});
const takeover = (g: G, token: string, o: string, expected: unknown) =>
  request(app).post(`${orderPath(g, o)}/takeover`).set(bearer(token)).send({ expected_session_id: expected });
const custodyAck = (g: G, token: string, o: string, sid: unknown) =>
  request(app).post(`${orderPath(g, o)}/custody-ack`).set(bearer(token)).send({ pack_session_id: sid });
const release = (g: G, token: string, o: string, sid: unknown) =>
  request(app).post(`${orderPath(g, o)}/release`).set(bearer(token)).send({ pack_session_id: sid });
const authorize = (g: G, token: string, o: string, operatorId: number, expected: unknown) =>
  request(app).patch(`${orderPath(g, o)}/takeover-authorization`).set(bearer(token))
    .send({ authorized_operator_id: operatorId, expected_session_id: expected, reason: 'Packer moved to receiving' });
const productScan = (g: G, token: string, o: string, quantity: number, sid?: unknown) =>
  request(app).post('/api/v1/wms/pack/scan').set(bearer(token)).send({
    pick_batch_id: g.batchId, lasyncro_order_id: o, quantity_confirmed: quantity, scanned_value: g.barcode,
    client_event_id: crypto.randomUUID(), ...(sid !== undefined ? { pack_session_id: sid } : {}),
  });
const packException = (g: G, token: string, o: string, sid?: unknown, exceptionType = 'wrong_item') =>
  request(app).post(`/api/v1/wms/batch/${g.batchId}/exception`).set(bearer(token)).send({
    lasyncro_line_item_id: g.lineOf(o).lasyncro_line_item_id, lasyncro_variant_id: g.lineOf(o).lasyncro_variant_id,
    exception_type: exceptionType, stage: 'pack', quantity_required: 1, quantity_found: 0,
    device_event_id: crypto.randomUUID(), ...(sid !== undefined ? { pack_session_id: sid } : {}),
  });
const decisionRequest = (g: G, token: string, o: string, sid?: unknown) =>
  request(app).post('/api/v1/wms/pack/decision-request').set(bearer(token)).send({
    pick_batch_id: g.batchId, lasyncro_order_id: o, lasyncro_line_item_id: g.lineOf(o).lasyncro_line_item_id,
    exception_type: 'item_missing', question: 'ship_partial', ...(sid !== undefined ? { pack_session_id: sid } : {}),
  });
const queueState = async (token: string, o: string) => {
  const q = await request(app).get('/api/v1/wms/pack/queue').set(bearer(token));
  return q.status !== 200 ? `HTTP_${q.status}` : ((q.body.orders ?? []).find((r: any) => r.lasyncro_order_id === o)?.session_state ?? 'ABSENT');
};
const r = (res: request.Response) => ({ status: res.status, error: res.body?.error });
const sid = (res: request.Response): string | undefined => res.body?.pack_session?.id;

const sessionRows = (g: G, o: string) => withTenant(g.shopId, (trx) => trx('pack_order_sessions')
  .where({ shop_id: g.shopId, lasyncro_order_id: o }).orderBy('generation')
  .select('generation', 'operator_id', 'status', 'origin'));
const lastActivity = async (g: G, o: string) => (await withTenant(g.shopId, (trx) => trx('pack_order_sessions')
  .where({ shop_id: g.shopId, lasyncro_order_id: o, status: 'active' }).first('last_activity_at')))?.last_activity_at as Date;
const ageSession = (g: G, o: string, minutes: number) => withTenant(g.shopId, (trx) => trx('pack_order_sessions')
  .where({ shop_id: g.shopId, lasyncro_order_id: o, status: 'active' })
  .update({ last_activity_at: trx.raw(`now() - (? * interval '1 minute')`, [minutes]) }));
const writes = (g: G) => withTenant(g.shopId, async (trx) => ({
  packScans: Number((await trx('pack_scan_log').where({ shop_id: g.shopId }).count<{ count: string }[]>('* as count'))[0].count),
  exceptions: Number((await trx('pick_exceptions').where({ shop_id: g.shopId, stage: 'pack' }).count<{ count: string }[]>('* as count'))[0].count),
  decisions: Number((await trx('pack_decision_requests').where({ shop_id: g.shopId }).count<{ count: string }[]>('* as count'))[0].count),
  usage: (await trx('shop_usage_metrics').where({ shop_id: g.shopId }).orderBy('id').select('shipped_orders')).map((u: any) => u.shipped_orders),
}));

async function ensureProblemBin(shopId: number) {
  await withTenant(shopId, async (trx) => {
    const settings = await trx('shop_wms_settings').where({ shop_id: shopId }).first('problem_bin_location');
    if (settings?.problem_bin_location) return;
    const w = await trx('warehouses').where({ shop_id: shopId, is_default: true }).first('warehouse_id', 'root_location_code');
    const prob = `C1-PROB-${shopId}`;
    await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: w.warehouse_id, location_code: prob, type: 'bin', parent_location_code: w.root_location_code, active: true, zone_type: 'problem' });
    await trx('shop_wms_settings').where({ shop_id: shopId }).update({ problem_bin_location: prob, updated_at: trx.fn.now() });
  });
}
const cancelCanonically = (shopId: number, orderId: string) => withTenant(shopId, async (trx) => {
  await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
  await trx('order_fulfillment_status').where({ lasyncro_order_id: orderId }).update({ status: 'cancelled', status_updated_at: new Date() });
  await unwindCancelledOrder(trx, shopId, orderId);
});

describe('SF-PACK-B2-1-ORDER-SESSION IMPL-C1 — wiring gates', () => {
  // Physical cutoff (owner, 2026-12-07; #1346): the first committed Pack item scan, not the opened session.
  it('G1 (P2-1) — cancellation after Pack opens, before the first item scan: absent from the queue, every session op and write refused, sibling unaffected', async () => {
    const g = await genericBatch(2);
    const [o0, o1] = g.orders;
    const a = await open(g, g.fx.A.token, o0);
    const queueBefore = { holder: await queueState(g.fx.A.token, o0), other: await queueState(g.fx.B.token, o0) };
    await ensureProblemBin(g.shopId);
    await cancelCanonically(g.shopId, o0);
    await ageSession(g, o0, 120); // even an idle orphan must never become takeover-eligible
    const before = await writes(g);
    const NOT_STARTABLE = { status: 409, error: 'PACK_ORDER_NOT_STARTABLE' };
    const attempts = {
      reopenByHolder: r(await open(g, g.fx.A.token, o0)),
      openByOther: r(await open(g, g.fx.B.token, o0)),
      takeover: r(await takeover(g, g.fx.B.token, o0, sid(a))),
      authorize: r(await authorize(g, g.fx.shop.ownerToken, o0, g.fx.B.userId, sid(a))),
      custodyAck: r(await custodyAck(g, g.fx.A.token, o0, sid(a))),
      release: r(await release(g, g.fx.A.token, o0, sid(a))),
      scanWithToken: (await productScan(g, g.fx.A.token, o0, 1, sid(a))).status,
      exceptionWithToken: (await packException(g, g.fx.A.token, o0, sid(a))).status,
      decisionWithToken: (await decisionRequest(g, g.fx.A.token, o0, sid(a))).status,
    };
    const sibling = await open(g, g.fx.B.token, o1);
    expect({
      started: a.status, queueBefore,
      queueAfter: { holder: await queueState(g.fx.A.token, o0), other: await queueState(g.fx.B.token, o0) },
      attempts, wroteNothing: await writes(g),
      orphanKept: (await sessionRows(g, o0)).map((s: any) => `${s.generation}:${s.status}`),
      sibling: { status: sibling.status, generation: sibling.body?.pack_session?.generation },
      siblingQueue: await queueState(g.fx.B.token, o1),
    }).toEqual({
      started: 200, queueBefore: { holder: 'mine', other: 'held_by_other' },
      queueAfter: { holder: 'ABSENT', other: 'ABSENT' },
      attempts: {
        reopenByHolder: NOT_STARTABLE, openByOther: NOT_STARTABLE, takeover: NOT_STARTABLE, authorize: NOT_STARTABLE,
        custodyAck: NOT_STARTABLE, release: NOT_STARTABLE,
        scanWithToken: expect.any(Number), exceptionWithToken: expect.any(Number), decisionWithToken: expect.any(Number),
      },
      wroteNothing: before,
      orphanKept: ['1:active'],
      sibling: { status: 200, generation: 1 }, siblingQueue: 'mine',
    });
    for (const status of [attempts.scanWithToken, attempts.exceptionWithToken, attempts.decisionWithToken]) {
      expect(status).toBeGreaterThanOrEqual(400);
      expect(status).toBeLessThan(500);
    }
  });

  it('G1b — cancellation after the first item scan: only the holder finishes the parcel; the order stays cancelled in Shopify terms', async () => {
    const g = await genericBatch(1);
    const [o0] = g.orders;
    const a = await open(g, g.fx.A.token, o0);
    expect((await productScan(g, g.fx.A.token, o0, 1, sid(a))).status).toBe(201);
    await ensureProblemBin(g.shopId);
    await cancelCanonically(g.shopId, o0);
    const other = r(await open(g, g.fx.B.token, o0));
    const final = await productScan(g, g.fx.A.token, o0, 1, sid(a));
    const commercial = await withTenant(g.shopId, (trx) => trx('order_fulfillment_status').where({ lasyncro_order_id: o0 }).first('status'));
    expect({ other, final: [final.status, final.body?.order_packed], commercial: commercial.status, usage: (await writes(g)).usage })
      .toEqual({ other: { status: 409, error: 'PACK_SESSION_HELD_BY_OTHER' }, final: [201, true], commercial: 'cancelled', usage: [11] });
  });

  it('G2 — the batch-level Pack claim is retired: 410 and zero writes', async () => {
    const g = await genericBatch(1);
    const before = await withTenant(g.shopId, (trx) => trx('pick_batches').where({ pick_batch_id: g.batchId }).first('status', 'packed_by'));
    const res = await request(app).post(`/api/v1/wms/batch/${g.batchId}/pack/claim`).set(bearer(g.fx.A.token)).send({});
    expect({
      res: r(res), batch: await withTenant(g.shopId, (trx) => trx('pick_batches').where({ pick_batch_id: g.batchId }).first('status', 'packed_by')),
      sessions: await sessionRows(g, g.orders[0]),
      ows: (await withTenant(g.shopId, (trx) => trx('order_warehouse_status').where({ lasyncro_order_id: g.orders[0] }).first('status'))).status,
    }).toEqual({
      res: { status: 410, error: 'PACK_BATCH_CLAIM_RETIRED' }, batch: before, sessions: [], ows: 'picked',
    });
  });

  it('G3a — pack-complete never consults packed_by: existing refusals unchanged; idempotent for any operator after closure', async () => {
    const g = await genericBatch(2);
    const [o0, o1] = g.orders;
    const a = await open(g, g.fx.A.token, o0); // batch.packed_by := A (legacy analytics field only)
    const b = await open(g, g.fx.B.token, o1);
    const inProgress = await request(app).post(`/api/v1/wms/batch/${g.batchId}/pack-complete`).set(bearer(g.fx.A.token)).send({});
    const closeO0 = [await productScan(g, g.fx.A.token, o0, 1, sid(a)), await productScan(g, g.fx.A.token, o0, 1, sid(a))];
    const closeO1 = [await productScan(g, g.fx.B.token, o1, 1, sid(b)), await productScan(g, g.fx.B.token, o1, 1, sid(b))];
    const byNonStarter = await request(app).post(`/api/v1/wms/batch/${g.batchId}/pack-complete`).set(bearer(g.fx.C.token)).send({});
    const batch = await withTenant(g.shopId, (trx) => trx('pick_batches').where({ pick_batch_id: g.batchId }).first('status', 'packed_by'));
    expect({
      inProgress: r(inProgress),
      closed: [...closeO0, ...closeO1].map((x) => x.status), packed: [closeO0[1].body?.order_packed, closeO1[1].body?.order_packed],
      byNonStarter: { status: byNonStarter.status, already: byNonStarter.body?.already_completed },
      batch, sessions: [await sessionRows(g, o0), await sessionRows(g, o1)].map((rows) => rows.map((s: any) => s.status)),
    }).toEqual({
      inProgress: { status: 409, error: 'BATCH_PACKING_INCOMPLETE' },
      closed: [201, 201, 201, 201], packed: [true, true],
      byNonStarter: { status: 200, already: true },
      batch: { status: 'pack_complete', packed_by: g.fx.A.userId },
      sessions: [['closed'], ['closed']],
    });
  });

  it('G3b — an evidence-complete batch is still refused while a member order holds an active session; then anyone may complete it', async () => {
    const g = await genericBatch(1);
    const o = g.orders[0];
    const a = await open(g, g.fx.A.token, o);
    // One scan of the full line quantity: PACK-COMPLETE-GUARD-01 counts a line as
    // evidenced only by a single scan row covering its quantity (existing rule).
    const closing = await productScan(g, g.fx.A.token, o, 2, sid(a)); // packed, session closed, batch auto-completed
    // Defensive invariant: reconstruct the only state in which the gate matters — a
    // fully evidenced batch still `packing` (pre-UX-01 data) with an active session.
    const active = await withTenant(g.shopId, async (trx) => {
      await trx('pick_batches').where({ shop_id: g.shopId, pick_batch_id: g.batchId })
        .update({ status: 'packing', pack_completed_at: null, updated_at: new Date() });
      const prev = await trx('pack_order_sessions').where({ shop_id: g.shopId, lasyncro_order_id: o }).first('id');
      const [row] = await trx('pack_order_sessions').insert({
        shop_id: g.shopId, pick_batch_id: g.batchId, lasyncro_order_id: o, generation: 2, operator_id: g.fx.A.userId,
        status: 'active', origin: 'start', predecessor_id: prev.id, custody_ack_required: false,
      }).returning('id');
      return row.id as string;
    });
    const refused = await request(app).post(`/api/v1/wms/batch/${g.batchId}/pack-complete`).set(bearer(g.fx.C.token)).send({});
    const afterRefusal = (await withTenant(g.shopId, (trx) => trx('pick_batches').where({ pick_batch_id: g.batchId }).first('status'))).status;
    const rel = await release(g, g.fx.A.token, o, active);
    const completed = await request(app).post(`/api/v1/wms/batch/${g.batchId}/pack-complete`).set(bearer(g.fx.C.token)).send({});
    const batch = await withTenant(g.shopId, (trx) => trx('pick_batches').where({ pick_batch_id: g.batchId }).first('status', 'packed_by'));
    expect({
      closing: { status: closing.status, packed: closing.body?.order_packed },
      refused: { ...r(refused), orders: refused.body?.lasyncro_order_ids }, afterRefusal,
      released: rel.status, completed: { status: completed.status, already: completed.body?.already_completed ?? false }, batch,
    }).toEqual({
      closing: { status: 201, packed: true },
      refused: { status: 409, error: 'PACK_SESSION_ACTIVE', orders: [o] }, afterRefusal: 'packing',
      released: 200, completed: { status: 200, already: false },
      batch: { status: 'pack_complete', packed_by: g.fx.A.userId },
    });
  });

  // OWNER-AUTHORIZED CONTRACT REALIGNMENT (SF-PACK-POSTGRESQL-CERTIFICATION-001):
  // a Pack-stage defect now opens a Pack exception recovery cycle and requires
  // the exact picked LSU. This generic (product-only) batch has none, so a
  // defect report is refused with zero writes and no session refresh; the
  // accepted-exception path is exercised with a non-defect Pack exception.
  // Session-fence and activity assertions are unchanged.
  it('G4 — accepted Pack exceptions and decision requests refresh session activity; refused ones change nothing', async () => {
    const savedCycles = process.env.PACK_EXCEPTION_CYCLES_ENABLED;
    process.env.PACK_EXCEPTION_CYCLES_ENABLED = 'true';
    try {
    const g = await genericBatch(1);
    const o = g.orders[0];
    await ensureProblemBin(g.shopId);
    const a = await open(g, g.fx.A.token, o);
    await ageSession(g, o, 20);
    const aged = await lastActivity(g, o);
    const forgedException = r(await packException(g, g.fx.A.token, o, crypto.randomUUID()));
    const forgedDecision = r(await decisionRequest(g, g.fx.A.token, o, crypto.randomUUID()));
    const defectWithoutLsu = r(await packException(g, g.fx.A.token, o, sid(a), 'product_defect'));
    const afterRefusals = { activity: (await lastActivity(g, o)).getTime() === aged.getTime(), writes: await writes(g) };
    const exception = await packException(g, g.fx.A.token, o, sid(a));
    const afterException = await lastActivity(g, o);
    await ageSession(g, o, 20);
    const agedAgain = await lastActivity(g, o);
    const decision = await decisionRequest(g, g.fx.A.token, o, sid(a));
    const afterDecision = await lastActivity(g, o);
    expect({
      forgedException, forgedDecision, defectWithoutLsu, afterRefusals,
      exception: exception.status, exceptionRefreshed: afterException.getTime() > aged.getTime(),
      decision: decision.status, decisionRefreshed: afterDecision.getTime() > agedAgain.getTime(),
      final: await writes(g),
    }).toEqual({
      forgedException: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
      forgedDecision: { status: 409, error: 'PACK_SESSION_SUPERSEDED' },
      defectWithoutLsu: { status: 409, error: 'PACK_DEFECT_IDENTITY_REQUIRED' },
      afterRefusals: { activity: true, writes: { packScans: 0, exceptions: 0, decisions: 0, usage: afterRefusals.writes.usage } },
      exception: 201, exceptionRefreshed: true, decision: 201, decisionRefreshed: true,
      final: { packScans: 0, exceptions: 1, decisions: 1, usage: afterRefusals.writes.usage },
    });
    } finally {
      if (savedCycles === undefined) delete process.env.PACK_EXCEPTION_CYCLES_ENABLED;
      else process.env.PACK_EXCEPTION_CYCLES_ENABLED = savedCycles;
    }
  });
});
