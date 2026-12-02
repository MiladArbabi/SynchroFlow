import type { Knex } from 'knex';

/**
 * MIGRATION 0235 — Order-scoped Pack sessions (SF-PACK-B2-1-ORDER-SESSION, decision contract r5 §L2.11)
 * ----------------------------------------------------------------------------------------------------
 * Additive only. No existing table, column, constraint, grant or row is changed,
 * and there is no migration-time data conversion: batches already in `packing`
 * under pick_batches.packed_by convert lazily at runtime (B2-S13).
 *
 *   pack_order_sessions   one row per session GENERATION of one order's Pack.
 *     - At most one `active` row per (shop, order)            (B2-S2)
 *     - Generations are unique per (shop, order)              (B2-S3)
 *     - Ended rows (closed | superseded | released) are immutable history;
 *       an active row may only refresh activity, record custody, record or
 *       clear a takeover authorization, or end exactly once.
 *     - A row can only be created for an order that is a member of the named
 *       batch in the same tenant (membership read under the caller's RLS).
 *     - last_activity_at is server-recorded only (DB clock defaults); idle and
 *       takeover eligibility are derived, never stored (B2-S5, B2-S6).
 *
 * FK behaviour mirrors the Pack evidence table pack_scan_log (0086): shop,
 * batch and order CASCADE; the operator is RESTRICT.
 * Tenant isolation: ENABLE + FORCE RLS on app.current_tenant (0234 pattern).
 * Grants: 0105's default privileges are narrowed to SELECT, INSERT and the
 * lifecycle columns only. sf_app can never DELETE or rewrite identity columns.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE pack_order_sessions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      pick_batch_id uuid NOT NULL REFERENCES pick_batches(pick_batch_id) ON DELETE CASCADE,
      lasyncro_order_id uuid NOT NULL REFERENCES orders(lasyncro_order_id) ON DELETE CASCADE,
      generation integer NOT NULL CHECK (generation >= 1),
      operator_id integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      status varchar(16) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'closed', 'superseded', 'released')),
      origin varchar(24) NOT NULL
        CHECK (origin IN ('start', 'takeover', 'legacy_conversion')),
      predecessor_id uuid NULL REFERENCES pack_order_sessions(id) ON DELETE RESTRICT,
      started_at timestamptz NOT NULL DEFAULT now(),
      last_activity_at timestamptz NOT NULL DEFAULT now(),
      ended_at timestamptz NULL,
      end_reason varchar(24) NULL
        CHECK (end_reason IS NULL OR end_reason IN ('packed', 'taken_over', 'released')),
      custody_ack_required boolean NOT NULL DEFAULT false,
      custody_acked_at timestamptz NULL,
      takeover_authorized_operator_id integer NULL REFERENCES users(id) ON DELETE RESTRICT,
      takeover_authorized_by integer NULL REFERENCES users(id) ON DELETE RESTRICT,
      takeover_authorized_at timestamptz NULL,
      takeover_reason text NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      -- Lifecycle: active rows have no end; ended rows have exactly one reason
      -- that matches their status.
      CONSTRAINT pack_order_sessions_end_ck CHECK (
        (status = 'active' AND ended_at IS NULL AND end_reason IS NULL)
        OR (status = 'closed' AND ended_at IS NOT NULL AND end_reason = 'packed')
        OR (status = 'superseded' AND ended_at IS NOT NULL AND end_reason = 'taken_over')
        OR (status = 'released' AND ended_at IS NOT NULL AND end_reason = 'released')
      ),
      -- A pending custody acknowledgement has no acknowledgement time yet.
      CONSTRAINT pack_order_sessions_custody_ck CHECK (
        NOT (custody_ack_required AND custody_acked_at IS NOT NULL)
      ),
      -- A takeover authorization is recorded whole (operator, author, time) or not at all.
      CONSTRAINT pack_order_sessions_authorization_ck CHECK (
        (takeover_authorized_operator_id IS NULL) = (takeover_authorized_by IS NULL)
        AND (takeover_authorized_operator_id IS NULL) = (takeover_authorized_at IS NULL)
      ),
      -- Generation 1 has no predecessor; later generations name one.
      CONSTRAINT pack_order_sessions_predecessor_ck CHECK (
        (generation = 1) = (predecessor_id IS NULL)
      ),
      CONSTRAINT pack_order_sessions_generation_uq UNIQUE (shop_id, lasyncro_order_id, generation)
    );

    -- B2-S2: at most one active session per order.
    CREATE UNIQUE INDEX pack_order_sessions_active_order_uq
      ON pack_order_sessions (shop_id, lasyncro_order_id)
      WHERE status = 'active';
    CREATE INDEX pack_order_sessions_shop_batch_idx
      ON pack_order_sessions (shop_id, pick_batch_id);
    CREATE INDEX pack_order_sessions_active_operator_idx
      ON pack_order_sessions (shop_id, operator_id)
      WHERE status = 'active';

    ALTER TABLE pack_order_sessions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE pack_order_sessions FORCE ROW LEVEL SECURITY;
    CREATE POLICY pack_order_sessions_tenant_isolation_policy
      ON pack_order_sessions
      USING (shop_id = current_setting('app.current_tenant')::int)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::int);

    -- Insert: the order must be a member of the named batch in the same tenant
    -- (read through the caller's RLS, so another tenant's batch is invisible).
    -- Update: ended rows are immutable; identity never changes; an active row
    -- may only refresh activity / custody / authorization or end once.
    CREATE OR REPLACE FUNCTION guard_pack_order_sessions()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'pack_order_sessions rows cannot be deleted';
      END IF;
      IF TG_OP = 'INSERT' THEN
        IF NEW.status <> 'active' THEN
          RAISE EXCEPTION 'pack_order_sessions rows must be created active';
        END IF;
        IF NOT EXISTS (
          SELECT 1 FROM pick_batch_orders pbo
          WHERE pbo.shop_id = NEW.shop_id
            AND pbo.pick_batch_id = NEW.pick_batch_id
            AND pbo.lasyncro_order_id = NEW.lasyncro_order_id
        ) THEN
          RAISE EXCEPTION 'pack_order_sessions: order % is not a member of batch % in this tenant',
            NEW.lasyncro_order_id, NEW.pick_batch_id;
        END IF;
        RETURN NEW;
      END IF;
      IF OLD.status <> 'active' THEN
        RAISE EXCEPTION 'pack_order_sessions: an ended session is immutable';
      END IF;
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
         OR NEW.pick_batch_id IS DISTINCT FROM OLD.pick_batch_id
         OR NEW.lasyncro_order_id IS DISTINCT FROM OLD.lasyncro_order_id
         OR NEW.generation IS DISTINCT FROM OLD.generation
         OR NEW.operator_id IS DISTINCT FROM OLD.operator_id
         OR NEW.origin IS DISTINCT FROM OLD.origin
         OR NEW.predecessor_id IS DISTINCT FROM OLD.predecessor_id
         OR NEW.started_at IS DISTINCT FROM OLD.started_at
         OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'pack_order_sessions: session identity is immutable';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER pack_order_sessions_guard_insert
      BEFORE INSERT ON pack_order_sessions
      FOR EACH ROW EXECUTE FUNCTION guard_pack_order_sessions();
    CREATE TRIGGER pack_order_sessions_guard_update
      BEFORE UPDATE ON pack_order_sessions
      FOR EACH ROW EXECUTE FUNCTION guard_pack_order_sessions();
    CREATE TRIGGER pack_order_sessions_guard_delete
      BEFORE DELETE ON pack_order_sessions
      FOR EACH ROW EXECUTE FUNCTION guard_pack_order_sessions();

    -- 0105's default privileges grant SELECT/INSERT/UPDATE/DELETE on every new
    -- table; narrow them to insert + the lifecycle columns only.
    REVOKE ALL ON pack_order_sessions FROM sf_app;
    GRANT SELECT, INSERT ON pack_order_sessions TO sf_app;
    GRANT UPDATE (
      status, last_activity_at, ended_at, end_reason,
      custody_ack_required, custody_acked_at,
      takeover_authorized_operator_id, takeover_authorized_by, takeover_authorized_at, takeover_reason
    ) ON pack_order_sessions TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    DROP TABLE pack_order_sessions;
    DROP FUNCTION guard_pack_order_sessions();
  `);
}
