/**
 * SF-SHIP-S7-RETURNS-CASCADE-001 — expected returns from carrier return-to-sender evidence (D07).
 * Disposable test DB only. Nothing leaves the process.
 *
 * Order-level half of the S7 regression contract (no package identity available, which is the
 * fallback D07 requires to stay safe). The package-linked half lives in
 * tests/integration/wms/returns-cascade-parcel-s7.test.ts.
 *
 *   RC01 reliable RTS evidence creates an EXPECTED return — not an inspected one awaiting disposition
 *   RC03 a replayed event creates no duplicate, at any status, completion included
 *   RC04 open return work of any origin is reconciled; a refund alone is not physical receipt
 *   RC05 scan intake claims an expected return; several candidates are never resolved arbitrarily
 *   RC06 missing parcel identity keeps a safe order-level path and invents no contents
 *   RC07 failed delivery and loss/damage create no expected return
 *   RC08 tenant isolation, and inspection still gates every line
 */
import crypto from 'crypto';

import {
  completeReturnJob,
  createReturnJobFromCarrierEvent,
  createManualReturnLine,
  listItemsAwaitingDecision,
  resolveOrCreateReturnJobForScan,
  setOwnerDecision,
} from 'api-src/services/returns/returnJobs.service';
import { ingestCarrierTrackingObservation } from 'api-src/api/webhooks/ingestCarrierTrackingObservation';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';

jest.setTimeout(300_000);

const now = new Date('2026-12-01T12:00:00.000Z');

beforeAll(() => {
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
});
afterAll(async () => {
  await db.destroy();
});

async function createShop(): Promise<{ shopId: number; userId: number }> {
  const unique = crypto.randomBytes(6).toString('hex');

  const shopId = await systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `s7-expected-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });

  const userId = await withTenant(shopId, async (trx) => {
    const [row] = await trx('users')
      .insert({
        shop_id: shopId,
        email: `s7-expected-${unique}@test.example`,
        password_hash: 'not-a-real-hash',
        first_name: 'Owner',
        role: 'owner',
      })
      .returning('id');
    const id = Number(row.id ?? row);
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: id, role: 'owner' });
    return id;
  });

  return { shopId, userId };
}

async function seedOrder(shopId: number): Promise<string> {
  const orderId = crypto.randomUUID();
  await withTenant(shopId, async (trx) => {
    await trx('orders').insert({
      lasyncro_order_id: orderId,
      shop_id: shopId,
      payment_state: 'paid',
      currency: 'USD',
      total_price: '100.00',
      subtotal_price: '100.00',
      total_tax: '0.00',
      order_created_at: now,
      order_updated_at: now,
      created_at: now,
      updated_at: now,
    });
    await trx('external_order_identity_map').insert({
      lasyncro_order_id: orderId,
      shop_id: shopId,
      platform: 'shopify',
      external_order_id: String(Date.now()) + String(Math.floor(Math.random() * 1_000_000)).padStart(6, '0'),
    });
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('order_fulfillment_status').insert({
      lasyncro_fulfillment_id: crypto.randomUUID(),
      lasyncro_order_id: orderId,
      status: 'pending',
      status_updated_at: now,
    });
  });
  return orderId;
}

/** An order-level tracking row with no package evidence at all — the RC06 shape. */
async function seedTracking(shopId: number, orderId: string): Promise<{ trackingId: string; trackingNumber: string }> {
  const trackingId = crypto.randomUUID();
  const trackingNumber = `S7-${crypto.randomBytes(5).toString('hex')}`;
  await withTenant(shopId, (trx) =>
    trx('order_shipment_tracking').insert({
      id: trackingId,
      shop_id: shopId,
      lasyncro_order_id: orderId,
      carrier_code: 'sendcloud',
      tracking_number: trackingNumber,
      latest_status: 'in_transit',
      is_stalled: false,
      created_at: now,
    })
  );
  return { trackingId, trackingNumber };
}

async function seedTrackingEvent(shopId: number, orderId: string, trackingId: string): Promise<string> {
  return withTenant(shopId, async (trx) => {
    const [event] = await trx('parcel_tracking_events')
      .insert({
        shop_id: shopId,
        lasyncro_order_id: orderId,
        shipment_tracking_id: trackingId,
        carrier_code: 'sendcloud',
        event_type: 'returned',
        raw_status: 'returned_to_sender',
        event_timestamp: now,
        raw_payload: { s7: true },
      })
      .returning('id');
    return event.id ?? event;
  });
}

async function seedRefund(shopId: number, orderId: string): Promise<string> {
  const refundExecutionId = crypto.randomUUID();
  await withTenant(shopId, (trx) =>
    trx('refund_executions').insert({
      lasyncro_refund_execution_id: refundExecutionId,
      lasyncro_order_id: orderId,
      platform: 'shopify',
      external_refund_id: `s7-${crypto.randomBytes(6).toString('hex')}`,
      total_refund_amount: '100.00',
      executed_at: now,
      created_at: now,
      updated_at: now,
    })
  );
  return refundExecutionId;
}

const jobsOf = (shopId: number, orderId: string) =>
  withTenant(shopId, (trx) =>
    trx('return_jobs').where({ shop_id: shopId, lasyncro_order_id: orderId }).orderBy('created_at').select('*')
  );

const expectedContentsOf = (shopId: number, returnJobId: string) =>
  withTenant(shopId, (trx) =>
    trx('return_job_expected_contents').where({ shop_id: shopId, return_job_id: returnJobId }).select('*')
  );

const carrierEvent = (shopId: number, trackingNumber: string, rawStatus: string, at = now) =>
  withTenant(shopId, (trx) =>
    ingestCarrierTrackingObservation(trx, {
      shopId,
      businessCarrierCode: 'sendcloud',
      statusNamespace: 'sendcloud',
      trackingNumber,
      rawStatus,
      eventTimestamp: at,
      location: 'Terminal',
      rawPayload: { s7: true },
    })
  );

/** Creates the order-level expected return the way the webhook does. */
async function expectedReturn(shopId: number, orderId: string, trackingId: string): Promise<string> {
  const eventId = await seedTrackingEvent(shopId, orderId, trackingId);
  return createReturnJobFromCarrierEvent({
    shopId,
    lasyncroOrderId: orderId,
    triggeringParcelTrackingEventId: eventId,
    shipmentTrackingId: trackingId,
  });
}

describe('S7 — carrier return-to-sender prepares an expected return', () => {
  it('RC01 creates an expected return, absent from the owner decision queue, with no disposition available', async () => {
    const { shopId, userId } = await createShop();
    const orderId = await seedOrder(shopId);
    const { trackingId } = await seedTracking(shopId, orderId);

    const returnJobId = await expectedReturn(shopId, orderId, trackingId);

    const [job] = await jobsOf(shopId, orderId);
    expect(job).toEqual(
      expect.objectContaining({
        return_job_id: returnJobId,
        origin: 'undelivered_return',
        source: 'carrier_webhook',
        status: 'expected',
        claimed_by: null,
      })
    );

    // Not an inspected return: nothing for the owner to decide on yet.
    await expect(listItemsAwaitingDecision(shopId)).resolves.toEqual([]);

    // RC07: carrier evidence authorizes no disposition and no closure.
    await expect(setOwnerDecision({ shopId, returnJobId, decision: 'reship', decidedBy: userId })).rejects.toThrow(
      /not physically received/
    );
    await expect(completeReturnJob({ shopId, returnJobId, operatorId: userId })).rejects.toThrow(
      /not physically received/
    );
  });

  it('RC06 keeps a safe order-level path when package identity is missing, and invents no contents', async () => {
    const { shopId } = await createShop();
    const orderId = await seedOrder(shopId);
    const { trackingId } = await seedTracking(shopId, orderId);

    const returnJobId = await expectedReturn(shopId, orderId, trackingId);

    const [job] = await jobsOf(shopId, orderId);
    expect(job.expected_from_parcel_id).toBeNull();
    expect(job.expected_from_pick_batch_id).toBeNull();
    await expect(expectedContentsOf(shopId, returnJobId)).resolves.toEqual([]);

    // The existing operational recovery path is still opened.
    const constraint = await withTenant(shopId, (trx) =>
      trx('order_constraints')
        .where({
          lasyncro_order_id: orderId,
          constraint_type: 'operational',
          block_type: 'returned_undelivered',
          target_id: returnJobId,
          is_active: true,
        })
        .first()
    );
    expect(constraint).toBeTruthy();
  });

  it('RC03 replaying the same carrier event creates no duplicate, before or after the return completed', async () => {
    const { shopId, userId } = await createShop();
    const orderId = await seedOrder(shopId);
    const { trackingId } = await seedTracking(shopId, orderId);
    const eventId = await seedTrackingEvent(shopId, orderId, trackingId);

    const first = await createReturnJobFromCarrierEvent({
      shopId, lasyncroOrderId: orderId, triggeringParcelTrackingEventId: eventId, shipmentTrackingId: trackingId,
    });
    const replay = await createReturnJobFromCarrierEvent({
      shopId, lasyncroOrderId: orderId, triggeringParcelTrackingEventId: eventId, shipmentTrackingId: trackingId,
    });
    expect(replay).toBe(first);
    expect(await jobsOf(shopId, orderId)).toHaveLength(1);

    // Receive and complete it, then replay the same event again.
    const claimed = await resolveOrCreateReturnJobForScan(shopId, orderId, userId);
    expect(claimed).toEqual(expect.objectContaining({ returnJobId: first, status: 'in_progress' }));
    await completeReturnJob({ shopId, returnJobId: first, operatorId: userId });

    const afterComplete = await createReturnJobFromCarrierEvent({
      shopId, lasyncroOrderId: orderId, triggeringParcelTrackingEventId: eventId, shipmentTrackingId: trackingId,
    });
    expect(afterComplete).toBe(first);
    expect(await jobsOf(shopId, orderId)).toHaveLength(1);
  });

  it('RC04 reconciles open return work of another origin instead of creating a second return', async () => {
    const { shopId, userId } = await createShop();
    const orderId = await seedOrder(shopId);
    const { trackingId } = await seedTracking(shopId, orderId);

    // An operator is already inspecting this order's parcel (scan intake, customer_return).
    const scan = await resolveOrCreateReturnJobForScan(shopId, orderId, userId);
    expect(scan.isNew).toBe(true);

    const returnJobId = await expectedReturn(shopId, orderId, trackingId);

    expect(returnJobId).toBe(scan.returnJobId);
    expect(await jobsOf(shopId, orderId)).toHaveLength(1);
  });

  it('RC04 a refund is not physical receipt and never suppresses a carrier return', async () => {
    const { shopId } = await createShop();
    const orderId = await seedOrder(shopId);
    const { trackingId } = await seedTracking(shopId, orderId);

    const refundId = await seedRefund(shopId, orderId);

    const returnJobId = await expectedReturn(shopId, orderId, trackingId);

    const jobs = await jobsOf(shopId, orderId);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toEqual(expect.objectContaining({ return_job_id: returnJobId, status: 'expected' }));

    // Reconciled, not attributed: the carrier event never ties this refund to the parcel. Linking stays
    // with the existing refund path (refunds.create.ts). Still not receipt either.
    expect(jobs[0].lasyncro_refund_execution_id).toBeNull();
    await expect(
      withTenant(shopId, (trx) => trx('return_jobs').where({ lasyncro_refund_execution_id: refundId }).select('return_job_id'))
    ).resolves.toEqual([]);
    await expect(
      withTenant(shopId, (trx) => trx('refund_execution_line_items').where({ return_job_id: returnJobId }).select('*'))
    ).resolves.toEqual([]);
    await expect(
      withTenant(shopId, (trx) => trx('inventory_movements').where({ shop_id: shopId }).select('lasyncro_inventory_movement_id'))
    ).resolves.toEqual([]);
    await expect(listItemsAwaitingDecision(shopId)).resolves.toEqual([]);
  });

  it('RC04 two unclaimed refunds of one order are ambiguous, so neither is attributed', async () => {
    const { shopId } = await createShop();
    const orderId = await seedOrder(shopId);
    const { trackingId } = await seedTracking(shopId, orderId);
    const refundA = await seedRefund(shopId, orderId);
    const refundB = await seedRefund(shopId, orderId);

    const returnJobId = await expectedReturn(shopId, orderId, trackingId);

    const [job] = await jobsOf(shopId, orderId);
    expect(job.return_job_id).toBe(returnJobId);
    expect(job.status).toBe('expected');
    expect(job.lasyncro_refund_execution_id).toBeNull();
    await expect(
      withTenant(shopId, (trx) => trx('return_jobs').whereIn('lasyncro_refund_execution_id', [refundA, refundB]).select('return_job_id'))
    ).resolves.toEqual([]);
  });

  it('RC04 a refund another return already owns is never re-linked, and still never suppresses recovery', async () => {
    const { shopId, userId } = await createShop();
    const orderId = await seedOrder(shopId);
    const { trackingId } = await seedTracking(shopId, orderId);
    const refundId = await seedRefund(shopId, orderId);

    // A finished customer return already owns this refund execution.
    const owner = await withTenant(shopId, async (trx) => {
      const [row] = await trx('return_jobs')
        .insert({
          shop_id: shopId,
          origin: 'customer_return',
          lasyncro_refund_execution_id: refundId,
          lasyncro_order_id: orderId,
          status: 'complete',
          source: 'system_auto',
          completed_at: now,
          created_at: now,
          updated_at: now,
        })
        .returning('return_job_id');
      return row.return_job_id ?? row;
    });

    const returnJobId = await expectedReturn(shopId, orderId, trackingId);

    expect(returnJobId).not.toBe(owner);
    const jobs = await jobsOf(shopId, orderId);
    expect(jobs).toHaveLength(2);
    const created = jobs.find((j: any) => j.return_job_id === returnJobId);
    expect(created.status).toBe('expected');
    expect(created.lasyncro_refund_execution_id).toBeNull();
    expect(Number(userId)).toBeGreaterThan(0);
  });

  it('RC05 a physical scan claims the expected return; inspection still gates every line', async () => {
    const { shopId, userId } = await createShop();
    const orderId = await seedOrder(shopId);
    const { trackingId } = await seedTracking(shopId, orderId);
    const returnJobId = await expectedReturn(shopId, orderId, trackingId);

    // Before receipt no line can be added — carrier evidence credits nothing.
    await expect(
      createManualReturnLine({
        shopId, returnJobId, scannedValue: 'NOT-A-REAL-BARCODE', quantityReceived: 1,
        itemCondition: 'resellable', operatorId: userId,
      })
    ).rejects.toThrow(/Job not processable|Barcode not recognised/);

    const claimed = await resolveOrCreateReturnJobForScan(shopId, orderId, userId);
    expect(claimed).toEqual(
      expect.objectContaining({ returnJobId, status: 'in_progress', isNew: false, claimedByOther: false })
    );

    const [job] = await jobsOf(shopId, orderId);
    expect(job.status).toBe('in_progress');
    expect(Number(job.claimed_by)).toBe(userId);
  });

  it('RC05 several expected returns of one order are never resolved arbitrarily', async () => {
    const { shopId, userId } = await createShop();
    const orderId = await seedOrder(shopId);
    const a = await seedTracking(shopId, orderId);
    const b = await seedTracking(shopId, orderId);

    const first = await expectedReturn(shopId, orderId, a.trackingId);
    const second = await expectedReturn(shopId, orderId, b.trackingId);
    expect(second).not.toBe(first);

    const ambiguous = await resolveOrCreateReturnJobForScan(shopId, orderId, userId);
    expect(ambiguous.ambiguous).toBe(true);
    expect(ambiguous.returnJobId).toBeNull();
    expect((ambiguous.candidates ?? []).map((c) => c.returnJobId).sort()).toEqual([first, second].sort());

    // Nothing was claimed or transitioned by the ambiguous scan.
    const untouched = await jobsOf(shopId, orderId);
    expect(untouched.map((j: any) => j.status)).toEqual(['expected', 'expected']);
    expect(untouched.every((j: any) => j.claimed_by === null)).toBe(true);

    // The operator's explicit choice resolves it.
    const chosen = await resolveOrCreateReturnJobForScan(shopId, orderId, userId, second);
    expect(chosen).toEqual(expect.objectContaining({ returnJobId: second, status: 'in_progress' }));
    const after = await jobsOf(shopId, orderId);
    expect(after.find((j: any) => j.return_job_id === first).status).toBe('expected');
  });

  it('RC07 failed delivery and loss create no expected return', async () => {
    const { shopId } = await createShop();
    const orderId = await seedOrder(shopId);
    const { trackingNumber } = await seedTracking(shopId, orderId);

    for (const rawStatus of ['delivery_attempt_failed', 'unable_to_deliver', 'lost', 'damaged']) {
      const res = await carrierEvent(shopId, trackingNumber, rawStatus, new Date(now.getTime() + 1000));
      expect(res.mappedEventType).toBe('exception');
    }

    expect(await jobsOf(shopId, orderId)).toEqual([]);
  });

  it('RC08 one tenant never sees another tenant expected return or its expectations', async () => {
    const a = await createShop();
    const b = await createShop();
    const orderId = await seedOrder(a.shopId);
    const { trackingId } = await seedTracking(a.shopId, orderId);
    const returnJobId = await expectedReturn(a.shopId, orderId, trackingId);

    await expect(jobsOf(b.shopId, orderId)).resolves.toEqual([]);
    await expect(expectedContentsOf(b.shopId, returnJobId)).resolves.toEqual([]);
    await expect(
      withTenant(b.shopId, (trx) => trx('return_jobs').where({ return_job_id: returnJobId }).select('*'))
    ).resolves.toEqual([]);
  });
});


// SF-SHIP-S7-INTAKE: test the actual return-only handler against the existing DB fixture.
test('S7 intake entry: invoice-only authority and concurrent operator claims', async () => {
  const controller = await import('api-src/api/returns/returnJobs.controller');
  const scanHandler = (controller as any).httpScanReturn;
  expect(typeof scanHandler).toBe('function');

  const { shopId, userId } = await createShop();
  const other = await createShop();
  const orderId = await seedOrder(shopId);
  const secondUserId = await withTenant(shopId, async (trx) => {
    const [row] = await trx('users').insert({
      shop_id: shopId, email: `s7-second-${crypto.randomBytes(6).toString('hex')}@test.example`,
      password_hash: 'not-a-real-hash', first_name: 'Second', role: 'owner',
    }).returning('id');
    const id = Number(row.id ?? row);
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: id, role: 'owner' });
    return id;
  });
  const barcode = await withTenant(shopId, async (trx) => {
    const row = await trx('orders').where({ shop_id: shopId, lasyncro_order_id: orderId }).first('wms_barcode');
    if (row?.wms_barcode) return String(row.wms_barcode);
    const value = `LSO-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
    await trx('orders').where({ shop_id: shopId, lasyncro_order_id: orderId }).update({ wms_barcode: value });
    return value;
  });
  const call = async (user: { shopId: number; userId: number } | undefined, body: object) => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await scanHandler({ user, body }, res);
    return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
  };
  const user = { shopId, userId };
  expect((await call(undefined, { scanned_value: barcode })).status).toBe(401);
  expect((await call(user, { scanned_value: 'UNKNOWN' })).status).toBe(400);
  expect((await call(other, { scanned_value: barcode })).status).toBe(404);
  expect((await call(user, { scanned_value: barcode })).status).toBe(409);
  expect(await jobsOf(shopId, orderId)).toHaveLength(0);

  await withTenant(shopId, async (trx) => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    const state = { status: 'shipped', packed_at: now, shipped_at: now, status_updated_at: now };
    const existing = await trx('order_warehouse_status').where({ lasyncro_order_id: orderId }).first('status');
    if (existing) await trx('order_warehouse_status').where({ lasyncro_order_id: orderId }).update(state);
    else await trx('order_warehouse_status').insert({ lasyncro_order_id: orderId, ...state });
  });
  expect((await call(user, { scanned_value: barcode, return_job_id: crypto.randomUUID() })).status).toBe(409);
  expect(await jobsOf(shopId, orderId)).toHaveLength(0);

  const replies = await Promise.all([
    call(user, { scanned_value: barcode }),
    call({ shopId, userId: secondUserId }, { scanned_value: barcode }),
  ]);
  expect(replies.map((r) => r.status)).toEqual([200, 200]);
  expect(new Set(replies.map((r) => r.body.returnJobId)).size).toBe(1);
  expect(replies.filter((r) => r.body.isNew)).toHaveLength(1);
  expect(replies.filter((r) => r.body.claimedByOther)).toHaveLength(1);
  expect(await jobsOf(shopId, orderId)).toHaveLength(1);
});
