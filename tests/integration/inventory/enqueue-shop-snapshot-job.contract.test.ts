// tests/integration/inventory/enqueue-shop-snapshot-job.contract.test.ts
//
// STOCK-PROTECT-03 Slice 4 — shared enqueueShopSnapshotJob(trx, shopId)
// helper contract. PERMANENT regression contract, authored RED.
// ===========================================================================
// REQUIRED RED (at authoring time): the production module
//   api-src/services/shop-snapshot/enqueueShopSnapshotJob
// does not exist yet — import fails with MODULE_NOT_FOUND, narrowly
// attributable to the missing Slice 4 helper, not a malformed test.

import {
  setTenantContext,
  systemTransaction,
  withTenant,
} from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { enqueueShopSnapshotJob } from 'api-src/services/shop-snapshot/enqueueShopSnapshotJob';

async function createFixtureShop(unique: string): Promise<number> {
  return systemTransaction(async (trx) => {
    const id = await createTenantShop(trx, `sp-enqueue-${unique}`);
    await setTenantContext(trx, id);
    return id;
  });
}

describe('enqueueShopSnapshotJob — shared transactional helper contract', () => {
  it('1. first enqueue creates exactly one job row', async () => {
    const shopId = await createFixtureShop('1');

    await withTenant(shopId, (trx) => enqueueShopSnapshotJob(trx, shopId));

    const rows = await withTenant(shopId, (trx) =>
      trx('shop_snapshot_jobs').where({ shop_id: shopId }).select('shop_id', 'scheduled_at'),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].shop_id).toBe(shopId);
  });

  it('2. a second enqueue for the same shop keeps exactly one row', async () => {
    const shopId = await createFixtureShop('2');

    await withTenant(shopId, (trx) => enqueueShopSnapshotJob(trx, shopId));
    await withTenant(shopId, (trx) => enqueueShopSnapshotJob(trx, shopId));

    const rows = await withTenant(shopId, (trx) =>
      trx('shop_snapshot_jobs').where({ shop_id: shopId }).select('shop_id'),
    );
    expect(rows).toHaveLength(1);
  });

  // Owner, 2026-12-27: due time and change tracking are separate (previously this refreshed scheduled_at).
  it('3. a repeated enqueue keeps the due time and gives the job a new version', async () => {
    const shopId = await createFixtureShop('3');
    const job = () => withTenant(shopId, (trx) => trx('shop_snapshot_jobs').where({ shop_id: shopId })
      .first(trx.raw('scheduled_at::text AS due'), trx.raw('xmin::text AS version')));

    await withTenant(shopId, (trx) => enqueueShopSnapshotJob(trx, shopId));
    const first = await job();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await withTenant(shopId, (trx) => enqueueShopSnapshotJob(trx, shopId));
    const second = await job();

    expect(second.due).toBe(first.due);
    expect(second.version).not.toBe(first.version);
  });

  it('4. enqueue participates in the caller transaction — visible via the same trx before commit', async () => {
    const shopId = await createFixtureShop('4');

    await withTenant(shopId, async (trx) => {
      await enqueueShopSnapshotJob(trx, shopId);
      const rows = await trx('shop_snapshot_jobs').where({ shop_id: shopId }).select('shop_id');
      expect(rows).toHaveLength(1);
    });
  });

  it('5. rolling back the caller transaction leaves no job', async () => {
    const shopId = await createFixtureShop('5');

    await withTenant(shopId, async (trx) => {
      await enqueueShopSnapshotJob(trx, shopId);
      await trx.rollback();
    }).catch(() => {
      // Expected — an explicit rollback rejects the withTenant promise chain.
    });

    const rows = await withTenant(shopId, (trx) =>
      trx('shop_snapshot_jobs').where({ shop_id: shopId }).select('shop_id'),
    );
    expect(rows).toHaveLength(0);
  });
});
