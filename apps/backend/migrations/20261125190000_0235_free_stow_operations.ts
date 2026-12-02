import type { Knex } from 'knex';
/** Append-only tenant/actor receipt; this file is authored, never executed here. */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE free_stow_operations (
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
      operation_id uuid NOT NULL,
      operator_id integer NOT NULL CHECK (operator_id > 0),
      request jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object'),
      result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
      recorded_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (shop_id, operation_id),
      CHECK (jsonb_exists(request, 'operation_id') AND request->>'operation_id' IS NOT NULL AND request->>'operation_id' = operation_id::text),
      CHECK (jsonb_exists(result, 'operation_id') AND result->>'operation_id' IS NOT NULL AND result->>'operation_id' = operation_id::text)
    );
    ALTER TABLE free_stow_operations ENABLE ROW LEVEL SECURITY;
    ALTER TABLE free_stow_operations FORCE ROW LEVEL SECURITY;
    CREATE POLICY free_stow_operations_tenant ON free_stow_operations
      USING (shop_id = current_setting('app.current_tenant')::integer)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::integer);
    CREATE FUNCTION prevent_free_stow_operation_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'FREE_STOW_RECEIPT_IMMUTABLE'; END $$;
    CREATE TRIGGER free_stow_operations_immutable BEFORE UPDATE OR DELETE ON free_stow_operations
      FOR EACH ROW EXECUTE FUNCTION prevent_free_stow_operation_mutation();
    REVOKE ALL ON free_stow_operations FROM sf_app;
    GRANT SELECT, INSERT ON free_stow_operations TO sf_app;
  `);
}
export async function down(knex: Knex): Promise<void> {
  await knex.raw('LOCK TABLE free_stow_operations IN ACCESS EXCLUSIVE MODE');
  if (await knex('free_stow_operations').first()) throw new Error('FREE_STOW_RECEIPTS_EXIST');
  await knex.raw('DROP TABLE free_stow_operations; DROP FUNCTION prevent_free_stow_operation_mutation()');
}
