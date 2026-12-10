import type { Knex } from 'knex';

/**
 * MIGRATION 0256 — default packaging (SF-SHIP-S3-LABEL-INTELLIGENCE-001, owner correction C02)
 * --------------------------------------------------------------------------------------------
 * Additive. One optional default packaging profile per shop: new packages start with it and the operator can
 * change it while the package is open (Package 1 also before its first scan). Only an active profile can be the
 * default; deactivating the default clears the flag. Nothing is backfilled.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE packaging_profiles ADD COLUMN is_default boolean NOT NULL DEFAULT false;
    ALTER TABLE packaging_profiles ADD CONSTRAINT packaging_profiles_default_active_ck CHECK (NOT is_default OR active);
    CREATE UNIQUE INDEX packaging_profiles_one_default_uq ON packaging_profiles (shop_id) WHERE is_default;
    GRANT UPDATE (is_default) ON packaging_profiles TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    REVOKE UPDATE (is_default) ON packaging_profiles FROM sf_app;
    DROP INDEX packaging_profiles_one_default_uq;
    ALTER TABLE packaging_profiles DROP CONSTRAINT packaging_profiles_default_active_ck;
    ALTER TABLE packaging_profiles DROP COLUMN is_default;
  `);
}
