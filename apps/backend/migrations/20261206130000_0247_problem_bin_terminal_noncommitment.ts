import type { Knex } from 'knex';

/** RC1330 — durable, append-only terminal non-commitment. */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE scan_act_terminal_noncommitments (
      shop_id integer NOT NULL
        REFERENCES shops(id) ON DELETE RESTRICT,
      operation_kind text NOT NULL CHECK (
        operation_kind IN (
          'free-stow',
          'problem-bin-quarantine',
          'problem-bin-registration',
          'problem-bin-registration-settlement',
          'problem-bin-legacy-settlement'
        )
      ),
      operation_id uuid NOT NULL,
      operator_id integer NOT NULL CHECK (operator_id > 0),
      request jsonb NOT NULL
        CHECK (jsonb_typeof(request) = 'object'),
      recorded_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (
        shop_id, operation_kind, operation_id, operator_id
      ),
      CHECK (
        COALESCE(
          lower(CASE
            WHEN operation_kind = 'problem-bin-quarantine'
              THEN request->>'device_event_id'
            ELSE request->>'operation_id'
          END) = operation_id::text,
          false
        )
      )
    );

    ALTER TABLE scan_act_terminal_noncommitments
      ENABLE ROW LEVEL SECURITY;

    ALTER TABLE scan_act_terminal_noncommitments
      FORCE ROW LEVEL SECURITY;

    CREATE POLICY scan_act_terminal_noncommitments_tenant
      ON scan_act_terminal_noncommitments
      USING (
        shop_id = current_setting('app.current_tenant')::integer
      )
      WITH CHECK (
        shop_id = current_setting('app.current_tenant')::integer
      );

    CREATE FUNCTION prevent_scan_act_noncommitment_mutation()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'SCAN_ACT_NONCOMMITMENT_IMMUTABLE';
      END
      $$;

    CREATE TRIGGER scan_act_noncommitment_immutable
      BEFORE UPDATE OR DELETE
      ON scan_act_terminal_noncommitments
      FOR EACH ROW EXECUTE FUNCTION
        prevent_scan_act_noncommitment_mutation();

    REVOKE ALL ON scan_act_terminal_noncommitments FROM sf_app;

    GRANT SELECT, INSERT ON
      scan_act_terminal_noncommitments TO sf_app;
  `);
}

export async function down(_knex: Knex): Promise<void> {
  throw new Error('SCAN_ACT_NONCOMMITMENT_FORWARD_ONLY');
}
