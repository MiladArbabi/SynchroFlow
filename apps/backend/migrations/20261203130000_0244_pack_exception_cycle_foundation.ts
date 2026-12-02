import type { Knex } from 'knex';

/** Pack-only foundation; 0243 remains custody-owned. DO NOT execute without authorization.
 * No custody schema/trigger, permission system or resolution authority is modified.
 * New-cycle terminal writes deliberately refuse until atomic order resolution is integrated.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE order_warehouse_status ADD COLUMN pack_verification_epoch uuid NULL;
    ALTER TABLE pack_scan_log ADD COLUMN verification_epoch uuid NULL;
    ALTER TABLE pack_decision_requests
      ADD COLUMN exception_cycle_id uuid NULL,
      ADD COLUMN request_event_id uuid NULL,
      ADD COLUMN request_fingerprint text NULL,
      ADD COLUMN source_exception_id uuid NULL REFERENCES pick_exceptions(pick_exception_id) ON DELETE RESTRICT,
      ADD COLUMN source_exception_ids uuid[] NULL,
      ADD COLUMN supersedes_request_id uuid NULL,
      ADD COLUMN resolution_evidence jsonb NULL,
      ADD CONSTRAINT pack_decision_shop_id_uq UNIQUE (shop_id,id),
      ADD CONSTRAINT pack_decision_successor_fk FOREIGN KEY (shop_id,supersedes_request_id)
        REFERENCES pack_decision_requests(shop_id,id) ON DELETE RESTRICT,
      ADD CONSTRAINT pack_decision_cycle_shape_ck CHECK (
        (exception_cycle_id IS NULL AND request_event_id IS NULL AND request_fingerprint IS NULL
          AND source_exception_id IS NULL AND source_exception_ids IS NULL
          AND supersedes_request_id IS NULL AND resolution_evidence IS NULL)
        OR (exception_cycle_id IS NOT NULL AND request_event_id IS NOT NULL
          AND request_fingerprint IS NOT NULL AND request_fingerprint ~ '^[0-9a-f]{64}$'
          AND source_exception_id IS NOT NULL AND source_exception_ids IS NOT NULL
          AND cardinality(source_exception_ids) > 0 AND array_ndims(source_exception_ids) = 1
          AND source_exception_id = ANY(source_exception_ids))),
      ADD CONSTRAINT pack_decision_no_self_successor_ck CHECK (supersedes_request_id IS DISTINCT FROM id);
    ALTER TABLE pack_decision_requests DROP CONSTRAINT uq_pack_decision_per_order_line;
    CREATE UNIQUE INDEX uq_pack_decision_legacy_line ON pack_decision_requests
      (shop_id,pick_batch_id,lasyncro_order_id,lasyncro_line_item_id) WHERE exception_cycle_id IS NULL;
    CREATE UNIQUE INDEX uq_pack_decision_cycle_root ON pack_decision_requests
      (shop_id,exception_cycle_id,lasyncro_order_id,lasyncro_line_item_id)
      WHERE exception_cycle_id IS NOT NULL AND supersedes_request_id IS NULL;
    CREATE UNIQUE INDEX uq_pack_decision_successor ON pack_decision_requests(shop_id,supersedes_request_id)
      WHERE supersedes_request_id IS NOT NULL;
    CREATE UNIQUE INDEX uq_pack_decision_request_event ON pack_decision_requests(shop_id,request_event_id)
      WHERE exception_cycle_id IS NOT NULL;
    CREATE UNIQUE INDEX uq_pack_decision_resolution_event ON pack_decision_requests
      (shop_id,(resolution_evidence->>'device_event_id')) WHERE exception_cycle_id IS NOT NULL AND resolution_evidence IS NOT NULL;
    CREATE INDEX pack_scan_log_epoch_progress_idx ON pack_scan_log
      (shop_id,pick_batch_id,lasyncro_order_id,verification_epoch,lasyncro_line_item_id);
    CREATE UNIQUE INDEX uq_pack_scan_current_epoch_unit ON pack_scan_log
      (shop_id,pick_batch_id,lasyncro_unit_id,verification_epoch)
      WHERE verification_epoch IS NOT NULL AND lasyncro_unit_id IS NOT NULL AND status = 'confirmed';
    CREATE UNIQUE INDEX uq_pack_exception_creation_event ON operator_audit_log(shop_id,(metadata->>'device_event_id'))
      WHERE action_type = 'pack_exception_creation';
    ALTER TABLE pack_decision_requests ENABLE ROW LEVEL SECURITY;
    ALTER TABLE pack_decision_requests FORCE ROW LEVEL SECURITY;
    REVOKE ALL ON pack_decision_requests FROM sf_app;
    GRANT SELECT, INSERT, UPDATE ON pack_decision_requests TO sf_app;

    CREATE FUNCTION guard_pack_exception_creation_event() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP <> 'INSERT' THEN
        IF OLD.action_type = 'pack_exception_creation' OR (TG_OP = 'UPDATE' AND NEW.action_type = 'pack_exception_creation') THEN
          RAISE EXCEPTION 'PACK_EXCEPTION_CREATION_EVENT_IMMUTABLE';
        END IF;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END IF;
      IF NEW.action_type = 'pack_exception_creation' AND (
        NEW.entity_type IS DISTINCT FROM 'order' OR NEW.operator_id IS NULL
        OR COALESCE(NEW.metadata->>'version','') <> '1'
        OR COALESCE(NEW.metadata->>'device_event_id','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        OR COALESCE(NEW.metadata->>'payload_fingerprint','') !~ '^[0-9a-f]{64}$'
        OR jsonb_typeof(NEW.metadata->'request') IS DISTINCT FROM 'object'
        OR jsonb_typeof(NEW.metadata->'result') IS DISTINCT FROM 'object') THEN
        RAISE EXCEPTION 'PACK_EXCEPTION_CREATION_EVENT_INVALID';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER operator_audit_pack_exception_event_guard BEFORE INSERT OR UPDATE OR DELETE ON operator_audit_log
      FOR EACH ROW EXECUTE FUNCTION guard_pack_exception_creation_event();

    CREATE FUNCTION guard_pack_exception_cycle_request() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE current_epoch uuid; predecessor pack_decision_requests;
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF OLD.exception_cycle_id IS NOT NULL THEN RAISE EXCEPTION 'PACK_EXCEPTION_HISTORY_IMMUTABLE'; END IF;
        RETURN OLD;
      END IF;
      IF TG_OP = 'UPDATE' AND OLD.exception_cycle_id IS NOT NULL THEN
        IF (to_jsonb(NEW) - 'source_exception_ids' - 'updated_at') IS DISTINCT FROM
           (to_jsonb(OLD) - 'source_exception_ids' - 'updated_at')
           OR OLD.status <> 'pending' OR NOT (NEW.source_exception_ids @> OLD.source_exception_ids) THEN
          RAISE EXCEPTION 'PACK_EXCEPTION_HISTORY_IMMUTABLE';
        END IF;
      ELSIF TG_OP = 'UPDATE' AND NEW.exception_cycle_id IS NOT NULL THEN
        RAISE EXCEPTION 'PACK_EXCEPTION_LEGACY_REWRITE_FORBIDDEN';
      END IF;
      IF NEW.exception_cycle_id IS NULL THEN RETURN NEW; END IF;
      -- This temporary refusal is intentional. Neither legacy booleans nor a
      -- direct request UPDATE may bypass the missing atomic order resolver.
      IF NEW.status <> 'pending' OR NEW.resolution_evidence IS NOT NULL THEN
        RAISE EXCEPTION 'PACK_EXCEPTION_RESOLUTION_DEPENDENCIES_REQUIRED';
      END IF;
      IF array_position(NEW.source_exception_ids,NULL) IS NOT NULL OR
         cardinality(NEW.source_exception_ids) <> (SELECT count(DISTINCT x) FROM unnest(NEW.source_exception_ids) x) THEN
        RAISE EXCEPTION 'PACK_EXCEPTION_SOURCE_SCOPE_INVALID';
      END IF;
      IF EXISTS (SELECT 1 FROM unnest(NEW.source_exception_ids) x WHERE NOT EXISTS (
        SELECT 1 FROM pick_exceptions pe JOIN order_line_items oli ON oli.lasyncro_line_item_id = pe.lasyncro_line_item_id
          JOIN orders o ON o.lasyncro_order_id = oli.lasyncro_order_id
          JOIN pick_batch_orders pbo ON pbo.shop_id = pe.shop_id AND pbo.pick_batch_id = pe.pick_batch_id
            AND pbo.lasyncro_order_id = oli.lasyncro_order_id
        WHERE pe.pick_exception_id = x AND pe.shop_id = NEW.shop_id AND o.shop_id = NEW.shop_id
          AND pe.pick_batch_id = NEW.pick_batch_id AND oli.lasyncro_order_id = NEW.lasyncro_order_id
          AND pe.lasyncro_line_item_id = NEW.lasyncro_line_item_id AND pe.lasyncro_variant_id = oli.lasyncro_variant_id)) THEN
        RAISE EXCEPTION 'PACK_EXCEPTION_SOURCE_SCOPE_INVALID';
      END IF;
      IF NEW.supersedes_request_id IS NOT NULL THEN
        SELECT * INTO predecessor FROM pack_decision_requests WHERE shop_id = NEW.shop_id AND id = NEW.supersedes_request_id;
        IF NOT FOUND OR predecessor.status = 'pending' OR predecessor.exception_cycle_id IS DISTINCT FROM NEW.exception_cycle_id
          OR predecessor.pick_batch_id <> NEW.pick_batch_id OR predecessor.lasyncro_order_id <> NEW.lasyncro_order_id
          OR predecessor.lasyncro_line_item_id <> NEW.lasyncro_line_item_id THEN
          RAISE EXCEPTION 'PACK_EXCEPTION_SUCCESSOR_INVALID';
        END IF;
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER pack_decision_cycle_guard BEFORE INSERT OR UPDATE OR DELETE ON pack_decision_requests
      FOR EACH ROW EXECUTE FUNCTION guard_pack_exception_cycle_request();

    -- Deferred: source extension and its immutable event must commit together.
    CREATE FUNCTION require_pack_exception_creation_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.exception_cycle_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM order_warehouse_status ows JOIN orders o ON o.lasyncro_order_id = ows.lasyncro_order_id
          WHERE o.shop_id = NEW.shop_id AND ows.lasyncro_order_id = NEW.lasyncro_order_id
            AND ows.pack_verification_epoch = NEW.exception_cycle_id AND ows.status::text IN ('picked','packing')) THEN
        RAISE EXCEPTION 'PACK_EXCEPTION_CYCLE_SCOPE_INVALID';
      END IF;
      IF NEW.exception_cycle_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM operator_audit_log a WHERE a.shop_id = NEW.shop_id AND a.action_type = 'pack_exception_creation'
          AND a.entity_id = NEW.lasyncro_order_id::text
          AND a.metadata->'result'->>'request_id' = NEW.id::text
          AND a.metadata->'result'->>'exception_cycle_id' = NEW.exception_cycle_id::text
          AND a.metadata->'result'->'source_exception_ids' = to_jsonb(NEW.source_exception_ids)) THEN
        RAISE EXCEPTION 'PACK_EXCEPTION_CREATION_EVIDENCE_REQUIRED';
      END IF;
      RETURN NEW;
    END $$;
    CREATE CONSTRAINT TRIGGER pack_decision_cycle_creation_evidence AFTER INSERT OR UPDATE ON pack_decision_requests
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_pack_exception_creation_evidence();

    CREATE FUNCTION guard_pack_verification_epoch() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.pack_verification_epoch IS NOT NULL AND NEW.status::text IN ('packed','shipped','partially_shipped') THEN
        RAISE EXCEPTION 'PACK_EXCEPTION_RESOLUTION_DEPENDENCIES_REQUIRED';
      END IF;
      IF OLD.pack_verification_epoch IS NOT NULL AND NEW.pack_verification_epoch IS NULL THEN
        RAISE EXCEPTION 'PACK_EXCEPTION_EPOCH_CANNOT_CLEAR';
      END IF;
      IF NEW.pack_verification_epoch IS DISTINCT FROM OLD.pack_verification_epoch AND
        (OLD.status::text NOT IN ('picked','packing') OR NEW.status::text NOT IN ('picked','packing')) THEN
        RAISE EXCEPTION 'PACK_EXCEPTION_ORDER_NOT_ACTIVE';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER order_warehouse_status_pack_epoch_guard BEFORE UPDATE ON order_warehouse_status
      FOR EACH ROW EXECUTE FUNCTION guard_pack_verification_epoch();
    CREATE FUNCTION guard_pack_scan_epoch() RETURNS trigger LANGUAGE plpgsql AS $$
    DECLARE current_epoch uuid;
    BEGIN
      SELECT ows.pack_verification_epoch INTO current_epoch FROM order_warehouse_status ows
        JOIN orders o ON o.lasyncro_order_id = ows.lasyncro_order_id
        WHERE ows.lasyncro_order_id = NEW.lasyncro_order_id AND o.shop_id = NEW.shop_id;
      IF NEW.verification_epoch IS DISTINCT FROM current_epoch THEN RAISE EXCEPTION 'PACK_EXCEPTION_STALE_SCAN'; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER pack_scan_epoch_guard BEFORE INSERT ON pack_scan_log FOR EACH ROW EXECUTE FUNCTION guard_pack_scan_epoch();
  `);
}

export async function down(knex: Knex): Promise<void> {
  // Application evidence is never deleted to make rollback possible.
  await knex.raw(`LOCK TABLE pack_decision_requests,pack_scan_log,order_warehouse_status,operator_audit_log IN ACCESS EXCLUSIVE MODE`);
  await knex.raw(`SET LOCAL row_security = off`);
  const used = await knex.raw(`SELECT EXISTS(SELECT 1 FROM pack_decision_requests WHERE exception_cycle_id IS NOT NULL)
    OR EXISTS(SELECT 1 FROM pack_scan_log WHERE verification_epoch IS NOT NULL)
    OR EXISTS(SELECT 1 FROM order_warehouse_status WHERE pack_verification_epoch IS NOT NULL)
    OR EXISTS(SELECT 1 FROM operator_audit_log WHERE action_type = 'pack_exception_creation') AS used`);
  if (used.rows[0].used) throw new Error('PACK_EXCEPTION_ROLLBACK_BLOCKED');
  await knex.raw(`
    DROP TRIGGER pack_scan_epoch_guard ON pack_scan_log;
    DROP FUNCTION guard_pack_scan_epoch();
    DROP TRIGGER order_warehouse_status_pack_epoch_guard ON order_warehouse_status;
    DROP FUNCTION guard_pack_verification_epoch();
    DROP TRIGGER pack_decision_cycle_creation_evidence ON pack_decision_requests;
    DROP FUNCTION require_pack_exception_creation_evidence();
    DROP TRIGGER pack_decision_cycle_guard ON pack_decision_requests;
    DROP FUNCTION guard_pack_exception_cycle_request();
    DROP TRIGGER operator_audit_pack_exception_event_guard ON operator_audit_log;
    DROP FUNCTION guard_pack_exception_creation_event();
    DROP INDEX uq_pack_exception_creation_event;
    DROP INDEX uq_pack_scan_current_epoch_unit;
    DROP INDEX pack_scan_log_epoch_progress_idx;
    DROP INDEX uq_pack_decision_resolution_event;
    DROP INDEX uq_pack_decision_request_event;
    DROP INDEX uq_pack_decision_successor;
    DROP INDEX uq_pack_decision_cycle_root;
    DROP INDEX uq_pack_decision_legacy_line;
    ALTER TABLE pack_decision_requests DROP CONSTRAINT pack_decision_successor_fk,
      DROP CONSTRAINT pack_decision_shop_id_uq, DROP CONSTRAINT pack_decision_cycle_shape_ck,
      DROP CONSTRAINT pack_decision_no_self_successor_ck,
      DROP COLUMN exception_cycle_id, DROP COLUMN request_event_id, DROP COLUMN request_fingerprint,
      DROP COLUMN source_exception_id, DROP COLUMN source_exception_ids, DROP COLUMN supersedes_request_id,
      DROP COLUMN resolution_evidence,
      ADD CONSTRAINT uq_pack_decision_per_order_line UNIQUE(shop_id,pick_batch_id,lasyncro_order_id,lasyncro_line_item_id);
    ALTER TABLE pack_scan_log DROP COLUMN verification_epoch;
    ALTER TABLE order_warehouse_status DROP COLUMN pack_verification_epoch;
  `);
}
