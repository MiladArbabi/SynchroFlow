import type { Knex } from 'knex';
/** I2A forward-only custody schema. Authoring is not migration execution. */
export async function up(knex: Knex): Promise<void> {
 await knex.raw(`
-- Preserve the I1 validator and exact-unit receipt semantics verbatim.
ALTER TABLE problem_bin_registration_operations ALTER COLUMN lasyncro_unit_id DROP NOT NULL;
DO $$ DECLARE c record; BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='problem_bin_registration_operations'::regclass
  AND contype='c' AND (pg_get_constraintdef(oid) LIKE '%mode%' OR pg_get_constraintdef(oid) LIKE '%quantity%') LOOP
  EXECUTE format('ALTER TABLE problem_bin_registration_operations DROP CONSTRAINT %I',c.conname);
 END LOOP;
END $$;
ALTER TABLE problem_bin_registration_operations ADD CONSTRAINT problem_bin_registration_representation_v2 CHECK (
 (request->>'mode'='exact' AND lasyncro_unit_id IS NOT NULL AND result->>'quantity'='1') OR
 (request->>'mode'='quantity' AND request->>'representation'='aggregate_counted' AND lasyncro_unit_id IS NULL
  AND jsonb_typeof(request->'quantity')='number' AND (request->>'quantity')::numeric BETWEEN 1 AND 2147483647
  AND (request->>'quantity')::numeric=trunc((request->>'quantity')::numeric)
  AND result->'quantity'=request->'quantity' AND result->>'representation'='aggregate_counted'));
DROP TRIGGER problem_bin_registration_operations_validate ON problem_bin_registration_operations;
CREATE TRIGGER problem_bin_registration_operations_validate BEFORE INSERT ON problem_bin_registration_operations
 FOR EACH ROW WHEN (NEW.lasyncro_unit_id IS NOT NULL) EXECUTE FUNCTION validate_problem_bin_registration();
CREATE TABLE problem_bin_registration_balances (
 shop_id integer NOT NULL, registration_id uuid NOT NULL,
 original_quantity integer NOT NULL CHECK(original_quantity>0), remaining_quantity integer NOT NULL CHECK(remaining_quantity>=0),
 released_quantity integer NOT NULL DEFAULT 0 CHECK(released_quantity>=0), written_off_quantity integer NOT NULL DEFAULT 0 CHECK(written_off_quantity>=0),
 version integer NOT NULL DEFAULT 0 CHECK(version>=0), PRIMARY KEY(shop_id,registration_id),
 FOREIGN KEY(shop_id,registration_id) REFERENCES problem_bin_registration_operations(shop_id,operation_id),
 CHECK(original_quantity::bigint=remaining_quantity::bigint+released_quantity::bigint+written_off_quantity::bigint)
);
ALTER TABLE problem_bin_registration_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE problem_bin_registration_balances FORCE ROW LEVEL SECURITY;
CREATE POLICY problem_bin_registration_balances_tenant ON problem_bin_registration_balances
 USING(shop_id=current_setting('app.current_tenant')::int) WITH CHECK(shop_id=current_setting('app.current_tenant')::int);
REVOKE ALL ON problem_bin_registration_balances FROM sf_app;
GRANT SELECT,INSERT ON problem_bin_registration_balances TO sf_app;
-- I2A creates balances atomically. No application UPDATE/DELETE or settlement
-- permission is introduced before the separate settlement implementation.
CREATE FUNCTION guard_problem_bin_registration_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r problem_bin_registration_operations%ROWTYPE;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_RECEIPT_REQUIRED'; END IF;
 SELECT * INTO r FROM problem_bin_registration_operations WHERE shop_id=NEW.shop_id AND operation_id=NEW.registration_id AND xmin::text=(txid_current()%4294967296)::text;
 IF NOT FOUND OR r.request->>'representation' IS DISTINCT FROM 'aggregate_counted'
  OR NEW.original_quantity IS DISTINCT FROM (r.request->>'quantity')::integer
  OR NEW.remaining_quantity<>NEW.original_quantity OR NEW.released_quantity<>0 OR NEW.written_off_quantity<>0 OR NEW.version<>0
 THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_INVALID'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER problem_bin_registration_balance_guard BEFORE INSERT OR UPDATE OR DELETE ON problem_bin_registration_balances
 FOR EACH ROW EXECUTE FUNCTION guard_problem_bin_registration_balance();
-- Recognize only exact immutable receipt-bound registration legs. A reference
-- type alone is never count authority; this is also consumed by Free Stow proof.
CREATE VIEW problem_bin_aggregate_registration_legs WITH (security_invoker=true,security_barrier=true) AS
 SELECT m.shop_id,m.lasyncro_inventory_movement_id AS movement_id,m.lasyncro_variant_id,m.location_code,m.quantity_delta,
  r.result->>'count_anchor' AS count_anchor
 FROM inventory_movements m JOIN problem_bin_registration_operations r ON r.shop_id=m.shop_id AND r.operation_id=m.reference_id
 WHERE r.shop_id=current_setting('app.current_tenant')::integer AND r.lasyncro_unit_id IS NULL
  AND r.request->>'mode'='quantity' AND r.request->>'representation'='aggregate_counted'
  AND r.result->>'context'='problem_bin_registration' AND r.result->>'registration_id'=r.operation_id::text
  AND r.result->>'operation_id'=r.operation_id::text AND r.result->'quantity'=r.request->'quantity'
  AND r.result->>'variant_id'=r.request->>'variant_id' AND r.result->>'variant_id'=m.lasyncro_variant_id::text
  AND m.reference_type='problem_bin_registration' AND m.movement_type='location_transfer' AND m.operator_id=r.operator_id
  AND m.platform='wms' AND m.triggered_by='problem_bin'
  AND jsonb_array_length(r.result->'movement_ids')=2
  AND ((r.result->'movement_ids'->>0=m.lasyncro_inventory_movement_id::text AND m.location_code=r.request->>'source_location' AND m.quantity_delta=-(r.request->>'quantity')::integer)
   OR (r.result->'movement_ids'->>1=m.lasyncro_inventory_movement_id::text AND m.location_code=r.request->>'problem_bin_location' AND m.quantity_delta=(r.request->>'quantity')::integer));
GRANT SELECT ON problem_bin_aggregate_registration_legs TO sf_app;
CREATE FUNCTION problem_bin_physical_movement(t text,ref text,actor text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT t IN ('inbound_purchase','refund_return','manual_adjustment','opening_balance','opening_inventory_reconcile','location_transfer','pick_removal','fulfillment_removal','damage','shrinkage')
  OR (t='sale' AND actor='pick_scan') OR (t='reconciliation_correction' AND COALESCE(ref,'')<>'canonical_repair' AND NOT(COALESCE(actor,'')='inv_sale_backfill_01' AND ref='inventory_movement'))
$$;
CREATE FUNCTION assert_problem_bin_aggregate_backing(s integer,v uuid,b text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE q bigint; lots bigint; physical bigint;
BEGIN
 IF s IS DISTINCT FROM current_setting('app.current_tenant')::integer THEN RAISE EXCEPTION 'PROBLEM_BIN_TENANT_INVALID'; END IF;
 SELECT on_hand_quantity INTO q FROM inventory_truth WHERE shop_id=s AND lasyncro_variant_id=v AND location_code=b FOR UPDATE;
 q:=COALESCE(q,0);
 IF EXISTS(SELECT 1 FROM inventory_truth WHERE shop_id=s AND lasyncro_variant_id=v AND location_code=b AND (on_hand_quantity<0 OR available_quantity<>on_hand_quantity OR reserved_quantity<>0 OR committed_quantity<>0))
  OR EXISTS(SELECT 1 FROM inventory_units WHERE shop_id=s AND lasyncro_variant_id=v) THEN RAISE EXCEPTION 'PROBLEM_BIN_AGGREGATE_BACKING_INVALID'; END IF;
 SELECT COALESCE(sum(x.remaining_quantity),0) INTO lots FROM problem_bin_registration_balances x JOIN problem_bin_registration_operations r ON r.shop_id=x.shop_id AND r.operation_id=x.registration_id
  WHERE x.shop_id=s AND r.result->>'variant_id'=v::text AND r.result->>'problem_bin_location'=b;
 SELECT COALESCE(sum(quantity_delta),0) INTO physical FROM inventory_movements WHERE shop_id=s AND lasyncro_variant_id=v AND location_code=b
  AND problem_bin_physical_movement(movement_type::text,reference_type,triggered_by);
 IF lots<>q OR physical<>q OR EXISTS(SELECT 1 FROM inventory_movements m WHERE m.shop_id=s AND m.lasyncro_variant_id=v AND m.location_code=b
  AND problem_bin_physical_movement(m.movement_type::text,m.reference_type,m.triggered_by)
  AND NOT EXISTS(SELECT 1 FROM problem_bin_aggregate_registration_legs x WHERE x.shop_id=m.shop_id AND x.movement_id=m.lasyncro_inventory_movement_id))
 THEN RAISE EXCEPTION 'PROBLEM_BIN_BACKING_UNEXPLAINED'; END IF;
END $$;
CREATE FUNCTION validate_problem_bin_aggregate_registration() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q integer; v uuid; src text; bin text; a record; origin uuid; n bigint; delta bigint; src_q bigint; bin_q bigint; w uuid; node record;
BEGIN
 IF NEW.shop_id IS DISTINCT FROM current_setting('app.current_tenant')::integer OR current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'PROBLEM_BIN_CONTEXT_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(1305,NEW.shop_id);
 IF NEW.request->>'mode' IS DISTINCT FROM 'quantity' OR NEW.request->>'representation' IS DISTINCT FROM 'aggregate_counted'
  OR NOT(jsonb_exists_all(NEW.request, ARRAY['operation_id','mode','representation','product_scan','variant_id','source_location','problem_bin_location','quantity','custody_version']))
  OR (NEW.request-ARRAY['operation_id','mode','representation','product_scan','variant_id','source_location','problem_bin_location','quantity','custody_version'])<>'{}'::jsonb
  OR NEW.request->>'operation_id' IS DISTINCT FROM NEW.operation_id::text OR NEW.result->>'operation_id' IS DISTINCT FROM NEW.operation_id::text
  OR NEW.result->>'registration_id' IS DISTINCT FROM NEW.operation_id::text OR NEW.result->>'context' IS DISTINCT FROM 'problem_bin_registration'
  OR NEW.result->>'mode' IS DISTINCT FROM 'quantity' OR NEW.result->>'representation' IS DISTINCT FROM 'aggregate_counted'
  OR jsonb_exists(NEW.result, 'lasyncro_unit_id') OR jsonb_exists(NEW.result, 'member_ids') OR NEW.result->'quantity' IS DISTINCT FROM NEW.request->'quantity'
  OR NEW.result->>'custody_version' IS DISTINCT FROM NEW.request->>'custody_version' OR COALESCE(NEW.request->>'custody_version','')!~'^[0-9a-f]{64}$'
  OR NEW.result->>'variant_id' IS DISTINCT FROM NEW.request->>'variant_id'
  OR NEW.result->>'source_location' IS DISTINCT FROM NEW.request->>'source_location'
  OR NEW.result->>'problem_bin_location' IS DISTINCT FROM NEW.request->>'problem_bin_location'
 THEN RAISE EXCEPTION 'PROBLEM_BIN_AGGREGATE_RECEIPT_INVALID'; END IF;
 IF jsonb_typeof(NEW.request->'product_scan') IS DISTINCT FROM 'string' OR length(NEW.request->>'product_scan') NOT BETWEEN 1 AND 255
  OR NEW.request->>'product_scan'<>trim(NEW.request->>'product_scan') OR NEW.request->>'product_scan' ~ '^(LSU|LSO)-'
  OR EXISTS(SELECT 1 FROM warehouse_locations WHERE shop_id=NEW.shop_id AND (location_code=NEW.request->>'product_scan' OR barcode=NEW.request->>'product_scan'))
  OR EXISTS(SELECT 1 FROM barcode_print_jobs WHERE shop_id=NEW.shop_id AND barcode_value=NEW.request->>'product_scan' AND (label_type='invoice' OR lasyncro_variant_id::text IS DISTINCT FROM NEW.request->>'variant_id'))
  OR (COALESCE(NEW.request->>'product_scan','') NOT LIKE 'LSP-%' AND EXISTS(SELECT 1 FROM shop_wms_settings WHERE shop_id=NEW.shop_id AND legacy_barcode_fallback_enabled=false))
  OR (COALESCE(NEW.request->>'product_scan','') LIKE 'LSP-%' AND NOT EXISTS(SELECT 1 FROM variants WHERE shop_id=NEW.shop_id AND lasyncro_variant_id::text=NEW.request->>'variant_id' AND lasyncro_barcode=NEW.request->>'product_scan'))
 THEN RAISE EXCEPTION 'PROBLEM_BIN_PRODUCT_UNPROVEN'; END IF;
 SELECT count(DISTINCT x.lasyncro_variant_id) INTO n FROM variants x WHERE x.shop_id=NEW.shop_id AND (x.lasyncro_barcode=NEW.request->>'product_scan' OR x.barcode=NEW.request->>'product_scan' OR x.sku=NEW.request->>'product_scan'
  OR EXISTS(SELECT 1 FROM external_product_identity_map i WHERE i.shop_id=x.shop_id AND i.lasyncro_variant_id=x.lasyncro_variant_id AND (i.barcode=NEW.request->>'product_scan' OR i.external_sku=NEW.request->>'product_scan')));
 IF n<>1 OR NOT EXISTS(SELECT 1 FROM variants x WHERE x.shop_id=NEW.shop_id AND x.lasyncro_variant_id::text=NEW.request->>'variant_id' AND (x.lasyncro_barcode=NEW.request->>'product_scan' OR x.barcode=NEW.request->>'product_scan' OR x.sku=NEW.request->>'product_scan'
  OR EXISTS(SELECT 1 FROM external_product_identity_map i WHERE i.shop_id=x.shop_id AND i.lasyncro_variant_id=x.lasyncro_variant_id AND (i.barcode=NEW.request->>'product_scan' OR i.external_sku=NEW.request->>'product_scan')))) THEN RAISE EXCEPTION 'PROBLEM_BIN_PRODUCT_UNPROVEN'; END IF;
 q:=(NEW.request->>'quantity')::integer; v:=(NEW.request->>'variant_id')::uuid; src:=NEW.request->>'source_location'; bin:=NEW.request->>'problem_bin_location'; origin:=(NEW.result->>'count_anchor')::uuid;
 IF q<=0 OR origin IS NULL OR src IS NULL OR bin IS NULL OR src=bin OR src<>trim(src) OR bin<>trim(bin) THEN RAISE EXCEPTION 'PROBLEM_BIN_AGGREGATE_REQUEST_INVALID'; END IF;
 PERFORM 1 FROM shop_memberships WHERE shop_id=NEW.shop_id AND user_id=NEW.operator_id AND revoked_at IS NULL AND role::text IN ('owner','admin','operator') FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PROBLEM_BIN_REGISTRATION_FORBIDDEN'; END IF;
 SELECT warehouse_id INTO w FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code=src AND active AND type::text='bin' AND zone_type::text IN ('pick','storage');
 IF w IS NULL OR NOT EXISTS(SELECT 1 FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code=bin AND warehouse_id=w AND active AND type::text='bin' AND zone_type::text='problem')
  OR EXISTS(SELECT 1 FROM warehouse_locations WHERE shop_id=NEW.shop_id AND parent_location_code IN(src,bin)) THEN RAISE EXCEPTION 'PROBLEM_BIN_LOCATION_INELIGIBLE'; END IF;
 FOR node IN WITH RECURSIVE ancestors AS (
  SELECT location_code,parent_location_code,active,warehouse_id,type,ARRAY[location_code] AS seen,false AS cycle FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code IN(src,bin)
  UNION ALL SELECT p.location_code,p.parent_location_code,p.active,p.warehouse_id,p.type,c.seen||p.location_code,p.location_code=ANY(c.seen)
   FROM ancestors c JOIN warehouse_locations p ON p.shop_id=NEW.shop_id AND p.location_code=c.parent_location_code WHERE NOT c.cycle
 ) SELECT * FROM ancestors LOOP
  IF node.cycle OR NOT node.active OR node.warehouse_id IS DISTINCT FROM w
   OR (node.parent_location_code IS NULL AND NOT EXISTS(SELECT 1 FROM warehouses WHERE shop_id=NEW.shop_id AND warehouse_id=w AND active AND root_location_code=node.location_code AND node.type::text='warehouse'))
   OR (node.parent_location_code IS NOT NULL AND NOT EXISTS(SELECT 1 FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code=node.parent_location_code)) THEN RAISE EXCEPTION 'PROBLEM_BIN_HIERARCHY_UNPROVEN'; END IF;
 END LOOP;
 -- Same FK-parent NOWAIT fence as the counted source inspector; no waiting
 -- inversion with legacy truth -> movement writers.
 PERFORM 1 FROM variants WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v FOR UPDATE NOWAIT;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM inventory_units WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v)
  OR EXISTS(SELECT 1 FROM receive_job_lines WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND quantity_accepted>0)
  OR EXISTS(SELECT 1 FROM inventory_movements WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND reference_type='inventory_unit')
  OR EXISTS(SELECT 1 FROM inventory_recount_lines l JOIN inventory_recount_tasks t ON t.shop_id=l.shop_id AND t.recount_task_id=l.recount_task_id WHERE l.shop_id=NEW.shop_id AND l.lasyncro_variant_id=v AND t.purpose='opening_inventory' AND l.counted_quantity>0)
  OR EXISTS(SELECT 1 FROM stow_tasks WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND status IN ('pending','in_progress'))
  OR EXISTS(SELECT 1 FROM problem_center_tasks WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND status IN ('open','investigating'))
  OR EXISTS(SELECT 1 FROM inventory_recount_lines l JOIN inventory_recount_tasks t ON t.shop_id=l.shop_id AND t.recount_task_id=l.recount_task_id WHERE l.shop_id=NEW.shop_id AND l.lasyncro_variant_id=v AND l.location_code IN(src,bin) AND t.status IN ('draft','dispatched','claimed','counting','manual_review'))
 THEN RAISE EXCEPTION 'PROBLEM_BIN_AGGREGATE_OWNER_UNPROVEN'; END IF;
 SELECT l.*,t.committed_at,t.reviewed_by,GREATEST(t.committed_at,l.counted_at,(SELECT GREATEST(m.created_at,m.occurred_at) FROM inventory_movements m WHERE m.shop_id=l.shop_id AND m.lasyncro_inventory_movement_id=l.inventory_movement_id)) AS committed_version INTO a
  FROM inventory_recount_lines l JOIN inventory_recount_tasks t ON t.shop_id=l.shop_id AND t.recount_task_id=l.recount_task_id
  WHERE l.shop_id=NEW.shop_id AND l.lasyncro_variant_id=v AND l.location_code=src AND t.purpose='cycle_count' AND t.status='committed' AND l.counted_at IS NOT NULL
  ORDER BY t.committed_at DESC,l.counted_at DESC LIMIT 1;
 IF NOT FOUND OR a.count_method IS DISTINCT FROM 'bin_quantity' OR a.skip_reason IS NOT NULL OR a.window_delta IS DISTINCT FROM 0
  OR a.window_from IS NULL OR a.committed_at IS NULL OR a.variance IS NULL OR a.counted_quantity<0 OR COALESCE(a.scan_count,0)<>0
  OR a.counted_quantity IS DISTINCT FROM a.expected_quantity+a.variance
  OR EXISTS(SELECT 1 FROM inventory_recount_lines WHERE shop_id=NEW.shop_id AND recount_of_line_id=a.recount_line_id)
  OR EXISTS(SELECT 1 FROM problem_center_tasks WHERE shop_id=NEW.shop_id AND source_exception_id=a.recount_line_id)
 THEN RAISE EXCEPTION 'PROBLEM_BIN_AGGREGATE_COUNT_UNPROVEN'; END IF;
 IF a.variance<>0 AND (a.variance_reason IS NULL OR a.reviewed_by IS NULL OR NOT EXISTS(SELECT 1 FROM inventory_movements WHERE shop_id=NEW.shop_id AND lasyncro_inventory_movement_id=a.inventory_movement_id AND lasyncro_variant_id=v AND location_code=src AND movement_type='reconciliation_correction' AND reference_type='recount_line' AND reference_id=a.recount_line_id AND triggered_by='inventory_recount' AND quantity_delta=a.variance)) THEN RAISE EXCEPTION 'PROBLEM_BIN_COUNT_REVIEW_UNPROVEN'; END IF;
 IF EXISTS(SELECT 1 FROM inventory_movements m WHERE m.shop_id=NEW.shop_id AND m.lasyncro_variant_id=v AND m.location_code=src AND problem_bin_physical_movement(m.movement_type::text,m.reference_type,m.triggered_by)
  AND GREATEST(m.created_at,m.occurred_at) BETWEEN a.window_from AND a.committed_version AND m.lasyncro_inventory_movement_id IS DISTINCT FROM a.inventory_movement_id) THEN RAISE EXCEPTION 'PROBLEM_BIN_COUNT_WINDOW_CONFLICT'; END IF;
 -- Every post-count movement must match its own receipt, sign, product,
 -- quantity, location and compatible origin. Exclude only this new pair.
 IF EXISTS(SELECT 1 FROM inventory_movements m WHERE m.shop_id=NEW.shop_id AND m.lasyncro_variant_id=v AND m.location_code=src
  AND problem_bin_physical_movement(m.movement_type::text,m.reference_type,m.triggered_by) AND GREATEST(m.created_at,m.occurred_at)>a.committed_version
  AND NOT(m.reference_type='problem_bin_registration' AND m.reference_id=NEW.operation_id)
  AND NOT EXISTS(SELECT 1 FROM problem_bin_aggregate_registration_legs x WHERE x.shop_id=m.shop_id AND x.movement_id=m.lasyncro_inventory_movement_id AND x.count_anchor=origin::text)
  AND NOT EXISTS(SELECT 1 FROM free_stow_operations r WHERE r.shop_id=m.shop_id AND r.operation_id=m.reference_id AND r.request->>'mode'='quantity' AND r.request->>'representation'='aggregate_counted'
   AND r.result->>'count_anchor'=origin::text AND r.result->>'variant_id'=v::text AND m.reference_type='free_stow' AND m.movement_type='location_transfer'
   AND ((r.result->>'debit_movement_id'=m.lasyncro_inventory_movement_id::text AND r.result->>'source_location'=m.location_code AND m.quantity_delta=-(r.request->>'quantity')::integer)
    OR (r.result->>'credit_movement_id'=m.lasyncro_inventory_movement_id::text AND r.result->>'destination_location'=m.location_code AND m.quantity_delta=(r.request->>'quantity')::integer))))
 THEN RAISE EXCEPTION 'PROBLEM_BIN_AGGREGATE_HISTORY_UNPROVEN'; END IF;
 IF (a.counted_quantity>0 AND origin<>a.recount_line_id) OR NOT EXISTS(SELECT 1 FROM inventory_recount_lines l JOIN inventory_recount_tasks t ON t.shop_id=l.shop_id AND t.recount_task_id=l.recount_task_id WHERE l.shop_id=NEW.shop_id AND l.recount_line_id=origin AND l.lasyncro_variant_id=v AND l.count_method='bin_quantity' AND l.counted_quantity>0 AND t.purpose='cycle_count' AND t.status='committed') THEN RAISE EXCEPTION 'PROBLEM_BIN_AGGREGATE_ORIGIN_INVALID'; END IF;
 SELECT COALESCE(sum(m.quantity_delta),0) INTO delta FROM inventory_movements m WHERE m.shop_id=NEW.shop_id AND m.lasyncro_variant_id=v AND m.location_code=src AND problem_bin_physical_movement(m.movement_type::text,m.reference_type,m.triggered_by) AND GREATEST(m.created_at,m.occurred_at)>a.committed_version;
 SELECT on_hand_quantity INTO src_q FROM inventory_truth WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code=src AND available_quantity=on_hand_quantity AND reserved_quantity=0 AND committed_quantity=0 FOR UPDATE;
 SELECT on_hand_quantity INTO bin_q FROM inventory_truth WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code=bin AND available_quantity=on_hand_quantity AND reserved_quantity=0 AND committed_quantity=0 FOR UPDATE;
 IF src_q IS NULL OR src_q<0 OR bin_q IS NULL OR bin_q<q OR a.counted_quantity+delta<>src_q
  OR (NEW.result->>'source_quantity_before')::bigint IS DISTINCT FROM src_q+q OR (NEW.result->>'problem_bin_quantity_before')::bigint IS DISTINCT FROM bin_q-q
  OR EXISTS(SELECT 1 FROM inventory_movements WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code IN(src,bin) AND movement_type IN('reservation_hold','reservation_release') GROUP BY location_code HAVING sum(quantity_delta)<>0)
 THEN RAISE EXCEPTION 'PROBLEM_BIN_STOCK_CHANGED'; END IF;
 FOR node IN SELECT location_code,on_hand_quantity FROM inventory_truth WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code IN(src,bin) LOOP
  SELECT COALESCE(sum(quantity_delta),0) INTO n FROM inventory_movements WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code=node.location_code AND problem_bin_physical_movement(movement_type::text,reference_type,triggered_by);
  IF n<>node.on_hand_quantity THEN RAISE EXCEPTION 'PROBLEM_BIN_LEDGER_MISMATCH'; END IF;
 END LOOP;
 IF jsonb_typeof(NEW.result->'movement_ids') IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.result->'movement_ids')<>2 OR NEW.result->'movement_ids'->>0=NEW.result->'movement_ids'->>1 THEN RAISE EXCEPTION 'PROBLEM_BIN_LEDGER_REQUIRED'; END IF;
 SELECT count(*) INTO n FROM inventory_movements m WHERE m.shop_id=NEW.shop_id AND m.reference_id=NEW.operation_id;
 IF n<>2 THEN RAISE EXCEPTION 'PROBLEM_BIN_LEDGER_REQUIRED'; END IF;
 SELECT count(*) INTO n FROM inventory_movements m WHERE m.shop_id=NEW.shop_id AND m.reference_id=NEW.operation_id AND m.reference_type='problem_bin_registration' AND m.lasyncro_variant_id=v AND m.operator_id=NEW.operator_id AND m.movement_type='location_transfer' AND m.platform='wms' AND m.triggered_by='problem_bin'
  AND m.xmin::text=(txid_current()%4294967296)::text
  AND ((m.lasyncro_inventory_movement_id::text=NEW.result->'movement_ids'->>0 AND m.location_code=src AND m.quantity_delta=-q)
   OR (m.lasyncro_inventory_movement_id::text=NEW.result->'movement_ids'->>1 AND m.location_code=bin AND m.quantity_delta=q));
 IF n<>2 THEN RAISE EXCEPTION 'PROBLEM_BIN_LEDGER_REQUIRED'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER problem_bin_aggregate_registration_validate BEFORE INSERT ON problem_bin_registration_operations
 FOR EACH ROW WHEN (NEW.lasyncro_unit_id IS NULL) EXECUTE FUNCTION validate_problem_bin_aggregate_registration();
CREATE FUNCTION initialize_problem_bin_aggregate_balance() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 INSERT INTO problem_bin_registration_balances(shop_id,registration_id,original_quantity,remaining_quantity)
 VALUES(NEW.shop_id,NEW.operation_id,(NEW.request->>'quantity')::integer,(NEW.request->>'quantity')::integer);
 PERFORM assert_problem_bin_aggregate_backing(NEW.shop_id,(NEW.request->>'variant_id')::uuid,NEW.request->>'problem_bin_location');
 RETURN NEW;
END $$;
CREATE TRIGGER problem_bin_aggregate_balance_initialize AFTER INSERT ON problem_bin_registration_operations
 FOR EACH ROW WHEN (NEW.lasyncro_unit_id IS NULL) EXECUTE FUNCTION initialize_problem_bin_aggregate_balance();
-- I2B bounded amendment: existing I2A statements above remain unchanged.
DO $$ DECLARE c record; BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='problem_bin_registration_resolutions'::regclass AND (contype='u' OR (contype='c' AND pg_get_constraintdef(oid) LIKE '%quantity%')) LOOP
  EXECUTE format('ALTER TABLE problem_bin_registration_resolutions DROP CONSTRAINT %I',c.conname);
 END LOOP;
END $$;
ALTER TABLE problem_bin_registration_resolutions ADD CONSTRAINT problem_bin_settlement_quantity_v2 CHECK (
 (request->>'representation' IS DISTINCT FROM 'aggregate_counted' AND result->>'quantity'='1' AND result->>'remaining_quantity'='0') OR
 (request->>'representation'='aggregate_counted' AND jsonb_typeof(request->'quantity')='number'
  AND (request->>'quantity')::numeric BETWEEN 1 AND 2147483647 AND (request->>'quantity')::numeric=trunc((request->>'quantity')::numeric)
  AND result->'quantity'=request->'quantity'));
CREATE UNIQUE INDEX problem_bin_exact_registration_settlement ON problem_bin_registration_resolutions(shop_id,registration_id)
 WHERE request->>'representation' IS DISTINCT FROM 'aggregate_counted';
CREATE UNIQUE INDEX problem_bin_aggregate_settlement_version ON problem_bin_registration_resolutions(shop_id,registration_id,((request->>'expected_version')::integer))
 WHERE request->>'representation'='aggregate_counted';
DROP TRIGGER problem_bin_registration_resolutions_validate ON problem_bin_registration_resolutions;
CREATE TRIGGER problem_bin_registration_resolutions_validate BEFORE INSERT ON problem_bin_registration_resolutions
 FOR EACH ROW WHEN (NEW.request->>'representation' IS DISTINCT FROM 'aggregate_counted') EXECUTE FUNCTION validate_problem_bin_registration();
GRANT UPDATE ON problem_bin_registration_balances TO sf_app;
CREATE OR REPLACE FUNCTION guard_problem_bin_registration_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r problem_bin_registration_operations%ROWTYPE; z problem_bin_registration_resolutions%ROWTYPE; q integer;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_RECEIPT_REQUIRED'; END IF;
 IF TG_OP='INSERT' THEN
  SELECT * INTO r FROM problem_bin_registration_operations WHERE shop_id=NEW.shop_id AND operation_id=NEW.registration_id AND xmin::text=(txid_current()%4294967296)::text;
  IF NOT FOUND OR r.request->>'representation' IS DISTINCT FROM 'aggregate_counted' OR NEW.original_quantity IS DISTINCT FROM (r.request->>'quantity')::integer
   OR NEW.remaining_quantity<>NEW.original_quantity OR NEW.released_quantity<>0 OR NEW.written_off_quantity<>0 OR NEW.version<>0 THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_INVALID'; END IF;
 ELSE
  IF NEW.shop_id<>OLD.shop_id OR NEW.registration_id<>OLD.registration_id OR NEW.original_quantity<>OLD.original_quantity OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_INVALID'; END IF;
  SELECT * INTO z FROM problem_bin_registration_resolutions WHERE shop_id=OLD.shop_id AND registration_id=OLD.registration_id AND recorded_txid=txid_current()
   AND request->>'representation'='aggregate_counted' AND (request->>'expected_version')::integer=OLD.version;
  IF NOT FOUND THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_RECEIPT_REQUIRED'; END IF;
  q:=(z.request->>'quantity')::integer;
  IF q<=0 OR q>OLD.remaining_quantity OR NEW.remaining_quantity<>OLD.remaining_quantity-q
   OR NEW.released_quantity<>OLD.released_quantity+(CASE WHEN z.request->>'action'='release' THEN q ELSE 0 END)
   OR NEW.written_off_quantity<>OLD.written_off_quantity+(CASE WHEN z.request->>'action'='write_off' THEN q ELSE 0 END)
   OR NEW.remaining_quantity IS DISTINCT FROM (z.result->>'remaining_quantity')::integer
   OR NEW.released_quantity IS DISTINCT FROM (z.result->>'released_quantity')::integer
   OR NEW.written_off_quantity IS DISTINCT FROM (z.result->>'written_off_quantity')::integer
   OR NEW.version IS DISTINCT FROM (z.result->>'balance_version')::integer THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_INVALID'; END IF;
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE VIEW problem_bin_aggregate_registration_legs WITH (security_invoker=true,security_barrier=true) AS
 SELECT m.shop_id,m.lasyncro_inventory_movement_id AS movement_id,m.lasyncro_variant_id,m.location_code,m.quantity_delta,
  r.result->>'count_anchor' AS count_anchor
 FROM inventory_movements m JOIN problem_bin_registration_operations r ON r.shop_id=m.shop_id AND r.operation_id=m.reference_id
 WHERE r.shop_id=current_setting('app.current_tenant')::integer AND r.lasyncro_unit_id IS NULL
  AND r.request->>'mode'='quantity' AND r.request->>'representation'='aggregate_counted'
  AND r.result->>'context'='problem_bin_registration' AND r.result->>'registration_id'=r.operation_id::text
  AND r.result->>'operation_id'=r.operation_id::text AND r.result->'quantity'=r.request->'quantity'
  AND r.result->>'variant_id'=r.request->>'variant_id' AND r.result->>'variant_id'=m.lasyncro_variant_id::text
  AND m.reference_type='problem_bin_registration' AND m.movement_type='location_transfer' AND m.operator_id=r.operator_id
  AND m.platform='wms' AND m.triggered_by='problem_bin'
  AND jsonb_array_length(r.result->'movement_ids')=2
  AND ((r.result->'movement_ids'->>0=m.lasyncro_inventory_movement_id::text AND m.location_code=r.request->>'source_location' AND m.quantity_delta=-(r.request->>'quantity')::integer)
   OR (r.result->'movement_ids'->>1=m.lasyncro_inventory_movement_id::text AND m.location_code=r.request->>'problem_bin_location' AND m.quantity_delta=(r.request->>'quantity')::integer))
UNION ALL
 SELECT m.shop_id,m.lasyncro_inventory_movement_id AS movement_id,m.lasyncro_variant_id,m.location_code,m.quantity_delta,g.result->>'count_anchor' AS count_anchor
 FROM inventory_movements m JOIN problem_bin_registration_resolutions r ON r.shop_id=m.shop_id AND r.operation_id=m.reference_id
 JOIN problem_bin_registration_operations g ON g.shop_id=r.shop_id AND g.operation_id=r.registration_id
 WHERE r.shop_id=current_setting('app.current_tenant')::integer AND g.lasyncro_unit_id IS NULL AND g.request->>'representation'='aggregate_counted'
 AND r.request->>'mode'='quantity' AND r.request->>'representation'='aggregate_counted' AND r.result->>'representation'='aggregate_counted'
 AND r.result->>'context'='problem_bin_registration_resolution' AND r.result->>'operation_id'=r.operation_id::text AND r.result->>'registration_id'=r.registration_id::text
 AND r.result->>'variant_id'=g.result->>'variant_id' AND r.result->>'variant_id'=r.request->>'variant_id' AND r.result->>'variant_id'=m.lasyncro_variant_id::text
 AND r.result->>'count_anchor'=g.result->>'count_anchor' AND r.result->>'problem_bin_location'=g.result->>'problem_bin_location'
 AND r.result->'quantity'=r.request->'quantity' AND (r.result->>'balance_version')::integer=(r.request->>'expected_version')::integer+1
 AND m.operator_id=r.operator_id AND m.platform='wms' AND m.triggered_by='problem_bin'
 AND ((r.request->>'action'='release' AND r.result->>'outcome'='released' AND m.reference_type='problem_bin_registration_release' AND m.movement_type='location_transfer'
   AND jsonb_array_length(r.result->'movement_ids')=2 AND ((r.result->'movement_ids'->>0=m.lasyncro_inventory_movement_id::text AND m.location_code=g.result->>'problem_bin_location' AND m.quantity_delta=-(r.request->>'quantity')::integer)
    OR (r.result->'movement_ids'->>1=m.lasyncro_inventory_movement_id::text AND m.location_code=r.result->>'destination_location' AND m.quantity_delta=(r.request->>'quantity')::integer)))
  OR (r.request->>'action'='write_off' AND r.result->>'outcome'='written_off' AND m.reference_type='problem_bin_registration_write_off' AND m.movement_type='damage'
   AND jsonb_array_length(r.result->'movement_ids')=1 AND r.result->'movement_ids'->>0=m.lasyncro_inventory_movement_id::text AND m.location_code=g.result->>'problem_bin_location' AND m.quantity_delta=-(r.request->>'quantity')::integer));
-- before_q is proven against committed counts and all intervening receipts;
-- only the current settlement's positively checked leg may be excluded.
CREATE FUNCTION assert_problem_bin_aggregate_destination(s integer,v uuid,d text,origin uuid,before_q integer,excluded_operation uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE a record; delta bigint;
BEGIN
 IF s IS DISTINCT FROM current_setting('app.current_tenant')::integer OR before_q<0 OR origin IS NULL THEN RAISE EXCEPTION 'PROBLEM_BIN_DESTINATION_UNPROVEN'; END IF;
 SELECT l.*,t.committed_at,t.reviewed_by,GREATEST(t.committed_at,l.counted_at,(SELECT GREATEST(m.created_at,m.occurred_at) FROM inventory_movements m WHERE m.shop_id=l.shop_id AND m.lasyncro_inventory_movement_id=l.inventory_movement_id)) AS committed_version INTO a
 FROM inventory_recount_lines l JOIN inventory_recount_tasks t ON t.shop_id=l.shop_id AND t.recount_task_id=l.recount_task_id
 WHERE l.shop_id=s AND l.lasyncro_variant_id=v AND l.location_code=d AND t.purpose='cycle_count' AND t.status='committed' AND l.counted_at IS NOT NULL
 ORDER BY t.committed_at DESC,l.counted_at DESC LIMIT 1;
 IF NOT FOUND OR a.count_method IS DISTINCT FROM 'bin_quantity' OR a.skip_reason IS NOT NULL OR a.window_delta IS DISTINCT FROM 0 OR a.window_from IS NULL OR a.committed_at IS NULL
  OR a.variance IS NULL OR a.counted_quantity<0 OR COALESCE(a.scan_count,0)<>0 OR a.counted_quantity IS DISTINCT FROM a.expected_quantity+a.variance
  OR EXISTS(SELECT 1 FROM inventory_recount_lines WHERE shop_id=s AND recount_of_line_id=a.recount_line_id)
  OR EXISTS(SELECT 1 FROM problem_center_tasks WHERE shop_id=s AND source_exception_id=a.recount_line_id)
 THEN RAISE EXCEPTION 'PROBLEM_BIN_DESTINATION_COUNT_UNPROVEN'; END IF;
 IF a.variance<>0 AND (a.variance_reason IS NULL OR a.reviewed_by IS NULL OR NOT EXISTS(SELECT 1 FROM inventory_movements WHERE shop_id=s AND lasyncro_inventory_movement_id=a.inventory_movement_id AND lasyncro_variant_id=v AND location_code=d AND movement_type='reconciliation_correction' AND reference_type='recount_line' AND reference_id=a.recount_line_id AND triggered_by='inventory_recount' AND quantity_delta=a.variance)) THEN RAISE EXCEPTION 'PROBLEM_BIN_DESTINATION_COUNT_UNPROVEN'; END IF;
 IF EXISTS(SELECT 1 FROM inventory_movements m WHERE m.shop_id=s AND m.lasyncro_variant_id=v AND m.location_code=d AND problem_bin_physical_movement(m.movement_type::text,m.reference_type,m.triggered_by)
  AND GREATEST(m.created_at,m.occurred_at) BETWEEN a.window_from AND a.committed_version AND m.lasyncro_inventory_movement_id IS DISTINCT FROM a.inventory_movement_id) THEN RAISE EXCEPTION 'PROBLEM_BIN_COUNT_WINDOW_CONFLICT'; END IF;
 IF EXISTS(SELECT 1 FROM inventory_movements m WHERE m.shop_id=s AND m.lasyncro_variant_id=v AND m.location_code=d AND problem_bin_physical_movement(m.movement_type::text,m.reference_type,m.triggered_by)
  AND GREATEST(m.created_at,m.occurred_at)>a.committed_version AND NOT(COALESCE(m.reference_id=excluded_operation,false) AND m.reference_type='problem_bin_registration_release')
  AND NOT EXISTS(SELECT 1 FROM problem_bin_aggregate_registration_legs x WHERE x.shop_id=m.shop_id AND x.movement_id=m.lasyncro_inventory_movement_id AND x.count_anchor=origin::text)
  AND NOT EXISTS(SELECT 1 FROM free_stow_operations r WHERE r.shop_id=m.shop_id AND r.operation_id=m.reference_id AND r.request->>'mode'='quantity' AND r.request->>'representation'='aggregate_counted' AND r.result->>'count_anchor'=origin::text
   AND r.result->>'variant_id'=v::text AND m.reference_type='free_stow' AND m.movement_type='location_transfer'
   AND ((r.result->>'debit_movement_id'=m.lasyncro_inventory_movement_id::text AND r.result->>'source_location'=m.location_code AND m.quantity_delta=-(r.request->>'quantity')::integer)
    OR (r.result->>'credit_movement_id'=m.lasyncro_inventory_movement_id::text AND r.result->>'destination_location'=m.location_code AND m.quantity_delta=(r.request->>'quantity')::integer)))) THEN RAISE EXCEPTION 'PROBLEM_BIN_DESTINATION_HISTORY_UNPROVEN'; END IF;
 SELECT COALESCE(sum(quantity_delta),0) INTO delta FROM inventory_movements m WHERE m.shop_id=s AND m.lasyncro_variant_id=v AND m.location_code=d AND problem_bin_physical_movement(m.movement_type::text,m.reference_type,m.triggered_by)
  AND GREATEST(m.created_at,m.occurred_at)>a.committed_version AND NOT(COALESCE(m.reference_id=excluded_operation,false) AND m.reference_type='problem_bin_registration_release');
 IF a.counted_quantity+delta<>before_q OR (before_q>0 AND a.counted_quantity>0 AND origin<>a.recount_line_id)
  OR EXISTS(SELECT 1 FROM inventory_truth WHERE shop_id=s AND lasyncro_variant_id=v AND location_code=d AND (on_hand_quantity<0 OR available_quantity<>on_hand_quantity OR reserved_quantity<>0 OR committed_quantity<>0))
  OR EXISTS(SELECT 1 FROM inventory_movements WHERE shop_id=s AND lasyncro_variant_id=v AND location_code=d AND movement_type IN('reservation_hold','reservation_release') GROUP BY location_code HAVING sum(quantity_delta)<>0)
 THEN RAISE EXCEPTION 'PROBLEM_BIN_DESTINATION_STOCK_UNPROVEN'; END IF;
END $$;
CREATE FUNCTION assert_problem_bin_aggregate_settlement_origin(s integer,v uuid,b text,origin uuid) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 IF s IS DISTINCT FROM current_setting('app.current_tenant')::integer OR origin IS NULL OR EXISTS(
  SELECT 1 FROM problem_bin_registration_balances x JOIN problem_bin_registration_operations r ON r.shop_id=x.shop_id AND r.operation_id=x.registration_id
  WHERE x.shop_id=s AND x.remaining_quantity>0 AND r.result->>'variant_id'=v::text AND r.result->>'problem_bin_location'=b AND r.result->>'count_anchor' IS DISTINCT FROM origin::text)
 THEN RAISE EXCEPTION 'PROBLEM_BIN_CONFLICTING_CUSTODY'; END IF;
END $$;
CREATE FUNCTION validate_problem_bin_aggregate_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE g problem_bin_registration_operations%ROWTYPE; b problem_bin_registration_balances%ROWTYPE; q integer; v uuid; bin text; dest text; authority text; bin_q bigint; dest_q bigint; n bigint; lots bigint; node record; warehouse uuid;
BEGIN
 IF NEW.shop_id IS DISTINCT FROM current_setting('app.current_tenant')::integer OR current_setting('transaction_isolation')<>'read committed' OR NEW.recorded_txid<>txid_current() THEN RAISE EXCEPTION 'PROBLEM_BIN_CONTEXT_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(1305,NEW.shop_id); authority:=problem_center_authority(NEW.shop_id,NEW.operator_id);
 IF NEW.request->>'mode' IS DISTINCT FROM 'quantity' OR NEW.request->>'representation' IS DISTINCT FROM 'aggregate_counted'
  OR NEW.request->>'operation_id' IS DISTINCT FROM NEW.operation_id::text OR NEW.request->>'registration_id' IS DISTINCT FROM NEW.registration_id::text
  OR jsonb_typeof(NEW.request->'quantity') IS DISTINCT FROM 'number' OR COALESCE(NEW.request->>'quantity','')!~'^[1-9][0-9]*$'
  OR jsonb_typeof(NEW.request->'expected_version') IS DISTINCT FROM 'number' OR COALESCE(NEW.request->>'expected_version','')!~'^(0|[1-9][0-9]*)$'
  OR NOT(jsonb_exists_all(NEW.request, ARRAY['operation_id','registration_id','mode','representation','variant_id','action','problem_bin_scan','product_scan','quantity','expected_version']))
  OR (NEW.request-ARRAY['operation_id','registration_id','mode','representation','variant_id','action','problem_bin_scan','product_scan','quantity','expected_version',CASE WHEN NEW.request->>'action'='release' THEN 'destination_scan' ELSE 'write_off_reason' END])<>'{}'::jsonb
  OR NEW.result->>'context' IS DISTINCT FROM 'problem_bin_registration_resolution' OR NEW.result->>'mode' IS DISTINCT FROM 'quantity' OR NEW.result->>'representation' IS DISTINCT FROM 'aggregate_counted'
  OR NEW.result->>'operation_id' IS DISTINCT FROM NEW.operation_id::text OR NEW.result->>'registration_id' IS DISTINCT FROM NEW.registration_id::text
  OR NEW.result->>'authority' IS DISTINCT FROM authority OR NEW.result->'quantity' IS DISTINCT FROM NEW.request->'quantity'
  OR NEW.result->'expected_version' IS DISTINCT FROM NEW.request->'expected_version' OR jsonb_exists(NEW.result, 'lasyncro_unit_id')
 THEN RAISE EXCEPTION 'PROBLEM_BIN_AGGREGATE_SETTLEMENT_INVALID'; END IF;
 q:=(NEW.request->>'quantity')::integer; v:=(NEW.request->>'variant_id')::uuid;
 SELECT * INTO g FROM problem_bin_registration_operations WHERE shop_id=NEW.shop_id AND operation_id=NEW.registration_id;
 IF NOT FOUND OR g.lasyncro_unit_id IS NOT NULL OR g.request->>'representation' IS DISTINCT FROM 'aggregate_counted' OR g.result->>'variant_id' IS DISTINCT FROM v::text
  OR NEW.result->>'variant_id' IS DISTINCT FROM v::text OR NEW.result->>'count_anchor' IS DISTINCT FROM g.result->>'count_anchor' THEN RAISE EXCEPTION 'PROBLEM_BIN_LOT_MISMATCH'; END IF;
 SELECT * INTO b FROM problem_bin_registration_balances WHERE shop_id=NEW.shop_id AND registration_id=NEW.registration_id FOR UPDATE;
 IF NOT FOUND OR (NEW.request->>'expected_version')::integer<>b.version OR b.version>=2147483647 THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_STALE'; END IF;
 IF q<=0 OR q>b.remaining_quantity OR b.original_quantity::bigint<>b.remaining_quantity::bigint+b.released_quantity::bigint+b.written_off_quantity::bigint THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_OVERDRAW'; END IF;
 IF NEW.result->>'original_quantity' IS DISTINCT FROM b.original_quantity::text OR NEW.result->>'remaining_quantity' IS DISTINCT FROM (b.remaining_quantity-q)::text
  OR NEW.result->>'released_quantity' IS DISTINCT FROM (b.released_quantity+CASE WHEN NEW.request->>'action'='release' THEN q ELSE 0 END)::text
  OR NEW.result->>'written_off_quantity' IS DISTINCT FROM (b.written_off_quantity+CASE WHEN NEW.request->>'action'='write_off' THEN q ELSE 0 END)::text
  OR NEW.result->>'balance_version' IS DISTINCT FROM (b.version+1)::text THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_INVALID'; END IF;
 bin:=g.result->>'problem_bin_location'; dest:=NEW.result->>'destination_location';
 IF NEW.result->>'problem_bin_location' IS DISTINCT FROM bin THEN RAISE EXCEPTION 'PROBLEM_BIN_LOT_MISMATCH'; END IF;
 SELECT warehouse_id INTO warehouse FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code=bin AND active AND type::text='bin' AND zone_type::text='problem'
  AND (location_code=NEW.request->>'problem_bin_scan' OR barcode=NEW.request->>'problem_bin_scan');
 IF warehouse IS NULL THEN RAISE EXCEPTION 'PROBLEM_BIN_SCAN_MISMATCH'; END IF;
 IF NEW.request->>'action'='release' THEN
  IF NEW.result->>'outcome' IS DISTINCT FROM 'released' OR dest IS NULL OR dest=bin OR NOT EXISTS(SELECT 1 FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code=dest AND active AND type::text='bin' AND zone_type::text IN('pick','storage') AND warehouse_id=warehouse AND (location_code=NEW.request->>'destination_scan' OR barcode=NEW.request->>'destination_scan')) THEN RAISE EXCEPTION 'PROBLEM_BIN_DESTINATION_INELIGIBLE'; END IF;
 ELSE
  IF NEW.request->>'action' IS DISTINCT FROM 'write_off' OR NEW.result->>'outcome' IS DISTINCT FROM 'written_off' OR dest IS NOT NULL OR COALESCE(NEW.request->>'write_off_reason','') NOT IN('damaged','defective') THEN RAISE EXCEPTION 'PROBLEM_BIN_DISPOSAL_INVALID'; END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM warehouse_locations WHERE shop_id=NEW.shop_id AND parent_location_code IN(bin,dest)) THEN RAISE EXCEPTION 'PROBLEM_BIN_LOCATION_STRUCTURAL'; END IF;
 FOR node IN WITH RECURSIVE ancestors AS (
  SELECT location_code,parent_location_code,active,warehouse_id,type,ARRAY[location_code] AS seen,false AS cycle FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code IN(bin,dest)
  UNION ALL SELECT p.location_code,p.parent_location_code,p.active,p.warehouse_id,p.type,c.seen||p.location_code,p.location_code=ANY(c.seen) FROM ancestors c JOIN warehouse_locations p ON p.shop_id=NEW.shop_id AND p.location_code=c.parent_location_code WHERE NOT c.cycle
 ) SELECT * FROM ancestors LOOP
  IF node.cycle OR NOT node.active OR node.warehouse_id IS DISTINCT FROM warehouse
   OR (node.parent_location_code IS NULL AND NOT EXISTS(SELECT 1 FROM warehouses WHERE shop_id=NEW.shop_id AND warehouse_id=warehouse AND active AND root_location_code=node.location_code AND node.type::text='warehouse'))
   OR (node.parent_location_code IS NOT NULL AND NOT EXISTS(SELECT 1 FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code=node.parent_location_code)) THEN RAISE EXCEPTION 'PROBLEM_BIN_HIERARCHY_UNPROVEN'; END IF;
 END LOOP;
 PERFORM 1 FROM inventory_truth WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code IN(bin,dest) ORDER BY location_code FOR UPDATE;
 PERFORM 1 FROM variants WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v FOR UPDATE NOWAIT;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM inventory_units WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v)
  OR EXISTS(SELECT 1 FROM receive_job_lines WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND quantity_accepted>0)
  OR EXISTS(SELECT 1 FROM stow_tasks WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND status IN('pending','in_progress'))
  OR EXISTS(SELECT 1 FROM problem_center_tasks WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND status IN('open','investigating'))
  OR EXISTS(SELECT 1 FROM inventory_recount_lines l JOIN inventory_recount_tasks t ON t.shop_id=l.shop_id AND t.recount_task_id=l.recount_task_id WHERE l.shop_id=NEW.shop_id AND l.lasyncro_variant_id=v AND l.location_code IN(bin,dest) AND t.status IN('draft','dispatched','claimed','counting','manual_review'))
 THEN RAISE EXCEPTION 'PROBLEM_BIN_AGGREGATE_OWNER_UNPROVEN'; END IF;
 IF jsonb_typeof(NEW.request->'product_scan') IS DISTINCT FROM 'string' OR length(NEW.request->>'product_scan') NOT BETWEEN 1 AND 255
  OR NEW.request->>'product_scan'<>trim(NEW.request->>'product_scan') OR NEW.request->>'product_scan' ~ '^(LSU|LSO)-'
  OR EXISTS(SELECT 1 FROM warehouse_locations WHERE shop_id=NEW.shop_id AND (location_code=NEW.request->>'product_scan' OR barcode=NEW.request->>'product_scan'))
  OR EXISTS(SELECT 1 FROM barcode_print_jobs WHERE shop_id=NEW.shop_id AND barcode_value=NEW.request->>'product_scan' AND (label_type='invoice' OR lasyncro_variant_id::text IS DISTINCT FROM NEW.request->>'variant_id'))
  OR (COALESCE(NEW.request->>'product_scan','') NOT LIKE 'LSP-%' AND EXISTS(SELECT 1 FROM shop_wms_settings WHERE shop_id=NEW.shop_id AND legacy_barcode_fallback_enabled=false))
  OR (COALESCE(NEW.request->>'product_scan','') LIKE 'LSP-%' AND NOT EXISTS(SELECT 1 FROM variants WHERE shop_id=NEW.shop_id AND lasyncro_variant_id::text=NEW.request->>'variant_id' AND lasyncro_barcode=NEW.request->>'product_scan'))
 THEN RAISE EXCEPTION 'PROBLEM_BIN_PRODUCT_UNPROVEN'; END IF;
 SELECT count(DISTINCT x.lasyncro_variant_id) INTO n FROM variants x WHERE x.shop_id=NEW.shop_id AND (x.lasyncro_barcode=NEW.request->>'product_scan' OR x.barcode=NEW.request->>'product_scan' OR x.sku=NEW.request->>'product_scan'
  OR EXISTS(SELECT 1 FROM external_product_identity_map i WHERE i.shop_id=x.shop_id AND i.lasyncro_variant_id=x.lasyncro_variant_id AND (i.barcode=NEW.request->>'product_scan' OR i.external_sku=NEW.request->>'product_scan')));
 IF n<>1 OR NOT EXISTS(SELECT 1 FROM variants x WHERE x.shop_id=NEW.shop_id AND x.lasyncro_variant_id::text=NEW.request->>'variant_id' AND (x.lasyncro_barcode=NEW.request->>'product_scan' OR x.barcode=NEW.request->>'product_scan' OR x.sku=NEW.request->>'product_scan'
  OR EXISTS(SELECT 1 FROM external_product_identity_map i WHERE i.shop_id=x.shop_id AND i.lasyncro_variant_id=x.lasyncro_variant_id AND (i.barcode=NEW.request->>'product_scan' OR i.external_sku=NEW.request->>'product_scan')))) THEN RAISE EXCEPTION 'PROBLEM_BIN_PRODUCT_UNPROVEN'; END IF;
 PERFORM assert_problem_bin_aggregate_settlement_origin(NEW.shop_id,v,bin,(g.result->>'count_anchor')::uuid);
 SELECT on_hand_quantity INTO bin_q FROM inventory_truth WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code=bin AND available_quantity=on_hand_quantity AND reserved_quantity=0 AND committed_quantity=0;
 SELECT COALESCE(sum(x.remaining_quantity),0) INTO lots FROM problem_bin_registration_balances x JOIN problem_bin_registration_operations r ON r.shop_id=x.shop_id AND r.operation_id=x.registration_id WHERE x.shop_id=NEW.shop_id AND r.result->>'variant_id'=v::text AND r.result->>'problem_bin_location'=bin;
 IF bin_q IS NULL OR bin_q<0 OR lots<>bin_q+q OR NEW.result->>'problem_bin_quantity_before' IS DISTINCT FROM (bin_q+q)::text
  OR EXISTS(SELECT 1 FROM inventory_movements WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code=bin AND movement_type IN('reservation_hold','reservation_release') GROUP BY location_code HAVING sum(quantity_delta)<>0) THEN RAISE EXCEPTION 'PROBLEM_BIN_BACKING_UNEXPLAINED'; END IF;
 IF EXISTS(SELECT 1 FROM inventory_movements m WHERE m.shop_id=NEW.shop_id AND m.lasyncro_variant_id=v AND m.location_code=bin AND problem_bin_physical_movement(m.movement_type::text,m.reference_type,m.triggered_by)
  AND NOT(COALESCE(m.reference_id=NEW.operation_id,false) AND m.reference_type IN('problem_bin_registration_release','problem_bin_registration_write_off'))
  AND NOT EXISTS(SELECT 1 FROM problem_bin_aggregate_registration_legs x WHERE x.shop_id=m.shop_id AND x.movement_id=m.lasyncro_inventory_movement_id)) THEN RAISE EXCEPTION 'PROBLEM_BIN_BACKING_UNEXPLAINED'; END IF;
 IF dest IS NOT NULL THEN
  SELECT on_hand_quantity INTO dest_q FROM inventory_truth WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code=dest AND available_quantity=on_hand_quantity AND reserved_quantity=0 AND committed_quantity=0;
  IF dest_q IS NULL OR dest_q<q OR NEW.result->>'destination_quantity_before' IS DISTINCT FROM (dest_q-q)::text THEN RAISE EXCEPTION 'PROBLEM_BIN_DESTINATION_STOCK_UNPROVEN'; END IF;
  PERFORM assert_problem_bin_aggregate_destination(NEW.shop_id,v,dest,(g.result->>'count_anchor')::uuid,(dest_q-q)::integer,NEW.operation_id);
  IF EXISTS(SELECT 1 FROM shop_wms_settings WHERE shop_id=NEW.shop_id AND enforce_location_capacity=true)
   AND EXISTS(SELECT 1 FROM warehouse_locations d WHERE d.shop_id=NEW.shop_id AND d.location_code=dest AND d.max_capacity IS NOT NULL
    AND (SELECT COALESCE(sum(t.on_hand_quantity),0) FROM inventory_truth t WHERE t.shop_id=NEW.shop_id AND t.location_code=dest)>d.max_capacity)
  THEN RAISE EXCEPTION 'LOCATION_CAPACITY_EXCEEDED'; END IF;
 END IF;
 FOR node IN SELECT location_code,on_hand_quantity FROM inventory_truth WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code IN(bin,dest) LOOP
  SELECT COALESCE(sum(quantity_delta),0) INTO n FROM inventory_movements WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code=node.location_code AND problem_bin_physical_movement(movement_type::text,reference_type,triggered_by);
  IF n<>node.on_hand_quantity THEN RAISE EXCEPTION 'PROBLEM_BIN_LEDGER_MISMATCH'; END IF;
 END LOOP;
 IF jsonb_typeof(NEW.result->'movement_ids') IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.result->'movement_ids')<>(CASE WHEN dest IS NULL THEN 1 ELSE 2 END)
  OR (dest IS NOT NULL AND NEW.result->'movement_ids'->>0=NEW.result->'movement_ids'->>1) THEN RAISE EXCEPTION 'PROBLEM_BIN_LEDGER_REQUIRED'; END IF;
 SELECT count(*) INTO n FROM inventory_movements WHERE shop_id=NEW.shop_id AND reference_id=NEW.operation_id;
 IF n<>(CASE WHEN dest IS NULL THEN 1 ELSE 2 END) THEN RAISE EXCEPTION 'PROBLEM_BIN_LEDGER_REQUIRED'; END IF;
 SELECT count(*) INTO n FROM inventory_movements m WHERE m.shop_id=NEW.shop_id AND m.reference_id=NEW.operation_id AND m.lasyncro_variant_id=v AND m.operator_id=NEW.operator_id AND m.platform='wms' AND m.triggered_by='problem_bin' AND m.xmin::text=(txid_current()%4294967296)::text
  AND ((dest IS NOT NULL AND m.reference_type='problem_bin_registration_release' AND m.movement_type='location_transfer' AND ((m.lasyncro_inventory_movement_id::text=NEW.result->'movement_ids'->>0 AND m.location_code=bin AND m.quantity_delta=-q) OR (m.lasyncro_inventory_movement_id::text=NEW.result->'movement_ids'->>1 AND m.location_code=dest AND m.quantity_delta=q)))
   OR (dest IS NULL AND m.reference_type='problem_bin_registration_write_off' AND m.movement_type='damage' AND m.lasyncro_inventory_movement_id::text=NEW.result->'movement_ids'->>0 AND m.location_code=bin AND m.quantity_delta=-q));
 IF n<>(CASE WHEN dest IS NULL THEN 1 ELSE 2 END) THEN RAISE EXCEPTION 'PROBLEM_BIN_LEDGER_REQUIRED'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER problem_bin_aggregate_settlement_validate BEFORE INSERT ON problem_bin_registration_resolutions
 FOR EACH ROW WHEN (NEW.request->>'representation'='aggregate_counted') EXECUTE FUNCTION validate_problem_bin_aggregate_settlement();
CREATE FUNCTION advance_problem_bin_aggregate_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE n integer; q integer;
BEGIN
 q:=(NEW.request->>'quantity')::integer;
 UPDATE problem_bin_registration_balances SET remaining_quantity=remaining_quantity-q,
  released_quantity=released_quantity+CASE WHEN NEW.request->>'action'='release' THEN q ELSE 0 END,
  written_off_quantity=written_off_quantity+CASE WHEN NEW.request->>'action'='write_off' THEN q ELSE 0 END,version=version+1
 WHERE shop_id=NEW.shop_id AND registration_id=NEW.registration_id AND version=(NEW.request->>'expected_version')::integer AND remaining_quantity>=q;
 GET DIAGNOSTICS n=ROW_COUNT; IF n<>1 THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_STALE'; END IF;
 PERFORM assert_problem_bin_aggregate_backing(NEW.shop_id,(NEW.request->>'variant_id')::uuid,NEW.result->>'problem_bin_location');
 RETURN NEW;
END $$;
CREATE TRIGGER problem_bin_aggregate_balance_advance AFTER INSERT ON problem_bin_registration_resolutions
 FOR EACH ROW WHEN (NEW.request->>'representation'='aggregate_counted') EXECUTE FUNCTION advance_problem_bin_aggregate_balance();

`);
}
export async function down(_knex: Knex): Promise<void> { throw new Error('PROBLEM_BIN_AGGREGATE_CUSTODY_FORWARD_ONLY'); }
