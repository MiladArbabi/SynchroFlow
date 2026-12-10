import type { Knex } from 'knex';

/**
 * MIGRATION 0263 — expected returns linked to the dispatched package (SF-SHIP-S7-RETURNS-CASCADE-001, D07)
 * -------------------------------------------------------------------------------------------------------
 * Additive only. No existing column, constraint, grant or row changes, and there is no backfill: historical
 * carrier returns keep their order-level identity (no fabricated parcel allocations, F2's spirit).
 *
 *   return_jobs.expected_from_parcel_id / expected_from_pick_batch_id
 *       The dispatched package this return is expected back from, when reliable evidence named exactly one
 *       (a carrier departure on that package's own label, or the label claim that bought its tracking).
 *       Both columns are written together: the composite FK into pack_parcels' identity key proves the
 *       package belongs to the SAME tenant and the SAME order as the return job. NULL/NULL is the honest
 *       order-level fallback when parcel identity is missing or ambiguous (RC06).
 *
 *   return_jobs_expected_parcel_uq
 *       One return per package, for the lifetime of the package — including after the return completed.
 *       This is what makes a replayed 'returned' webhook unable to create a second return (RC03), while
 *       leaving a sibling package of the same order free to have its own (the index is per parcel, not
 *       per order).
 *
 *   return_job_expected_contents
 *       Append-only snapshot of what that package was verified to hold at Pack time, taken from
 *       pack_parcel_contents at the order's current verification epoch. Exact LSU rows keep their unit
 *       (quantity 1); generic counts stay counts. Nothing is converted, inferred or defaulted: a package
 *       with no contents evidence simply gets no rows. It is expectation only — physical receipt and
 *       inspection still happen through the existing return-line path, which alone moves inventory.
 *
 * Tenant isolation: ENABLE + FORCE RLS on app.current_tenant (0254/0261 pattern). Grants narrowed to
 * SELECT + INSERT, so sf_app can never rewrite or delete an expectation it recorded.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE return_jobs
      ADD COLUMN expected_from_parcel_id uuid NULL,
      ADD COLUMN expected_from_pick_batch_id uuid NULL,
      ADD CONSTRAINT return_jobs_expected_parcel_ck CHECK (
        (expected_from_parcel_id IS NULL) = (expected_from_pick_batch_id IS NULL)
      ),
      ADD CONSTRAINT return_jobs_expected_parcel_fk
        FOREIGN KEY (shop_id, expected_from_parcel_id, lasyncro_order_id, expected_from_pick_batch_id)
        REFERENCES pack_parcels(shop_id, id, lasyncro_order_id, pick_batch_id) ON DELETE RESTRICT;

    CREATE UNIQUE INDEX return_jobs_expected_parcel_uq
      ON return_jobs (shop_id, expected_from_parcel_id) WHERE expected_from_parcel_id IS NOT NULL;

    -- RC03: the carrier event that created a return is its natural key. A replayed webhook resolves to
    -- the SAME parcel_tracking_events row (the ingest falls back to the natural key on a duplicate
    -- delivery), so this index makes a duplicate return impossible whatever the first one's status is,
    -- completed included — and whether or not package identity was available.
    CREATE UNIQUE INDEX return_jobs_triggering_event_uq
      ON return_jobs (shop_id, triggering_parcel_tracking_event_id)
      WHERE triggering_parcel_tracking_event_id IS NOT NULL;

    CREATE TABLE return_job_expected_contents (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      return_job_id uuid NOT NULL REFERENCES return_jobs(return_job_id) ON DELETE CASCADE,
      parcel_id uuid NOT NULL,
      lasyncro_line_item_id uuid NOT NULL,
      lasyncro_unit_id varchar(20) NULL,
      expected_quantity integer NOT NULL CHECK (expected_quantity >= 1),
      verification_epoch uuid NULL,
      recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      -- An exact unit is one unit; a count never carries a unit id (mirrors pack_parcel_contents).
      CONSTRAINT return_job_expected_contents_exact_ck CHECK (
        lasyncro_unit_id IS NULL OR expected_quantity = 1
      )
    );
    -- One generic row per line, one row per exact unit: a snapshot can never double-count itself.
    CREATE UNIQUE INDEX return_job_expected_contents_generic_uq
      ON return_job_expected_contents (return_job_id, lasyncro_line_item_id)
      WHERE lasyncro_unit_id IS NULL;
    CREATE UNIQUE INDEX return_job_expected_contents_exact_uq
      ON return_job_expected_contents (return_job_id, lasyncro_unit_id)
      WHERE lasyncro_unit_id IS NOT NULL;
    CREATE INDEX return_job_expected_contents_job_idx
      ON return_job_expected_contents (shop_id, return_job_id);

    ALTER TABLE return_job_expected_contents ENABLE ROW LEVEL SECURITY;
    ALTER TABLE return_job_expected_contents FORCE ROW LEVEL SECURITY;
    CREATE POLICY return_job_expected_contents_tenant_isolation_policy ON return_job_expected_contents
      USING (shop_id = current_setting('app.current_tenant')::int)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::int);

    REVOKE ALL ON return_job_expected_contents FROM sf_app;
    GRANT SELECT, INSERT ON return_job_expected_contents TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    DROP TABLE return_job_expected_contents;
    DROP INDEX IF EXISTS return_jobs_expected_parcel_uq;
    DROP INDEX IF EXISTS return_jobs_triggering_event_uq;
    ALTER TABLE return_jobs
      DROP CONSTRAINT return_jobs_expected_parcel_fk,
      DROP CONSTRAINT return_jobs_expected_parcel_ck,
      DROP COLUMN expected_from_pick_batch_id,
      DROP COLUMN expected_from_parcel_id;
  `);
}
