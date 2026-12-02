import type { Knex } from 'knex';

/**
 * 0236 — SF-PACK-B2-1-LABEL-SAFETY (Option B): durable carrier-label purchase attempts.
 *
 * A paid label purchase is an external, non-idempotent side effect. Each purchase is recorded as an
 * attempt BEFORE the carrier is called (short transaction), so a timeout, a failed persistence or a
 * crash can never lose the knowledge that a purchase may have happened. The attempt id doubles as the
 * provider reference (Shippo transaction metadata, Sendcloud v3 external_reference_id), which makes the
 * outcome reconcilable by lookup instead of by repurchase.
 *
 * Invariants (database-enforced):
 *   - At most one attempt per order in intent / calling / uncertain / manual_required / purchased
 *     (partial unique index): an open or purchased attempt blocks any new purchase.
 *   - Only the contract's state transitions are possible; terminal rows (failed_definitive, voided)
 *     are immutable; identity columns never change; rows are never deleted.
 *   - purchased rows reference their order_shipment_tracking row; manual resolutions record who and why.
 *   - CORRECTION-005 (REVIEW-004 D3/D9): a human decision that re-opens purchasing (failed_definitive, voided)
 *     carries adapter-verified carrier evidence (resolution_evidence / void_evidence). Voiding is recorded in its
 *     own void_* columns so an earlier resolution is never rewritten. Recorded resolution and void fields, and
 *     recorded provider references, are immutable once set.
 * Tenant isolation: ENABLE + FORCE RLS on app.current_tenant (0234/0235 pattern); sf_app may insert and
 * update lifecycle columns only.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE TABLE carrier_label_purchase_attempts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      lasyncro_order_id uuid NOT NULL REFERENCES orders(lasyncro_order_id) ON DELETE CASCADE,
      pick_batch_id uuid NULL,
      carrier_code varchar(32) NOT NULL,
      provider_api varchar(32) NOT NULL
        CHECK (provider_api IN ('shippo', 'sendcloud_v3', 'sendcloud_v2')),
      state varchar(24) NOT NULL
        CHECK (state IN ('intent', 'calling', 'purchased', 'uncertain', 'manual_required', 'failed_definitive', 'voided')),
      provider_rate_id text NULL,
      provider_object_id text NULL,
      shipment_tracking_id uuid NULL REFERENCES order_shipment_tracking(id) ON DELETE RESTRICT,
      outcome_detail jsonb NULL,
      created_by integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      calling_started_at timestamptz NULL,
      resolved_by integer NULL REFERENCES users(id) ON DELETE RESTRICT,
      resolution_reason text NULL,
      resolved_at timestamptz NULL,
      resolution_evidence jsonb NULL,
      voided_by integer NULL REFERENCES users(id) ON DELETE RESTRICT,
      void_reason text NULL,
      void_evidence jsonb NULL,
      voided_at timestamptz NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      -- A purchased attempt always points at its persisted label.
      CONSTRAINT carrier_label_attempts_purchased_ck CHECK (
        state <> 'purchased' OR shipment_tracking_id IS NOT NULL
      ),
      -- A manual resolution is recorded whole (who, why, when) or not at all.
      CONSTRAINT carrier_label_attempts_resolution_ck CHECK (
        (resolved_by IS NULL) = (resolved_at IS NULL)
        AND (resolved_by IS NULL) = (resolution_reason IS NULL)
      ),
      -- Evidence belongs to a recorded resolution; a human failure needs it.
      CONSTRAINT carrier_label_attempts_resolution_evidence_ck CHECK (
        (resolution_evidence IS NULL OR resolved_by IS NOT NULL)
        AND (resolved_by IS NULL OR state <> 'failed_definitive' OR resolution_evidence IS NOT NULL)
      ),
      -- A void is recorded whole (who, why, evidence, when), and only on a voided attempt.
      CONSTRAINT carrier_label_attempts_void_record_ck CHECK (
        (voided_by IS NULL) = (voided_at IS NULL)
        AND (voided_by IS NULL) = (void_reason IS NULL)
        AND (voided_by IS NULL) = (void_evidence IS NULL)
      ),
      -- Voiding is only ever a recorded, evidenced human decision.
      CONSTRAINT carrier_label_attempts_voided_ck CHECK (
        (state = 'voided') = (voided_by IS NOT NULL)
      )
    );

    -- One open or purchased attempt per order: never two concurrent or sequential purchases.
    CREATE UNIQUE INDEX carrier_label_attempts_open_order_uq
      ON carrier_label_purchase_attempts (shop_id, lasyncro_order_id)
      WHERE state IN ('intent', 'calling', 'uncertain', 'manual_required', 'purchased');
    CREATE INDEX carrier_label_attempts_shop_state_idx
      ON carrier_label_purchase_attempts (shop_id, state);

    ALTER TABLE carrier_label_purchase_attempts ENABLE ROW LEVEL SECURITY;
    ALTER TABLE carrier_label_purchase_attempts FORCE ROW LEVEL SECURITY;
    CREATE POLICY carrier_label_attempts_tenant_isolation_policy
      ON carrier_label_purchase_attempts
      USING (shop_id = current_setting('app.current_tenant')::int)
      WITH CHECK (shop_id = current_setting('app.current_tenant')::int);

    CREATE OR REPLACE FUNCTION guard_carrier_label_purchase_attempts()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'carrier_label_purchase_attempts rows cannot be deleted';
      END IF;
      IF TG_OP = 'INSERT' THEN
        IF NEW.state <> 'intent' THEN
          RAISE EXCEPTION 'carrier_label_purchase_attempts rows must be created as intent';
        END IF;
        RETURN NEW;
      END IF;
      IF NEW.id IS DISTINCT FROM OLD.id
         OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
         OR NEW.lasyncro_order_id IS DISTINCT FROM OLD.lasyncro_order_id
         OR NEW.carrier_code IS DISTINCT FROM OLD.carrier_code
         OR NEW.provider_api IS DISTINCT FROM OLD.provider_api
         OR NEW.created_by IS DISTINCT FROM OLD.created_by
         OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'carrier_label_purchase_attempts: attempt identity is immutable';
      END IF;
      IF OLD.state IN ('failed_definitive', 'voided') THEN
        RAISE EXCEPTION 'carrier_label_purchase_attempts: a % attempt is immutable', OLD.state;
      END IF;
      IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
           (OLD.state = 'intent' AND NEW.state IN ('calling', 'uncertain', 'failed_definitive'))
        OR (OLD.state = 'calling' AND NEW.state IN ('purchased', 'uncertain', 'failed_definitive'))
        OR (OLD.state = 'uncertain' AND NEW.state IN ('purchased', 'manual_required'))
        OR (OLD.state = 'manual_required' AND NEW.state IN ('purchased', 'failed_definitive', 'voided'))
        OR (OLD.state = 'purchased' AND NEW.state = 'voided')
      ) THEN
        RAISE EXCEPTION 'carrier_label_purchase_attempts: illegal transition % -> %', OLD.state, NEW.state;
      END IF;
      -- Leaving manual_required for failed_definitive/voided is a recorded human decision. Leaving it for purchased
      -- (a label positively identified by lookup, or recorded by a human) never re-opens purchasing.
      IF NEW.state IS DISTINCT FROM OLD.state AND OLD.state = 'manual_required'
         AND NEW.state <> 'purchased' AND NEW.resolved_by IS NULL THEN
        RAISE EXCEPTION 'carrier_label_purchase_attempts: % -> % requires a recorded resolution', OLD.state, NEW.state;
      END IF;
      -- Recorded resolutions, voids and provider references are immutable once set.
      IF OLD.resolved_at IS NOT NULL AND (
           NEW.resolved_by IS DISTINCT FROM OLD.resolved_by OR NEW.resolution_reason IS DISTINCT FROM OLD.resolution_reason
        OR NEW.resolved_at IS DISTINCT FROM OLD.resolved_at OR NEW.resolution_evidence IS DISTINCT FROM OLD.resolution_evidence) THEN
        RAISE EXCEPTION 'carrier_label_purchase_attempts: a recorded resolution is immutable';
      END IF;
      IF OLD.resolved_at IS NULL AND NEW.resolved_at IS NOT NULL AND NEW.state IS NOT DISTINCT FROM OLD.state THEN
        RAISE EXCEPTION 'carrier_label_purchase_attempts: a resolution is recorded only with its state change';
      END IF;
      IF (OLD.provider_rate_id IS NOT NULL AND NEW.provider_rate_id IS DISTINCT FROM OLD.provider_rate_id)
         OR (OLD.provider_object_id IS NOT NULL AND NEW.provider_object_id IS DISTINCT FROM OLD.provider_object_id) THEN
        RAISE EXCEPTION 'carrier_label_purchase_attempts: a recorded provider reference is immutable';
      END IF;
      IF OLD.state = 'purchased' AND NEW.state = 'purchased'
         AND NEW.shipment_tracking_id IS DISTINCT FROM OLD.shipment_tracking_id THEN
        RAISE EXCEPTION 'carrier_label_purchase_attempts: a purchased label reference is immutable';
      END IF;
      NEW.updated_at := now();
      RETURN NEW;
    END $$;
    CREATE TRIGGER carrier_label_attempts_guard_insert
      BEFORE INSERT ON carrier_label_purchase_attempts
      FOR EACH ROW EXECUTE FUNCTION guard_carrier_label_purchase_attempts();
    CREATE TRIGGER carrier_label_attempts_guard_update
      BEFORE UPDATE ON carrier_label_purchase_attempts
      FOR EACH ROW EXECUTE FUNCTION guard_carrier_label_purchase_attempts();
    CREATE TRIGGER carrier_label_attempts_guard_delete
      BEFORE DELETE ON carrier_label_purchase_attempts
      FOR EACH ROW EXECUTE FUNCTION guard_carrier_label_purchase_attempts();

    -- 0105's default privileges grant SELECT/INSERT/UPDATE/DELETE on every new table;
    -- narrow them to insert + the lifecycle columns only.
    REVOKE ALL ON carrier_label_purchase_attempts FROM sf_app;
    GRANT SELECT, INSERT ON carrier_label_purchase_attempts TO sf_app;
    GRANT UPDATE (
      state, provider_rate_id, provider_object_id, shipment_tracking_id, outcome_detail,
      calling_started_at, resolved_by, resolution_reason, resolved_at, resolution_evidence,
      voided_by, void_reason, void_evidence, voided_at, updated_at
    ) ON carrier_label_purchase_attempts TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    DROP TABLE carrier_label_purchase_attempts;
    DROP FUNCTION guard_carrier_label_purchase_attempts();
  `);
}
