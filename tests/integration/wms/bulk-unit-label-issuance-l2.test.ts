import { renderIssuedUnitLabels } from 'api-src/services/wms/bulkUnitLabelIssuance.service';
import crypto from 'crypto';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import request from 'supertest';
import { app, claim, complete, fixture, seedOrder, shortPick } from './pick-assign-sf-01.fixture';
import { acknowledgeIssuedUnitLabel, issueUnitLabels, listUnitLabelHistory, readUnitLabelIssuance, readUnitLabelStock } from 'api-src/services/wms/bulkUnitLabelIssuance.service';
import { PDFDocument } from 'pdf-lib';
import { generateUnitLabelsForUnits } from 'api-src/services/wms/unitLabelPdf.service';
import { resolvePickUnits } from 'api-src/services/wms/pickLocationTruth.service';
import { moveFreeStow } from 'api-src/services/wms/freeStow.service';
import { appendPackExceptionSource } from 'api-src/services/wms/packExceptionCycle.service';
import { changeProblemCenterAccess } from 'api-src/services/permissions/problemCenterAccess.service';
import { acquirePackReplacement } from 'api-src/services/wms/packReplacement.service';

jest.setTimeout(180000);
beforeAll(() => {
  expect(process.env.SYNCHROFLOW_DISPOSABLE_TEST_DB).toBe('1');
  expect(process.env.PGDATABASE).toMatch(/^synchroflow_test_[A-Za-z0-9_]+$/);
});
afterAll(async () => { await db.destroy(); });

test('rejects retired contextual label requests without issuing a label', async () => {
  const fx = await fixture();
  const shopId = fx.shop.shopId, variantId = fx.variants[0].lasyncro_variant_id;
  const { root } = await seed(shopId, variantId, 1);
  const operationId = crypto.randomUUID();
  const result = await request(app).post('/api/v1/wms/unit-label-issuances')
    .set('Authorization', `Bearer ${fx.shop.ownerToken}`).send({
      operation_id: operationId, variant_id: variantId, location_code: root, quantity: 1,
      context: { stage: 'pick', pick_batch_id: crypto.randomUUID(),
        lasyncro_line_item_id: crypto.randomUUID(), pick_claim_generation: crypto.randomUUID() },
    });
  expect(result.status).toBe(400);
  expect(result.body.error).toBe('UNIT_LABEL_REQUEST_INVALID');
  expect(await withTenant(shopId, trx => readUnitLabelIssuance(trx, shopId, operationId))).toEqual([]);
});

async function seed(shopId: number, variantId: string, count: number) {
  const root = `WH-${shopId}-ROOT`;
  const ids = await withTenant(shopId, async trx => {
    const [supplier] = await trx('suppliers').insert({ shop_id: shopId, name: `L2 ${crypto.randomUUID()}` }).returning('id');
    const [po] = await trx('purchase_orders').insert({ shop_id: shopId, supplier_id: supplier.id }).returning('id');
    const [job] = await trx('receive_jobs').insert({ shop_id: shopId, po_id: po.id, status: 'closed' }).returning('receive_job_id');
    const [line] = await trx('receive_job_lines').insert({ shop_id: shopId, receive_job_id: job.receive_job_id,
      lasyncro_variant_id: variantId, quantity_expected: count }).returning('receive_job_line_id');
    const rows = Array.from({ length: count }, (_, n) => ({ shop_id: shopId, lasyncro_variant_id: variantId,
      receive_job_line_id: line.receive_job_line_id, receive_sequence: n + 1, status: 'stowed',
      current_location_code: root, identity_unverified: false,
      lasyncro_unit_id: `LSU-${crypto.randomBytes(6).toString('hex')}` }));
    await trx('inventory_units').insert(rows);
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: root,
      on_hand_quantity: count, available_quantity: count, reserved_quantity: 0, committed_quantity: 0,
      last_evaluated_at: new Date() }).onConflict(['shop_id', 'lasyncro_variant_id', 'location_code']).merge({
        on_hand_quantity: trx.raw('inventory_truth.on_hand_quantity + ?', [count]),
        available_quantity: trx.raw('inventory_truth.available_quantity + ?', [count]), updated_at: new Date(),
      });
    await trx('inventory_movements').insert({ lasyncro_inventory_movement_id: crypto.randomUUID(), device_event_id: crypto.randomUUID(),
      shop_id: shopId, lasyncro_variant_id: variantId, movement_type: 'inbound_purchase', quantity_delta: count,
      location_code: root, reference_type: 'test_seed', reference_id: crypto.randomUUID(), platform: 'wms',
      triggered_by: 'test_seed', occurred_at: new Date() });
    return rows.map(r => r.lasyncro_unit_id);
  });
  return { root, ids };
}

test('label stock and history read persisted issuance and attachment evidence with tenant scope', async () => {
  const fx = await fixture();
  const shopId = fx.shop.shopId, variantId = fx.variants[0].lasyncro_variant_id;
  const { root } = await seed(shopId, variantId, 2);
  const operationId = crypto.randomUUID();
  const issued = await withTenant(shopId, trx => issueUnitLabels(trx, {
    shopId, operatorId: fx.A.userId, operationId, variantId, locationCode: root, quantity: 2,
  }));
  await withTenant(shopId, trx => acknowledgeIssuedUnitLabel(trx, shopId, fx.A.userId,
    operationId, issued[0].lasyncro_unit_id));
  const stock = await withTenant(shopId, trx => readUnitLabelStock(trx, shopId, variantId, root));
  // Existing fixture stock: 25. Additional seeded units: 2.
  expect(stock).toMatchObject({ total_stock: 27, physically_labeled: 1, issued_units: 2, awaiting_attachment: 1 });
  const history = await withTenant(shopId, trx => listUnitLabelHistory(trx, shopId, { page: 1, variantId }));
  expect(history.total).toBe(1);
  expect(history.items[0]).toMatchObject({ operation_id: operationId, operator_id: fx.A.userId,
    location_code: root, quantity: 2, attached_count: 1, issued_count: 2, stage: 'partially_attached' });
  expect(history.items[0].issued_at).toBeTruthy();
  const byLsu = await withTenant(shopId, trx => listUnitLabelHistory(trx, shopId, {
    page: 1, query: issued[0].lasyncro_unit_id,
  }));
  expect(byLsu.items.map(item => item.operation_id)).toContain(operationId);
  const other = await fixture();
  expect((await withTenant(other.shop.shopId, trx => listUnitLabelHistory(trx, other.shop.shopId,
    { page: 1, query: issued[0].lasyncro_unit_id }))).total).toBe(0);

  expect(history.items[0].lifecycle_stage).toBe('stored_inventory');

  const searched = await withTenant(shopId, trx =>
    listUnitLabelHistory(trx, shopId, {
      page: 1, query: issued[0].lasyncro_unit_id,
    }));

  expect(searched.total).toBe(1);
  expect(searched.items[0]).toMatchObject({
    operation_id: operationId,
    issued_count: 2,
    attached_count: 1,
    lifecycle_stage: 'stored_inventory',
    stage: 'partially_attached',
  });

  const account = await withTenant(shopId, async trx => {
    const user = await trx('users')
      .where({ shop_id: shopId, id: fx.A.userId })
      .first('email');

    await trx('users')
      .where({ shop_id: shopId, id: fx.A.userId })
      .update({ first_name: '', last_name: '' });

    return user;
  });

  expect(account?.email).toBeTruthy();

  const fallback = await withTenant(shopId, trx =>
    listUnitLabelHistory(trx, shopId, { page: 1, variantId }));

  expect(fallback.items[0].operator_name).toBe(account.email);

});

test('per-unit issuance retries the same LSUs; acknowledgement preserves stock and movement history', async () => {
  const fx = await fixture();
  const variantId = fx.variants[0].lasyncro_variant_id;
  const { root } = await seed(fx.shop.shopId, variantId, 3);
  const operationId = crypto.randomUUID();
  const input = { shopId: fx.shop.shopId, operatorId: fx.A.userId, operationId, variantId, locationCode: root, quantity: 2 };
  const before = await withTenant(fx.shop.shopId, async trx => ({
    truth: await trx('inventory_truth').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: variantId, location_code: root }).first(),
    movements: Number((await trx('inventory_movements').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: variantId }).count('* as n').first())?.n),
  }));
  const first = await withTenant(fx.shop.shopId, trx => issueUnitLabels(trx, input));
  const retry = await withTenant(fx.shop.shopId, trx => issueUnitLabels(trx, input));
  expect(retry.map(r => r.lasyncro_unit_id)).toEqual(first.map(r => r.lasyncro_unit_id));
  const pdf = await withTenant(fx.shop.shopId, trx => generateUnitLabelsForUnits(trx, fx.shop.shopId, first.map(r => r.lasyncro_unit_id)));
  expect((await PDFDocument.load(pdf!)).getPageCount()).toBe(2);
  const attached = await withTenant(fx.shop.shopId, trx => acknowledgeIssuedUnitLabel(trx, fx.shop.shopId, fx.A.userId,
    operationId, first[0].lasyncro_unit_id));
  expect(attached.replayed).toBe(false);
  expect((await withTenant(fx.shop.shopId, trx => acknowledgeIssuedUnitLabel(trx, fx.shop.shopId, fx.A.userId,
    operationId, first[0].lasyncro_unit_id))).replayed).toBe(true);
  const after = await withTenant(fx.shop.shopId, async trx => ({
    truth: await trx('inventory_truth').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: variantId, location_code: root }).first(),
    movements: Number((await trx('inventory_movements').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: variantId }).count('* as n').first())?.n),
    unit: await trx('inventory_units').where({ shop_id: fx.shop.shopId, lasyncro_unit_id: first[0].lasyncro_unit_id }).first(),
  }));
  expect(after.truth.on_hand_quantity).toBe(before.truth.on_hand_quantity);
  expect(after.truth.reserved_quantity).toBe(before.truth.reserved_quantity);
  expect(after.movements).toBe(before.movements);
  expect(after.unit.label_printed_at).not.toBeNull();
});

test('concurrent attempts cannot claim one LSU twice; changed stock blocks attachment without recycling the claim', async () => {
  const fx = await fixture();
  const variantId = fx.variants[0].lasyncro_variant_id;
  const { root } = await seed(fx.shop.shopId, variantId, 1);
  const input = { shopId: fx.shop.shopId, operatorId: fx.A.userId, variantId, locationCode: root, quantity: 1 };
  type Outcome = PromiseSettledResult<Awaited<ReturnType<typeof issueUnitLabels>>>;
  let completion: Promise<Outcome[]> | undefined;
  const workerPids: number[] = [];

  try {
    await withTenant(fx.shop.shopId, async trx => {
      await trx('inventory_units').where({
        shop_id: fx.shop.shopId, lasyncro_variant_id: variantId,
        status: 'stowed', current_location_code: root
      }).forUpdate().select('id');

      const holder = Number((await trx.raw(
        'SELECT pg_backend_pid() AS pid'
      )).rows[0].pid);

      completion = Promise.allSettled([1, 2].map(() =>
        withTenant(fx.shop.shopId, async t => {
          workerPids.push(Number((await t.raw(
            'SELECT pg_backend_pid() AS pid'
          )).rows[0].pid));
          return issueUnitLabels(t, {
            ...input, operationId: crypto.randomUUID()
          });
        })
      ));

      const deadline = Date.now() + 10000;
      for (;;) {
        if (workerPids.length === 2) {
          const observed = await trx.raw(`
            WITH RECURSIVE blockers(waiter, blocker) AS (
              SELECT p.pid, b.pid
              FROM unnest(?::int[]) AS p(pid)
              CROSS JOIN LATERAL
                unnest(pg_blocking_pids(p.pid)) AS b(pid)
              UNION
              SELECT x.waiter, b.pid
              FROM blockers x
              CROSS JOIN LATERAL
                unnest(pg_blocking_pids(x.blocker)) AS b(pid)
            )
            SELECT count(DISTINCT waiter)::int AS n
            FROM blockers WHERE blocker = ?
          `, [workerPids, holder]);

          if (Number(observed.rows[0].n) === 2) break;
        }
        if (Date.now() > deadline)
          throw new Error('UNIT_LABEL_OVERLAP_NOT_ESTABLISHED');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    });
  } finally {
    if (completion) await completion;
  }

  const outcomes = await completion!;
  expect(outcomes.filter(o => o.status === 'fulfilled')).toHaveLength(1);
  const issued = outcomes.find((o): o is PromiseFulfilledResult<Awaited<ReturnType<typeof issueUnitLabels>>> => o.status === 'fulfilled')!.value;
  // The durable primary key, not client timing, is the duplicate-issuance authority.
  const claims = await withTenant(fx.shop.shopId, trx => trx('unit_label_issuances').where({ shop_id: fx.shop.shopId }));
  expect(claims).toHaveLength(1);
  await withTenant(fx.shop.shopId, async trx => {
    await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
    await trx('inventory_truth').where({ shop_id: fx.shop.shopId, lasyncro_variant_id: variantId, location_code: root })
      .update({ updated_at: new Date(Date.now() + 1000) });
  });
  await expect(withTenant(fx.shop.shopId, trx => acknowledgeIssuedUnitLabel(trx, fx.shop.shopId, fx.A.userId,
    claims[0].operation_id, issued[0].lasyncro_unit_id))).rejects.toThrow('UNIT_LABEL_STOCK_CHANGED');
  expect((await withTenant(fx.shop.shopId, trx => trx('unit_label_issuances').where({ shop_id: fx.shop.shopId }).first())).acknowledged_at).toBeNull();
});

test('issuance and reads remain tenant scoped', async () => {
  const first = await fixture(), second = await fixture();
  const variantId = first.variants[0].lasyncro_variant_id;
  const { root } = await seed(first.shop.shopId, variantId, 1);
  const operationId = crypto.randomUUID();
  await withTenant(first.shop.shopId, trx => issueUnitLabels(trx, {
    shopId: first.shop.shopId, operatorId: first.A.userId, operationId, variantId, locationCode: root, quantity: 1,
  }));
  expect(await withTenant(second.shop.shopId, trx => readUnitLabelIssuance(trx, second.shop.shopId, operationId))).toEqual([]);
  await expect(withTenant(second.shop.shopId, trx => issueUnitLabels(trx, {
    shopId: second.shop.shopId, operatorId: second.A.userId, operationId: crypto.randomUUID(),
    variantId, locationCode: root, quantity: 1,
  }))).rejects.toThrow();
});

test('quantity Pick can settle issued stock without attachment confirmation', async () => {
  const fx = await fixture();
  const variantId = fx.variants[0].lasyncro_variant_id;
  const { root, ids } = await seed(fx.shop.shopId, variantId, 2);
  const issued = await withTenant(fx.shop.shopId, trx => issueUnitLabels(trx, {
    shopId: fx.shop.shopId, operatorId: fx.A.userId, operationId: crypto.randomUUID(),
    variantId, locationCode: root, quantity: 1,
  }));
  const other = ids.find(id => id !== issued[0].lasyncro_unit_id)!;
  const resolved = await withTenant(fx.shop.shopId, trx => resolvePickUnits(trx, {
    shopId: fx.shop.shopId, locationCode: root, lasyncroVariantId: variantId,
    quantity: 1, unitIds: [other], operatorId: fx.A.userId,
  }));
  expect(resolved.unitIds).toEqual([other]);
  expect(resolved.settledUnits).toEqual([]);
  expect(resolved.uncertainUnitIds).not.toContain(issued[0].lasyncro_unit_id);
  const combined = await withTenant(fx.shop.shopId, trx => resolvePickUnits(trx, {
    shopId: fx.shop.shopId, locationCode: root, lasyncroVariantId: variantId,
    quantity: 2, unitIds: [other], operatorId: fx.A.userId,
  }));
  expect(combined.unitIds).toEqual([other]);
  expect(combined.settledUnits.map(u => u.lasyncro_unit_id))
    .toContain(issued[0].lasyncro_unit_id);

  const exact = await withTenant(fx.shop.shopId, trx => resolvePickUnits(trx, {
    shopId: fx.shop.shopId, locationCode: root, lasyncroVariantId: variantId,
    quantity: 1, unitIds: [issued[0].lasyncro_unit_id], operatorId: fx.A.userId,
  }));
  expect(exact.unitIds).toEqual([issued[0].lasyncro_unit_id]);
});

test('a custody change rejects attachment and keeps the original issuance pending', async () => {
  const fx = await fixture();
  const variantId = fx.variants[0].lasyncro_variant_id;
  const { root } = await seed(fx.shop.shopId, variantId, 1);
  const operationId = crypto.randomUUID();
  const [issued] = await withTenant(fx.shop.shopId, trx => issueUnitLabels(trx, {
    shopId: fx.shop.shopId, operatorId: fx.A.userId, operationId,
    variantId, locationCode: root, quantity: 1,
  }));
  await withTenant(fx.shop.shopId, trx => trx('inventory_units')
    .where({ shop_id: fx.shop.shopId, lasyncro_unit_id: issued.lasyncro_unit_id })
    .update({ identity_unverified: true }));
  await expect(withTenant(fx.shop.shopId, trx => acknowledgeIssuedUnitLabel(trx,
    fx.shop.shopId, fx.A.userId, operationId, issued.lasyncro_unit_id))).rejects.toThrow('UNIT_LABEL_CUSTODY_CHANGED');
  const claim = await withTenant(fx.shop.shopId, trx => trx('unit_label_issuances')
    .where({ shop_id: fx.shop.shopId, operation_id: operationId }).first());
  expect(claim.acknowledged_at).toBeNull();
  await expect(withTenant(fx.shop.shopId, trx => renderIssuedUnitLabels(
    trx, fx.shop.shopId, fx.A.userId, operationId
  ))).rejects.toThrow('UNIT_LABEL_CUSTODY_CHANGED');
});

test('Free Stow permits issued and unissued units under normal custody rules', async () => {
  const previous = process.env.FREE_STOW_ENABLED;
  process.env.FREE_STOW_ENABLED = 'true';
  try {
    const fx = await fixture();
    const shopId = fx.shop.shopId, variantId = fx.variants[0].lasyncro_variant_id;
    const { root, ids } = await seed(shopId, variantId, 2);
    const destination = `L2-${crypto.randomBytes(4).toString('hex')}`;
    await withTenant(shopId, async trx => {
      const warehouse = await trx('warehouse_locations').where({ shop_id: shopId, location_code: root }).first('warehouse_id');
      await trx('warehouse_locations').insert({ shop_id: shopId, warehouse_id: warehouse.warehouse_id,
        location_code: destination, type: 'bin', zone_type: 'pick', active: true, parent_location_code: root });
    });
    const [issued] = await withTenant(shopId, trx => issueUnitLabels(trx, {
      shopId, operatorId: fx.A.userId, operationId: crypto.randomUUID(), variantId, locationCode: root, quantity: 1,
    }));
    const other = ids.find(id => id !== issued.lasyncro_unit_id)!;
    const before = await withTenant(shopId, async trx => ({
      source: await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: root }).first(),
      moves: Number((await trx('inventory_movements').where({ shop_id: shopId, reference_type: 'free_stow' }).count('* as n').first())?.n),
    }));
    const version = async (id: string) => withTenant(shopId, trx => trx('inventory_units')
      .where({ shop_id: shopId, lasyncro_unit_id: id }).first(trx.raw('updated_at::text AS custody_version')));
    const issuedVersion = (await version(issued.lasyncro_unit_id)).custody_version;
    await withTenant(shopId, trx => moveFreeStow(trx, shopId, fx.A.userId, {
      operation_id: crypto.randomUUID(), source_scan: root, destination_scan: destination,
      lasyncro_unit_id: issued.lasyncro_unit_id, custody_version: issuedVersion,
    }));
    const otherVersion = (await version(other)).custody_version;
    await withTenant(shopId, trx => moveFreeStow(trx, shopId, fx.A.userId, {
      operation_id: crypto.randomUUID(), source_scan: root, destination_scan: destination,
      lasyncro_unit_id: other, custody_version: otherVersion,
    }));
    const units = await withTenant(shopId, trx => trx('inventory_units').where({ shop_id: shopId })
      .whereIn('lasyncro_unit_id', [issued.lasyncro_unit_id, other]).select('lasyncro_unit_id', 'current_location_code'));
    expect(units.find(u => u.lasyncro_unit_id === issued.lasyncro_unit_id)?.current_location_code).toBe(destination);
    const after = await withTenant(shopId, trx => trx('inventory_truth')
      .where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: root }).first());
    expect(Number(after.on_hand_quantity)).toBe(Number(before.source.on_hand_quantity) - 2);
    expect(units.find(u => u.lasyncro_unit_id === other)?.current_location_code).toBe(destination);
  } finally {
    if (previous === undefined) delete process.env.FREE_STOW_ENABLED;
    else process.env.FREE_STOW_ENABLED = previous;
  }
});

test('product-barcode Pack replacement does not exclude issued stock', async () => {
  const previous = process.env.PACK_EXCEPTION_CYCLES_ENABLED;
  process.env.PACK_EXCEPTION_CYCLES_ENABLED = 'true';
  try {
    const fx = await fixture(), shopId = fx.shop.shopId, variant = fx.variants[0];
    const variantId = variant.lasyncro_variant_id, root = `WH-${shopId}-ROOT`;
    const original = `L2-PICK-${crypto.randomBytes(3).toString('hex')}`;
    const replacement = `L2-REPLACE-${crypto.randomBytes(3).toString('hex')}`;
    const { ids } = await seed(shopId, variantId, 3);
    await withTenant(shopId, async trx => {
      const warehouse = await trx('warehouse_locations').where({ shop_id: shopId, location_code: root }).first('warehouse_id');
      for (const code of [original, replacement]) await trx('warehouse_locations').insert({ shop_id: shopId,
        warehouse_id: warehouse.warehouse_id, location_code: code, type: 'bin', zone_type: 'pick', active: true,
        parent_location_code: root });
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: root })
        .update({ on_hand_quantity: trx.raw('on_hand_quantity - 3'), available_quantity: trx.raw('available_quantity - 3') });
      await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: original,
        on_hand_quantity: 3, available_quantity: 3, reserved_quantity: 0, committed_quantity: 0, last_evaluated_at: new Date() });
      await trx('inventory_units').where({ shop_id: shopId }).whereIn('lasyncro_unit_id', ids)
        .update({
          current_location_code: original,
          label_printed_at: new Date(),
        });
    });
    const orderId = await seedOrder(shopId, variant, 3);
    const auth = { Authorization: `Bearer ${fx.shop.ownerToken}` };
    const release = await request(app).post('/api/v1/wms/batch/release').set(auth)
      .send({ priority_order_ids: [orderId], exclusive: true });
    expect(release.status).toBe(201);
    const batchId = release.body.pick_batch_id as string;
    const allocation = await withTenant(shopId, trx => trx('pick_reservation_allocations')
      .where({ shop_id: shopId, pick_batch_id: batchId, location_code: original }).first());
    expect(Number(allocation.quantity)).toBe(3);
    const generation = (await claim(fx.A.token, batchId)).body.pick_claim_generation;
    const picked = await request(app)
      .post(`/api/v1/wms/batch/${batchId}/exception`)
      .set({ Authorization: `Bearer ${fx.A.token}` })
      .send({
        lasyncro_line_item_id: allocation.lasyncro_line_item_id,
        lasyncro_variant_id: variantId,
        reservation_allocation_id: allocation.allocation_id,
        location_code: original,
        exception_type: 'short_pick',
        stage: 'pick',
        quantity_required: 3,
        quantity_found: 1,
        lasyncro_unit_ids: [ids[0]],
        device_event_id: crypto.randomUUID(),
        pick_claim_generation: generation,
      });
    expect({ status: picked.status, body: picked.body })
      .toMatchObject({ status: 201 });
    expect((await complete(fx.A.token, batchId, generation)).status).toBe(200);
    const lineId = allocation.lasyncro_line_item_id as string;
    const source = await withTenant(shopId, trx => trx('pick_exceptions')
      .where({ shop_id: shopId, pick_batch_id: batchId, lasyncro_line_item_id: lineId }).first('pick_exception_id'));
    const open = await request(app).post(`/api/v1/wms/batch/${batchId}/pack/orders/${orderId}/open`)
      .set({ Authorization: `Bearer ${fx.A.token}` }).send({});
    expect(open.status).toBe(200);
    const raised = await withTenant(shopId, trx => appendPackExceptionSource(trx, {
      shopId, actorId: fx.A.userId, batchId, orderId, lineId, sourceExceptionId: source.pick_exception_id,
      deviceEventId: crypto.randomUUID(), packSessionId: open.body.pack_session.id,
    }));
    await withTenant(shopId, trx => changeProblemCenterAccess(trx, shopId, fx.shop.ownerId, fx.A.userId, true));
    const replacementIds = (await seed(shopId, variantId, 2)).ids;
    await withTenant(shopId, async trx => {
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: root })
        .update({ on_hand_quantity: trx.raw('on_hand_quantity - 2'), available_quantity: trx.raw('available_quantity - 2') });
      await trx('inventory_truth').insert({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: replacement,
        on_hand_quantity: 2, available_quantity: 2, reserved_quantity: 0, committed_quantity: 0, last_evaluated_at: new Date() });
      await trx('inventory_units').where({ shop_id: shopId }).whereIn('lasyncro_unit_id', replacementIds)
        .update({ current_location_code: replacement });
    });
    const [issued] = await withTenant(shopId, trx => issueUnitLabels(trx, {
      shopId, operatorId: fx.A.userId, operationId: crypto.randomUUID(), variantId, locationCode: replacement, quantity: 1,
    }));
    const barcode = (await withTenant(shopId, trx => trx('variants')
      .where({ shop_id: shopId, lasyncro_variant_id: variantId }).first('barcode'))).barcode as string;
    const scope = { shopId, actorId: fx.A.userId, batchId, orderId, lineId,
      cycleId: raised.exception_cycle_id as string, sourceExceptionId: source.pick_exception_id as string,
      kind: 'replacement_missing' as const, locationCode: replacement, quantity: 2, productBarcode: barcode };
    const before = await withTenant(shopId, async trx => ({
      truth: await trx('inventory_truth').where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: replacement }).first(),
      moves: Number((await trx('inventory_movements').where({ shop_id: shopId, reference_type: 'pack_replacement_acquisition' }).count('* as n').first())?.n),
    }));
    const acquired = await withTenant(shopId, trx => acquirePackReplacement(trx, {
      ...scope, operationId: crypto.randomUUID(),
    }));
    expect(acquired.unit_ids).toHaveLength(2);
    expect(acquired.unit_ids).toContain(issued.lasyncro_unit_id);
    expect(acquired.exact_identity).toBe(false);
    expect(await withTenant(shopId, trx => trx('inventory_units')
      .where({ shop_id: shopId, lasyncro_unit_id: issued.lasyncro_unit_id }).first('current_location_code')))
      .toMatchObject({ current_location_code: null });
    expect(Number((await withTenant(shopId, trx => trx('inventory_truth')
      .where({ shop_id: shopId, lasyncro_variant_id: variantId, location_code: replacement })
      .first('on_hand_quantity'))).on_hand_quantity)).toBe(Number(before.truth.on_hand_quantity) - 2);
    expect((await withTenant(shopId, trx => trx('unit_label_issuances as i')
      .join('inventory_units as u', function () { this.on('u.id', '=', 'i.unit_id').andOn('u.shop_id', '=', 'i.shop_id'); })
      .where({ 'i.shop_id': shopId, 'u.lasyncro_unit_id': issued.lasyncro_unit_id })
      .first('i.acknowledged_at')))?.acknowledged_at).toBeNull();
  } finally {
    if (previous === undefined) delete process.env.PACK_EXCEPTION_CYCLES_ENABLED;
    else process.env.PACK_EXCEPTION_CYCLES_ENABLED = previous;
  }
});
