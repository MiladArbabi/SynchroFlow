import type { Knex } from 'knex';

/** One durable issuance per existing unit. Pending identities are never recycled. */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE unit_label_issuances (
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
      unit_id uuid NOT NULL REFERENCES inventory_units(id) ON DELETE RESTRICT,
      operation_id uuid NOT NULL,
      operator_id integer NOT NULL CHECK (operator_id > 0),
      variant_id uuid NOT NULL,
      scan_value text,
      location_code text NOT NULL,
      requested_quantity integer NOT NULL CHECK (requested_quantity BETWEEN 1 AND 500),
      stock_version timestamptz NOT NULL,
      issued_at timestamptz NOT NULL DEFAULT now(),
      acknowledged_at timestamptz,
      PRIMARY KEY (shop_id, unit_id)
    );
    CREATE INDEX unit_label_issuances_operation ON unit_label_issuances(shop_id, operation_id);
    ALTER TABLE unit_label_issuances ENABLE ROW LEVEL SECURITY;
    ALTER TABLE unit_label_issuances FORCE ROW LEVEL SECURITY;
    CREATE POLICY unit_label_issuances_tenant ON unit_label_issuances
      USING (shop_id = current_setting('app.current_tenant')::integer)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::integer);
    REVOKE ALL ON unit_label_issuances FROM PUBLIC, sf_app;
    GRANT SELECT, INSERT, UPDATE(acknowledged_at) ON unit_label_issuances TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw('LOCK TABLE unit_label_issuances IN ACCESS EXCLUSIVE MODE');
  if (await knex('unit_label_issuances').first()) throw new Error('UNIT_LABEL_ISSUANCES_EXIST');
  await knex.raw('DROP TABLE unit_label_issuances');
}
