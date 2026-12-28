import { Knex } from 'knex';

/**
 * One pending job per shop. A repeated request keeps the due time, so activity
 * cannot postpone the job however fast it is. It still rewrites the row, which
 * gives it a new row version (`xmin`): the dispatcher deletes a job only if its
 * version is unchanged, so a change committed while the job runs gets its own run.
 */
export async function enqueueShopSnapshotJob(
  trx: Knex | Knex.Transaction,
  shopId: number
): Promise<void> {
  await trx('shop_snapshot_jobs')
    .insert({
      shop_id: shopId,
      scheduled_at: trx.fn.now(),
    })
    .onConflict(['shop_id'])
    .merge({
      scheduled_at: trx.raw('shop_snapshot_jobs.scheduled_at'),
    });
}
