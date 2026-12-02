import type { Knex } from 'knex';
/** Staged missing-residual evidence only. 0243/0244 and shared custody remain untouched.
 * Allocation identity is snapshotted, not an FK to the mutable allocation table.
 * No migration execution is authorized by creation of this file.
 */
export async function up(knex:Knex):Promise<void> {
  await knex.raw(`
    CREATE TABLE pick_residual_settlement_events (
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE RESTRICT,
      device_event_id uuid NOT NULL,
      payload_fingerprint text NOT NULL CHECK (payload_fingerprint ~ '^[0-9a-f]{64}$'),
      allocation_id uuid NOT NULL,
      operation_id uuid NOT NULL,
      source_exception_id uuid NOT NULL REFERENCES pick_exceptions(pick_exception_id) ON DELETE RESTRICT,
      cycle_id uuid NULL,
      recount_line_id uuid NOT NULL REFERENCES inventory_recount_lines(recount_line_id) ON DELETE RESTRICT,
      lasyncro_order_id uuid NOT NULL,
      pick_batch_id uuid NOT NULL,
      lasyncro_line_item_id uuid NOT NULL,
      lasyncro_variant_id uuid NOT NULL,
      source_location varchar(255) NOT NULL,
      disposition varchar(30) NOT NULL CHECK (disposition = 'confirmed_missing'),
      quantity integer NOT NULL CHECK (quantity > 0),
      residual_before integer NOT NULL CHECK (residual_before > 0),
      residual_after integer NOT NULL CHECK (residual_after = 0),
      requester_id integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      resolver_id integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      authority varchar(20) NOT NULL CHECK (authority IN ('management','problem_center')),
      loss_movement_id uuid NOT NULL REFERENCES inventory_movements(lasyncro_inventory_movement_id) ON DELETE RESTRICT,
      reservation_release_movement_id uuid NOT NULL REFERENCES inventory_movements(lasyncro_inventory_movement_id) ON DELETE RESTRICT,
      loss_already_accounted boolean NOT NULL,
      evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object' AND evidence @> '{"version":1}'),
      result jsonb NOT NULL CHECK (jsonb_typeof(result) = 'object'),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY(shop_id,device_event_id),
      UNIQUE(shop_id,allocation_id),
      UNIQUE(shop_id,recount_line_id),
      UNIQUE(shop_id,loss_movement_id),
      UNIQUE(shop_id,reservation_release_movement_id),
      CHECK(quantity = residual_before),
      CHECK(requester_id <> resolver_id),
      FOREIGN KEY(shop_id,source_location) REFERENCES warehouse_locations(shop_id,location_code) ON DELETE RESTRICT
    );
    ALTER TABLE pick_residual_settlement_events ENABLE ROW LEVEL SECURITY;
    ALTER TABLE pick_residual_settlement_events FORCE ROW LEVEL SECURITY;
    CREATE POLICY pick_residual_settlement_tenant ON pick_residual_settlement_events
      USING(shop_id = current_setting('app.current_tenant')::integer)
      WITH CHECK(shop_id = current_setting('app.current_tenant')::integer);
    REVOKE ALL ON pick_residual_settlement_events FROM sf_app;
    GRANT SELECT,INSERT ON pick_residual_settlement_events TO sf_app;
    CREATE FUNCTION guard_pick_residual_settlement_event() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'PICK_RESIDUAL_EVIDENCE_IMMUTABLE'; END IF;
      IF NOT EXISTS (
        SELECT 1 FROM pick_exceptions pe JOIN order_line_items oli ON oli.lasyncro_line_item_id = pe.lasyncro_line_item_id
          JOIN orders o ON o.lasyncro_order_id = oli.lasyncro_order_id
          JOIN pick_reservation_allocations a ON a.allocation_id = NEW.allocation_id AND a.shop_id = NEW.shop_id
        WHERE pe.shop_id = NEW.shop_id AND pe.pick_exception_id = NEW.source_exception_id
          AND pe.reservation_allocation_id = NEW.allocation_id AND pe.pick_batch_id = NEW.pick_batch_id
          AND pe.lasyncro_line_item_id = NEW.lasyncro_line_item_id AND pe.lasyncro_variant_id = NEW.lasyncro_variant_id
          AND pe.raised_by = NEW.requester_id AND o.shop_id = NEW.shop_id AND oli.lasyncro_order_id = NEW.lasyncro_order_id
          AND a.lasyncro_order_id = NEW.lasyncro_order_id AND a.lasyncro_line_item_id = NEW.lasyncro_line_item_id
          AND a.lasyncro_variant_id = NEW.lasyncro_variant_id AND a.location_code = NEW.source_location) THEN
        RAISE EXCEPTION 'PICK_RESIDUAL_SCOPE_INVALID';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM inventory_movements m WHERE m.shop_id = NEW.shop_id
        AND m.lasyncro_inventory_movement_id = NEW.reservation_release_movement_id
        AND m.movement_type::text = 'reservation_release' AND m.quantity_delta = -NEW.quantity
        AND m.reference_type = 'pick_reservation_allocation' AND m.reference_id = NEW.allocation_id
        AND m.location_code = NEW.source_location AND m.lasyncro_variant_id = NEW.lasyncro_variant_id) THEN
        RAISE EXCEPTION 'PICK_RESIDUAL_RELEASE_EVIDENCE_REQUIRED';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM inventory_movements m WHERE m.shop_id = NEW.shop_id
        AND m.lasyncro_inventory_movement_id = NEW.loss_movement_id AND m.quantity_delta = -NEW.quantity
        AND m.location_code = NEW.source_location AND m.lasyncro_variant_id = NEW.lasyncro_variant_id
        AND ((NOT NEW.loss_already_accounted AND m.movement_type::text = 'shrinkage'
              AND m.reference_type = 'pick_residual_settlement' AND m.reference_id = NEW.device_event_id)
          OR (NEW.loss_already_accounted AND m.movement_type::text = 'reconciliation_correction'
              AND m.reference_type = 'recount_line' AND m.reference_id = NEW.recount_line_id))) THEN
        RAISE EXCEPTION 'PICK_RESIDUAL_LOSS_EVIDENCE_REQUIRED';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM inventory_recount_lines c WHERE c.shop_id = NEW.shop_id
        AND c.recount_line_id = NEW.recount_line_id AND c.location_code = NEW.source_location
        AND c.lasyncro_variant_id = NEW.lasyncro_variant_id AND c.variance = -NEW.quantity
        AND c.variance_reason::text = 'shrinkage' AND c.counted_at IS NOT NULL) THEN
        RAISE EXCEPTION 'PICK_RESIDUAL_PHYSICAL_EVIDENCE_REQUIRED';
      END IF;
      IF EXISTS (SELECT 1 FROM inventory_units u WHERE u.shop_id = NEW.shop_id
        AND u.lasyncro_variant_id = NEW.lasyncro_variant_id AND u.status::text IN ('received','stowed')
        AND (u.current_location_code = NEW.source_location OR
          (NEW.source_location = 'WH-' || NEW.shop_id::text || '-ROOT' AND u.status::text = 'received' AND u.current_location_code IS NULL))) THEN
        RAISE EXCEPTION 'PICK_RESIDUAL_EXACT_LSU_EVIDENCE_REQUIRED';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM inventory_truth t WHERE t.shop_id = NEW.shop_id
        AND t.lasyncro_variant_id = NEW.lasyncro_variant_id AND t.location_code = NEW.source_location
        AND t.on_hand_quantity = (NEW.evidence->'truth_before'->>'on_hand_quantity')::integer
          - CASE WHEN NEW.loss_already_accounted THEN 0 ELSE NEW.quantity END
        AND t.reserved_quantity = (NEW.evidence->'truth_before'->>'reserved_quantity')::integer - NEW.quantity
        AND t.available_quantity = GREATEST(0,t.on_hand_quantity-t.reserved_quantity)) THEN
        RAISE EXCEPTION 'PICK_RESIDUAL_PROJECTION_EVIDENCE_REQUIRED';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER pick_residual_settlement_evidence_guard BEFORE INSERT OR UPDATE OR DELETE ON pick_residual_settlement_events
      FOR EACH ROW EXECUTE FUNCTION guard_pick_residual_settlement_event();
  `);
}
export async function down(knex:Knex):Promise<void> {
  await knex.raw('LOCK TABLE pick_residual_settlement_events IN ACCESS EXCLUSIVE MODE');
  await knex.raw('SET LOCAL row_security = off');
  const result=await knex.raw('SELECT EXISTS(SELECT 1 FROM pick_residual_settlement_events) AS used');
  if(result.rows[0].used)throw new Error('PICK_RESIDUAL_ROLLBACK_BLOCKED');
  await knex.raw('DROP TABLE pick_residual_settlement_events; DROP FUNCTION guard_pick_residual_settlement_event();');
}
