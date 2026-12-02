import type { Knex } from 'knex';

/** RC1330: ordinary Recount receipts; no historical observations are rewritten. */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE scan_act_terminal_noncommitments
      DROP CONSTRAINT scan_act_terminal_noncommitments_operation_kind_check;
    ALTER TABLE scan_act_terminal_noncommitments
      ADD CONSTRAINT scan_act_terminal_noncommitments_operation_kind_check CHECK (
        operation_kind IN ('free-stow', 'problem-bin-quarantine',
          'problem-bin-registration', 'problem-bin-registration-settlement',
          'problem-bin-legacy-settlement', 'recount')
      );

    ALTER TABLE inventory_recount_tasks ADD CONSTRAINT recount_tasks_shop_identity_unique
      UNIQUE (shop_id, recount_task_id);
    CREATE TABLE recount_operation_receipts (
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
      operator_id integer NOT NULL CHECK (operator_id > 0),
      operation_id uuid NOT NULL,
      recount_task_id uuid NOT NULL,
      FOREIGN KEY (shop_id, recount_task_id) REFERENCES inventory_recount_tasks(shop_id, recount_task_id) ON DELETE RESTRICT,
      request jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object'),
      result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
      recorded_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (shop_id, operator_id, operation_id),
      CHECK (COALESCE(request->>'operation_id' = operation_id::text, false)),
      CHECK (COALESCE(request->>'task_id' = recount_task_id::text, false)),
      CHECK (COALESCE(request->>'action' IN ('claim', 'count', 'skip', 'finding', 'finish'), false))
    );
    ALTER TABLE recount_operation_receipts ENABLE ROW LEVEL SECURITY;
    ALTER TABLE recount_operation_receipts FORCE ROW LEVEL SECURITY;
    CREATE POLICY recount_operation_receipts_tenant ON recount_operation_receipts
      USING (shop_id = current_setting('app.current_tenant')::integer)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::integer);
    CREATE FUNCTION prevent_recount_operation_receipt_mutation()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'RECOUNT_OPERATION_RECEIPT_IMMUTABLE';
      END
      $$;
    CREATE TRIGGER recount_operation_receipt_immutable BEFORE UPDATE OR DELETE
      ON recount_operation_receipts FOR EACH ROW
      EXECUTE FUNCTION prevent_recount_operation_receipt_mutation();
    REVOKE ALL ON recount_operation_receipts FROM PUBLIC, sf_app;
    GRANT SELECT, INSERT ON recount_operation_receipts TO sf_app;
  `);
}

export async function down(_knex: Knex): Promise<void> {
  throw new Error('RECOUNT_OPERATION_RECOVERY_FORWARD_ONLY');
}
