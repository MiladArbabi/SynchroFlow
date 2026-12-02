import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE problem_bin_physical_presence (
      shop_id integer NOT NULL REFERENCES shops(id),
      registration_id uuid NOT NULL,
      previous_registration_id uuid,
      lasyncro_unit_id varchar(20) NOT NULL,
      bin_scan varchar(255) NOT NULL,
      location_code varchar(255) NOT NULL,
      registered_by integer NOT NULL REFERENCES users(id),
      registered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      collection_id uuid,
      collected_by integer REFERENCES users(id),
      collected_at timestamptz,
      PRIMARY KEY (shop_id, registration_id),
      UNIQUE (shop_id, collection_id),
      CHECK (num_nonnulls(collection_id, collected_by, collected_at) IN (0, 3))
    );
    CREATE UNIQUE INDEX problem_bin_physical_presence_active
      ON problem_bin_physical_presence (shop_id, lasyncro_unit_id)
      WHERE collected_at IS NULL;
    CREATE INDEX problem_bin_physical_presence_history
      ON problem_bin_physical_presence (shop_id, lasyncro_unit_id, registered_at DESC);
    ALTER TABLE problem_bin_physical_presence ENABLE ROW LEVEL SECURITY;
    ALTER TABLE problem_bin_physical_presence FORCE ROW LEVEL SECURITY;
    CREATE POLICY problem_bin_physical_presence_tenant ON problem_bin_physical_presence
      USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer)
      WITH CHECK (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer);
    REVOKE ALL ON problem_bin_physical_presence FROM PUBLIC, sf_app;
    GRANT SELECT, INSERT ON problem_bin_physical_presence TO sf_app;
    GRANT UPDATE (collection_id, collected_by, collected_at) ON problem_bin_physical_presence TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    SET LOCAL row_security = off;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM problem_bin_physical_presence) THEN
        RAISE EXCEPTION 'Cannot drop a populated physical presence registry';
      END IF;
    END $$;
    DROP TABLE problem_bin_physical_presence;
  `);
}
