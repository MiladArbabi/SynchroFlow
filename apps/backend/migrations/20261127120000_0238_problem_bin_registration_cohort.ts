import type { Knex } from 'knex';
/** I3A/B complete cohort custody. No partial LSU settlement or UI readiness. */
export async function up(knex: Knex): Promise<void> {
 await knex.raw(`
ALTER TABLE problem_bin_registration_operations DROP CONSTRAINT problem_bin_registration_representation_v2;
ALTER TABLE problem_bin_registration_operations ADD CONSTRAINT problem_bin_registration_representation_v3 CHECK (
 (request->>'mode'='exact' AND lasyncro_unit_id IS NOT NULL AND result->>'quantity'='1') OR
 (request->>'mode'='quantity' AND request->>'representation' IN('aggregate_counted','whole_cohort') AND lasyncro_unit_id IS NULL
  AND jsonb_typeof(request->'quantity')='number' AND (request->>'quantity')::numeric BETWEEN 1 AND 2147483647
  AND (request->>'quantity')::numeric=trunc((request->>'quantity')::numeric)
  AND result->'quantity'=request->'quantity' AND result->>'representation'=request->>'representation'));
-- All malformed non-cohort envelopes still encounter the I2 validator.
DROP TRIGGER problem_bin_aggregate_registration_validate ON problem_bin_registration_operations;
CREATE TRIGGER problem_bin_aggregate_registration_validate BEFORE INSERT ON problem_bin_registration_operations
 FOR EACH ROW WHEN (NEW.lasyncro_unit_id IS NULL AND NEW.request->>'representation' IS DISTINCT FROM 'whole_cohort') EXECUTE FUNCTION validate_problem_bin_aggregate_registration();
DROP TRIGGER problem_bin_aggregate_balance_initialize ON problem_bin_registration_operations;
CREATE TRIGGER problem_bin_aggregate_balance_initialize AFTER INSERT ON problem_bin_registration_operations
 FOR EACH ROW WHEN (NEW.lasyncro_unit_id IS NULL AND NEW.request->>'representation' IS DISTINCT FROM 'whole_cohort') EXECUTE FUNCTION initialize_problem_bin_aggregate_balance();
CREATE TABLE problem_bin_registration_members (
 shop_id integer NOT NULL,registration_id uuid NOT NULL,unit_id uuid NOT NULL,
 lasyncro_unit_id varchar(20) NOT NULL,lasyncro_variant_id uuid NOT NULL,
 source_location text NOT NULL,source_status text NOT NULL CHECK(source_status IN('received','stowed')),source_version text NOT NULL,
 receive_job_line_id uuid,recount_line_id uuid,cohort_fingerprint text NOT NULL CHECK(cohort_fingerprint ~ '^[0-9a-f]{64}$'),
 PRIMARY KEY(shop_id,registration_id,unit_id),UNIQUE(shop_id,registration_id,lasyncro_unit_id),
 FOREIGN KEY(shop_id,registration_id) REFERENCES problem_bin_registration_operations(shop_id,operation_id),
 FOREIGN KEY(unit_id) REFERENCES inventory_units(id) ON DELETE RESTRICT,
 CHECK((receive_job_line_id IS NULL)<>(recount_line_id IS NULL))
);
ALTER TABLE problem_bin_registration_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE problem_bin_registration_members FORCE ROW LEVEL SECURITY;
CREATE POLICY problem_bin_registration_members_tenant ON problem_bin_registration_members
 USING(shop_id=current_setting('app.current_tenant')::integer) WITH CHECK(shop_id=current_setting('app.current_tenant')::integer);
REVOKE ALL ON problem_bin_registration_members FROM sf_app;
GRANT SELECT,INSERT ON problem_bin_registration_members TO sf_app;
CREATE TRIGGER problem_bin_registration_members_immutable BEFORE UPDATE OR DELETE ON problem_bin_registration_members
 FOR EACH ROW EXECUTE FUNCTION prevent_problem_bin_registration_mutation();
CREATE FUNCTION validate_problem_bin_registration_member() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r problem_bin_registration_operations%ROWTYPE;u inventory_units%ROWTYPE;
BEGIN
 SELECT * INTO r FROM problem_bin_registration_operations WHERE shop_id=NEW.shop_id AND operation_id=NEW.registration_id AND xmin::text=(txid_current()%4294967296)::text;
 IF NOT FOUND OR r.request->>'representation' IS DISTINCT FROM 'whole_cohort' OR NOT(r.request->'member_ids' @> to_jsonb(ARRAY[NEW.unit_id::text]))
  OR NEW.cohort_fingerprint IS DISTINCT FROM r.request->>'cohort_fingerprint' OR NEW.lasyncro_variant_id::text IS DISTINCT FROM r.request->>'variant_id'
  OR NEW.source_location IS DISTINCT FROM r.request->>'source_location' THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_MEMBER_INVALID'; END IF;
 SELECT * INTO u FROM inventory_units WHERE shop_id=NEW.shop_id AND id=NEW.unit_id FOR UPDATE;
 IF NOT FOUND OR NEW.lasyncro_unit_id IS DISTINCT FROM u.lasyncro_unit_id OR NEW.lasyncro_variant_id IS DISTINCT FROM u.lasyncro_variant_id
  OR NEW.source_status IS DISTINCT FROM u.status::text OR NEW.source_version IS DISTINCT FROM u.updated_at::text
  OR NEW.receive_job_line_id IS DISTINCT FROM u.receive_job_line_id OR NEW.recount_line_id IS DISTINCT FROM u.recount_line_id
  OR u.identity_unverified IS DISTINCT FROM false OR u.label_printed_at IS NOT NULL OR COALESCE(u.reprint_count,0)<>0 OR u.held_placed_at IS NOT NULL OR u.quarantined_from_location IS NOT NULL
 THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_MEMBER_INVALID'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER problem_bin_registration_member_validate BEFORE INSERT ON problem_bin_registration_members
 FOR EACH ROW EXECUTE FUNCTION validate_problem_bin_registration_member();
CREATE FUNCTION assert_problem_bin_cohort_backing(s integer,v uuid,b text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE q bigint; units bigint; lots bigint; ledger bigint;
BEGIN
 IF s IS DISTINCT FROM current_setting('app.current_tenant')::integer THEN RAISE EXCEPTION 'PROBLEM_BIN_TENANT_INVALID'; END IF;
 SELECT on_hand_quantity INTO q FROM inventory_truth WHERE shop_id=s AND lasyncro_variant_id=v AND location_code=b FOR UPDATE;q:=COALESCE(q,0);
 IF q<0 OR EXISTS(SELECT 1 FROM inventory_truth WHERE shop_id=s AND lasyncro_variant_id=v AND location_code=b AND (available_quantity<>on_hand_quantity OR reserved_quantity<>0 OR committed_quantity<>0)) THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_BACKING_INVALID'; END IF;
 SELECT count(*) INTO units FROM inventory_units WHERE shop_id=s AND lasyncro_variant_id=v AND current_location_code=b;
 SELECT COALESCE(sum(x.remaining_quantity),0) INTO lots FROM problem_bin_registration_balances x JOIN problem_bin_registration_operations r ON r.shop_id=x.shop_id AND r.operation_id=x.registration_id
  WHERE x.shop_id=s AND r.result->>'variant_id'=v::text AND r.result->>'problem_bin_location'=b AND r.request->>'representation'='whole_cohort';
 IF units<>q OR lots<>q OR EXISTS(SELECT 1 FROM inventory_units u WHERE u.shop_id=s AND u.lasyncro_variant_id=v AND u.current_location_code=b
  AND (u.status::text<>'quarantined' OR u.identity_unverified IS DISTINCT FROM false OR u.label_printed_at IS NOT NULL OR COALESCE(u.reprint_count,0)<>0 OR u.held_placed_at IS NOT NULL
   OR NOT EXISTS(SELECT 1 FROM problem_bin_registration_members m JOIN problem_bin_registration_operations r ON r.shop_id=m.shop_id AND r.operation_id=m.registration_id
    JOIN problem_bin_registration_balances x ON x.shop_id=m.shop_id AND x.registration_id=m.registration_id
    WHERE m.shop_id=u.shop_id AND m.unit_id=u.id AND m.lasyncro_unit_id=u.lasyncro_unit_id AND m.lasyncro_variant_id=u.lasyncro_variant_id AND r.result->>'problem_bin_location'=b AND x.remaining_quantity=x.original_quantity AND x.remaining_quantity>0)))
 THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_BACKING_MIXED'; END IF;
 SELECT COALESCE(sum(quantity_delta),0) INTO ledger FROM inventory_movements WHERE shop_id=s AND lasyncro_variant_id=v AND location_code=b AND problem_bin_physical_movement(movement_type::text,reference_type,triggered_by);
 IF ledger<>q OR EXISTS(SELECT 1 FROM inventory_movements m WHERE m.shop_id=s AND m.lasyncro_variant_id=v AND m.location_code=b AND problem_bin_physical_movement(m.movement_type::text,m.reference_type,m.triggered_by)
  AND NOT EXISTS(SELECT 1 FROM problem_bin_registration_operations r WHERE r.shop_id=m.shop_id AND r.operation_id=m.reference_id AND r.request->>'representation'='whole_cohort'
   AND r.result->>'variant_id'=v::text AND m.reference_type='problem_bin_registration' AND m.movement_type='location_transfer' AND m.operator_id=r.operator_id
   AND r.result->'movement_ids'->>1=m.lasyncro_inventory_movement_id::text AND r.result->>'problem_bin_location'=b AND m.quantity_delta=(r.request->>'quantity')::integer))
 THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_BACKING_UNEXPLAINED'; END IF;
END $$;
CREATE FUNCTION validate_problem_bin_cohort_registration() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ids uuid[];actual uuid[];q integer;v uuid;src text;bin text;warehouse uuid;n bigint;before_bin bigint;fingerprint text;u record;node record;
BEGIN
 IF NEW.shop_id IS DISTINCT FROM current_setting('app.current_tenant')::integer OR current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'PROBLEM_BIN_CONTEXT_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(1305,NEW.shop_id);
 IF NEW.lasyncro_unit_id IS NOT NULL OR NEW.request->>'mode' IS DISTINCT FROM 'quantity' OR NEW.request->>'representation' IS DISTINCT FROM 'whole_cohort'
  OR NOT(jsonb_exists_all(NEW.request, ARRAY['operation_id','mode','representation','product_scan','variant_id','source_location','problem_bin_location','quantity','custody_version','member_ids','cohort_fingerprint']))
  OR (NEW.request-ARRAY['operation_id','mode','representation','product_scan','variant_id','source_location','problem_bin_location','quantity','custody_version','member_ids','cohort_fingerprint'])<>'{}'::jsonb
  OR NEW.request->>'operation_id' IS DISTINCT FROM NEW.operation_id::text OR NEW.result->>'operation_id' IS DISTINCT FROM NEW.operation_id::text OR NEW.result->>'registration_id' IS DISTINCT FROM NEW.operation_id::text
  OR NEW.result->>'context' IS DISTINCT FROM 'problem_bin_registration' OR NEW.result->>'mode' IS DISTINCT FROM 'quantity' OR NEW.result->>'representation' IS DISTINCT FROM 'whole_cohort'
  OR NEW.result->'quantity' IS DISTINCT FROM NEW.request->'quantity' OR NEW.result->'member_ids' IS DISTINCT FROM NEW.request->'member_ids'
  OR NEW.result->>'cohort_fingerprint' IS DISTINCT FROM NEW.request->>'cohort_fingerprint' OR NEW.result->>'custody_version' IS DISTINCT FROM NEW.request->>'custody_version'
  OR COALESCE(NEW.request->>'custody_version','')!~'^[0-9a-f]{64}$' OR jsonb_exists(NEW.result, 'lasyncro_unit_id')
  OR jsonb_typeof(NEW.request->'member_ids') IS DISTINCT FROM 'array' OR COALESCE(NEW.request->>'quantity','')!~'^[1-9][0-9]*$'
  OR NEW.result->>'variant_id' IS DISTINCT FROM NEW.request->>'variant_id' OR NEW.result->>'source_location' IS DISTINCT FROM NEW.request->>'source_location' OR NEW.result->>'problem_bin_location' IS DISTINCT FROM NEW.request->>'problem_bin_location'
 THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_RECEIPT_INVALID'; END IF;
 q:=(NEW.request->>'quantity')::integer;v:=(NEW.request->>'variant_id')::uuid;src:=NEW.request->>'source_location';bin:=NEW.request->>'problem_bin_location';
 SELECT array_agg(value::uuid ORDER BY value::uuid) INTO ids FROM jsonb_array_elements_text(NEW.request->'member_ids');
 IF NEW.result->>'quantity_required' IS DISTINCT FROM q::text OR NEW.result->>'quantity_max' IS DISTINCT FROM q::text OR q<=0 OR cardinality(ids)<>q OR to_jsonb(ids) IS DISTINCT FROM NEW.request->'member_ids' OR src IS NULL OR bin IS NULL OR src=bin THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_CARDINALITY_INVALID'; END IF;
 PERFORM 1 FROM shop_memberships WHERE shop_id=NEW.shop_id AND user_id=NEW.operator_id AND revoked_at IS NULL AND role::text IN('owner','admin','operator') FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'PROBLEM_BIN_REGISTRATION_FORBIDDEN'; END IF;
 SELECT warehouse_id INTO warehouse FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code=src AND active AND ((type::text='bin' AND zone_type::text IN('pick','storage')) OR (type::text='warehouse' AND location_code='WH-'||NEW.shop_id||'-ROOT'));
 IF warehouse IS NULL OR NOT EXISTS(SELECT 1 FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code=bin AND active AND type::text='bin' AND zone_type::text='problem' AND warehouse_id=warehouse)
  OR EXISTS(SELECT 1 FROM warehouse_locations c WHERE c.shop_id=NEW.shop_id AND (c.parent_location_code=bin OR (c.parent_location_code=src AND EXISTS(SELECT 1 FROM warehouse_locations p WHERE p.shop_id=NEW.shop_id AND p.location_code=src AND p.type::text='bin')))) THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_LOCATION_INVALID'; END IF;
 FOR node IN WITH RECURSIVE ancestors AS (
  SELECT location_code,parent_location_code,active,warehouse_id,type,ARRAY[location_code]::text[] AS seen,false AS cycle FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code IN(src,bin)
  UNION ALL SELECT p.location_code,p.parent_location_code,p.active,p.warehouse_id,p.type,c.seen||p.location_code::text,p.location_code=ANY(c.seen) FROM ancestors c JOIN warehouse_locations p ON p.shop_id=NEW.shop_id AND p.location_code=c.parent_location_code WHERE NOT c.cycle
 ) SELECT * FROM ancestors LOOP
  IF node.cycle OR NOT node.active OR node.warehouse_id IS DISTINCT FROM warehouse
   OR (node.parent_location_code IS NULL AND NOT EXISTS(SELECT 1 FROM warehouses WHERE shop_id=NEW.shop_id AND warehouse_id=warehouse AND active AND root_location_code=node.location_code AND node.type::text='warehouse'))
   OR (node.parent_location_code IS NOT NULL AND NOT EXISTS(SELECT 1 FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code=node.parent_location_code)) THEN RAISE EXCEPTION 'PROBLEM_BIN_HIERARCHY_UNPROVEN'; END IF;
 END LOOP;
 PERFORM 1 FROM stow_tasks WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND status IN('pending','in_progress') ORDER BY created_at,stow_task_id FOR UPDATE NOWAIT;
 IF FOUND THEN RAISE EXCEPTION 'PROBLEM_BIN_PROTECTED_OWNER'; END IF;
 PERFORM 1 FROM inventory_units WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND (current_location_code=src OR (src='WH-'||NEW.shop_id||'-ROOT' AND status::text='received' AND current_location_code IS NULL)) ORDER BY id FOR UPDATE;
 SELECT array_agg(id ORDER BY id),count(*) INTO actual,n FROM inventory_units WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND (current_location_code=src OR (src='WH-'||NEW.shop_id||'-ROOT' AND status::text='received' AND current_location_code IS NULL));
 IF actual IS DISTINCT FROM ids OR n<>q THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_CHANGED'; END IF;
 PERFORM 1 FROM inventory_truth WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code IN(src,bin) ORDER BY location_code FOR UPDATE;
 PERFORM 1 FROM variants WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v FOR UPDATE NOWAIT;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM problem_center_tasks WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND status IN('open','investigating'))
  OR EXISTS(SELECT 1 FROM inventory_recount_lines l JOIN inventory_recount_tasks t ON t.shop_id=l.shop_id AND t.recount_task_id=l.recount_task_id WHERE l.shop_id=NEW.shop_id AND l.lasyncro_variant_id=v AND l.location_code IN(src,bin) AND t.status IN('draft','dispatched','claimed','counting','manual_review'))
  OR EXISTS(SELECT 1 FROM problem_bin_registration_members m JOIN problem_bin_registration_balances x ON x.shop_id=m.shop_id AND x.registration_id=m.registration_id WHERE m.shop_id=NEW.shop_id AND m.unit_id=ANY(ids) AND x.remaining_quantity>0)
 THEN RAISE EXCEPTION 'PROBLEM_BIN_PROTECTED_OWNER'; END IF;
 SELECT encode(sha256(convert_to(string_agg(id::text,',' ORDER BY id),'UTF8')),'hex') INTO fingerprint FROM inventory_units WHERE shop_id=NEW.shop_id AND id=ANY(ids);
 IF fingerprint IS DISTINCT FROM NEW.request->>'cohort_fingerprint' THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_FINGERPRINT_INVALID'; END IF;
 FOR u IN SELECT * FROM inventory_units WHERE shop_id=NEW.shop_id AND id=ANY(ids) ORDER BY id LOOP
  IF NEW.result->>'source_status' IS DISTINCT FROM u.status::text OR u.identity_unverified IS DISTINCT FROM false OR u.label_printed_at IS NOT NULL OR COALESCE(u.reprint_count,0)<>0 OR u.held_placed_at IS NOT NULL OR u.quarantined_from_location IS NOT NULL
   OR (u.receive_job_line_id IS NULL)=(u.recount_line_id IS NULL)
   OR NOT((u.status::text='stowed' AND u.current_location_code=src) OR (u.status::text='received' AND u.current_location_code IS NULL AND src='WH-'||NEW.shop_id||'-ROOT')) THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_MEMBER_UNTRUSTED'; END IF;
  IF u.receive_job_line_id IS NOT NULL THEN
   PERFORM 1 FROM receive_job_lines l JOIN receive_jobs j ON j.shop_id=l.shop_id AND j.receive_job_id=l.receive_job_id WHERE l.shop_id=NEW.shop_id AND l.receive_job_line_id=u.receive_job_line_id AND l.lasyncro_variant_id=v AND j.status='closed' FOR SHARE OF l,j NOWAIT;
   IF NOT FOUND THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_ORIGIN_UNPROVEN'; END IF;
  ELSE
   PERFORM 1 FROM inventory_recount_lines l JOIN inventory_recount_tasks t ON t.shop_id=l.shop_id AND t.recount_task_id=l.recount_task_id WHERE l.shop_id=NEW.shop_id AND l.recount_line_id=u.recount_line_id AND l.lasyncro_variant_id=v AND l.counted_quantity>0 AND t.purpose='opening_inventory' AND t.status='committed' FOR SHARE OF l,t NOWAIT;
   IF NOT FOUND THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_ORIGIN_UNPROVEN'; END IF;
  END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM inventory_movements WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND reference_type='inventory_unit' AND reference_id=ANY(ids))
  OR EXISTS(SELECT 1 FROM pick_scan_unit_lineage WHERE shop_id=NEW.shop_id AND lasyncro_unit_id IN(SELECT lasyncro_unit_id FROM inventory_units WHERE shop_id=NEW.shop_id AND id=ANY(ids)))
  OR EXISTS(SELECT 1 FROM pick_scan_unit_settlement WHERE shop_id=NEW.shop_id AND lasyncro_unit_id IN(SELECT lasyncro_unit_id FROM inventory_units WHERE shop_id=NEW.shop_id AND id=ANY(ids)))
  OR EXISTS(SELECT 1 FROM problem_bin_custody_events WHERE shop_id=NEW.shop_id AND lasyncro_unit_id IN(SELECT lasyncro_unit_id FROM inventory_units WHERE shop_id=NEW.shop_id AND id=ANY(ids)))
  OR EXISTS(SELECT 1 FROM free_stow_operations WHERE shop_id=NEW.shop_id AND request->>'lasyncro_unit_id' IN(SELECT lasyncro_unit_id FROM inventory_units WHERE shop_id=NEW.shop_id AND id=ANY(ids)))
 THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_INDIVIDUAL_HISTORY'; END IF;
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
 IF NOT EXISTS(SELECT 1 FROM inventory_truth WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code=src AND on_hand_quantity=0 AND available_quantity=0 AND reserved_quantity=0 AND committed_quantity=0)
  OR NEW.result->>'source_quantity_before' IS DISTINCT FROM q::text THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_SOURCE_CHANGED'; END IF;
 SELECT count(*) INTO before_bin FROM inventory_units WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND current_location_code=bin;
 IF NEW.result->>'problem_bin_quantity_before' IS DISTINCT FROM before_bin::text OR NOT EXISTS(SELECT 1 FROM inventory_truth WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code=bin AND on_hand_quantity=before_bin+q AND available_quantity=on_hand_quantity AND reserved_quantity=0 AND committed_quantity=0)
  OR EXISTS(SELECT 1 FROM inventory_units u WHERE u.shop_id=NEW.shop_id AND u.lasyncro_variant_id=v AND u.current_location_code=bin AND (u.status::text<>'quarantined' OR u.label_printed_at IS NOT NULL OR u.identity_unverified IS DISTINCT FROM false OR NOT EXISTS(SELECT 1 FROM problem_bin_registration_members m JOIN problem_bin_registration_balances x ON x.shop_id=m.shop_id AND x.registration_id=m.registration_id WHERE m.shop_id=u.shop_id AND m.unit_id=u.id AND x.remaining_quantity>0))) THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_BACKING_MIXED'; END IF;
 IF jsonb_typeof(NEW.result->'movement_ids') IS DISTINCT FROM 'array' OR jsonb_array_length(NEW.result->'movement_ids')<>2 OR NEW.result->'movement_ids'->>0=NEW.result->'movement_ids'->>1 THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_LEDGER_REQUIRED'; END IF;
 SELECT count(*) INTO n FROM inventory_movements WHERE shop_id=NEW.shop_id AND reference_id=NEW.operation_id;
 IF n<>2 THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_LEDGER_REQUIRED'; END IF;
 SELECT count(*) INTO n FROM inventory_movements m WHERE m.shop_id=NEW.shop_id AND m.reference_id=NEW.operation_id AND m.reference_type='problem_bin_registration' AND m.lasyncro_variant_id=v AND m.operator_id=NEW.operator_id AND m.movement_type='location_transfer' AND m.platform='wms' AND m.triggered_by='problem_bin'
  AND m.xmin::text=(txid_current()%4294967296)::text AND ((m.lasyncro_inventory_movement_id::text=NEW.result->'movement_ids'->>0 AND m.location_code=src AND m.quantity_delta=-q) OR (m.lasyncro_inventory_movement_id::text=NEW.result->'movement_ids'->>1 AND m.location_code=bin AND m.quantity_delta=q));
 IF n<>2 THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_LEDGER_REQUIRED'; END IF;
 FOR node IN SELECT location_code,on_hand_quantity FROM inventory_truth WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code IN(src,bin) LOOP
  SELECT COALESCE(sum(quantity_delta),0) INTO n FROM inventory_movements WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code=node.location_code AND problem_bin_physical_movement(movement_type::text,reference_type,triggered_by);
  IF n<>node.on_hand_quantity THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_LEDGER_MISMATCH'; END IF;
 END LOOP;
 RETURN NEW;
END $$;
CREATE TRIGGER problem_bin_cohort_registration_validate BEFORE INSERT ON problem_bin_registration_operations
 FOR EACH ROW WHEN(NEW.lasyncro_unit_id IS NULL AND NEW.request->>'representation'='whole_cohort') EXECUTE FUNCTION validate_problem_bin_cohort_registration();
-- Forward-only, anchor-checked extensions preserve every legacy body branch.
DO $$ DECLARE f text;needle text; BEGIN
 SELECT pg_get_functiondef('guard_problem_bin_registration_balance()'::regprocedure) INTO f;
 needle:='r.request->>''representation'' IS DISTINCT FROM ''aggregate_counted''';
 IF length(f)-length(replace(f,needle,''))<>length(needle) THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_GUARD_ANCHOR_CHANGED'; END IF;
 EXECUTE replace(f,needle,'COALESCE(r.request->>''representation'','''') NOT IN (''aggregate_counted'',''whole_cohort'')');
 SELECT pg_get_functiondef('guard_problem_bin_unit_custody()'::regprocedure) INTO f;
 needle:='      IF NEW.status::text=''quarantined'' AND OLD.status::text IN (''received'',''stowed'')';
 IF length(f)-length(replace(f,needle,''))<>length(needle) THEN RAISE EXCEPTION 'PROBLEM_BIN_UNIT_GUARD_ANCHOR_CHANGED'; END IF;
 EXECUTE replace(f,needle,$extension$
      IF OLD.status::text='quarantined' AND NEW.id=OLD.id AND NEW.shop_id=OLD.shop_id AND NEW.lasyncro_unit_id=OLD.lasyncro_unit_id AND NEW.lasyncro_variant_id=OLD.lasyncro_variant_id
       AND NEW.receive_job_line_id IS NOT DISTINCT FROM OLD.receive_job_line_id AND NEW.recount_line_id IS NOT DISTINCT FROM OLD.recount_line_id
       AND NEW.identity_unverified IS NOT DISTINCT FROM OLD.identity_unverified AND NEW.label_printed_at IS NOT DISTINCT FROM OLD.label_printed_at AND NEW.reprint_count IS NOT DISTINCT FROM OLD.reprint_count AND NEW.held_placed_at IS NOT DISTINCT FROM OLD.held_placed_at
       AND NEW.quarantined_from_location IS NULL AND NEW.quarantined_from_status IS NULL AND EXISTS(
        SELECT 1 FROM problem_bin_registration_members m JOIN problem_bin_registration_balances b ON b.shop_id=m.shop_id AND b.registration_id=m.registration_id
        JOIN problem_bin_registration_resolutions z ON z.shop_id=m.shop_id AND z.registration_id=m.registration_id
        WHERE m.shop_id=OLD.shop_id AND m.unit_id=OLD.id AND b.remaining_quantity=b.original_quantity AND b.remaining_quantity>0
         AND z.request->>'representation'='whole_cohort' AND z.recorded_txid=txid_current() AND (z.request->>'expected_version')::integer=b.version
         AND z.result->>'problem_bin_location'=OLD.current_location_code AND z.request->>'cohort_fingerprint'=m.cohort_fingerprint
         AND ((z.result->>'outcome'='released' AND NEW.status::text='stowed' AND NEW.current_location_code=z.result->>'destination_location')
          OR(z.result->>'outcome'='written_off' AND NEW.status::text='written_off' AND NEW.current_location_code IS NULL))) THEN RETURN NEW; END IF;
      IF EXISTS(SELECT 1 FROM problem_bin_registration_members m JOIN problem_bin_registration_balances b ON b.shop_id=m.shop_id AND b.registration_id=m.registration_id WHERE m.shop_id=OLD.shop_id AND m.unit_id=OLD.id AND b.remaining_quantity>0)
        AND (NEW.id IS DISTINCT FROM OLD.id OR NEW.receive_job_line_id IS DISTINCT FROM OLD.receive_job_line_id OR NEW.recount_line_id IS DISTINCT FROM OLD.recount_line_id OR NEW.identity_unverified IS DISTINCT FROM OLD.identity_unverified OR NEW.label_printed_at IS DISTINCT FROM OLD.label_printed_at OR NEW.reprint_count IS DISTINCT FROM OLD.reprint_count OR NEW.held_placed_at IS DISTINCT FROM OLD.held_placed_at OR NEW.status IS DISTINCT FROM OLD.status OR NEW.current_location_code IS DISTINCT FROM OLD.current_location_code OR NEW.quarantined_from_location IS DISTINCT FROM OLD.quarantined_from_location OR NEW.quarantined_from_status IS DISTINCT FROM OLD.quarantined_from_status) THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_IDENTITY_IMMUTABLE'; END IF;
      IF NEW.id=OLD.id AND NEW.status::text='quarantined' AND OLD.status::text IN('received','stowed') AND NEW.identity_unverified=false AND NEW.label_printed_at IS NULL AND COALESCE(NEW.reprint_count,0)=0
        AND NEW.receive_job_line_id IS NOT DISTINCT FROM OLD.receive_job_line_id AND NEW.recount_line_id IS NOT DISTINCT FROM OLD.recount_line_id
        AND EXISTS(SELECT 1 FROM problem_bin_registration_members m JOIN problem_bin_registration_operations r ON r.shop_id=m.shop_id AND r.operation_id=m.registration_id
         WHERE m.shop_id=OLD.shop_id AND m.unit_id=OLD.id AND m.lasyncro_unit_id=OLD.lasyncro_unit_id AND m.lasyncro_variant_id=OLD.lasyncro_variant_id
         AND m.source_version=OLD.updated_at::text AND m.source_status=OLD.status::text AND NEW.quarantined_from_status::text=OLD.status::text AND NEW.quarantined_from_location=m.source_location
         AND r.request->>'representation'='whole_cohort' AND r.result->>'problem_bin_location'=NEW.current_location_code AND r.xmin::text=(txid_current()%4294967296)::text) THEN RETURN NEW; END IF;
$extension$||needle);
END $$;
CREATE FUNCTION initialize_problem_bin_cohort_registration() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q integer;n integer;
BEGIN
 q:=(NEW.request->>'quantity')::integer;
 INSERT INTO problem_bin_registration_members(shop_id,registration_id,unit_id,lasyncro_unit_id,lasyncro_variant_id,source_location,source_status,source_version,receive_job_line_id,recount_line_id,cohort_fingerprint)
 SELECT u.shop_id,NEW.operation_id,u.id,u.lasyncro_unit_id,u.lasyncro_variant_id,NEW.request->>'source_location',u.status::text,u.updated_at::text,u.receive_job_line_id,u.recount_line_id,NEW.request->>'cohort_fingerprint'
 FROM inventory_units u WHERE u.shop_id=NEW.shop_id AND NEW.request->'member_ids' @> to_jsonb(ARRAY[u.id::text]) ORDER BY u.id;
 GET DIAGNOSTICS n=ROW_COUNT;IF n<>q THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_CHANGED'; END IF;
 UPDATE inventory_units u SET status='quarantined',current_location_code=NEW.request->>'problem_bin_location',quarantined_from_location=m.source_location,quarantined_from_status=m.source_status::inventory_unit_lifecycle_status,updated_at=clock_timestamp()
 FROM problem_bin_registration_members m WHERE m.shop_id=NEW.shop_id AND m.registration_id=NEW.operation_id AND u.shop_id=m.shop_id AND u.id=m.unit_id AND u.updated_at::text=m.source_version;
 GET DIAGNOSTICS n=ROW_COUNT;IF n<>q THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_CHANGED'; END IF;
 INSERT INTO problem_bin_registration_balances(shop_id,registration_id,original_quantity,remaining_quantity) VALUES(NEW.shop_id,NEW.operation_id,q,q);
 PERFORM assert_problem_bin_cohort_backing(NEW.shop_id,(NEW.request->>'variant_id')::uuid,NEW.request->>'problem_bin_location');
 RETURN NEW;
END $$;
CREATE TRIGGER problem_bin_cohort_registration_initialize AFTER INSERT ON problem_bin_registration_operations
 FOR EACH ROW WHEN(NEW.lasyncro_unit_id IS NULL AND NEW.request->>'representation'='whole_cohort') EXECUTE FUNCTION initialize_problem_bin_cohort_registration();
-- I3B bounded amendment: whole-cohort settlement only; legacy migrations remain unchanged.
ALTER TABLE problem_bin_registration_resolutions DROP CONSTRAINT problem_bin_settlement_quantity_v2;
ALTER TABLE problem_bin_registration_resolutions ADD CONSTRAINT problem_bin_settlement_quantity_v3 CHECK (
 (COALESCE(request->>'representation','') NOT IN('aggregate_counted','whole_cohort') AND result->>'quantity'='1' AND result->>'remaining_quantity'='0') OR
 (request->>'representation' IN('aggregate_counted','whole_cohort') AND jsonb_typeof(request->'quantity')='number'
  AND (request->>'quantity')::numeric BETWEEN 1 AND 2147483647 AND (request->>'quantity')::numeric=trunc((request->>'quantity')::numeric) AND result->'quantity'=request->'quantity'));
-- Existing exact uniqueness already covers whole_cohort and therefore permits one complete disposition only.
CREATE UNIQUE INDEX problem_bin_cohort_settlement_version ON problem_bin_registration_resolutions(shop_id,registration_id,((request->>'expected_version')::integer)) WHERE request->>'representation'='whole_cohort';
DROP TRIGGER problem_bin_registration_resolutions_validate ON problem_bin_registration_resolutions;
CREATE TRIGGER problem_bin_registration_resolutions_validate BEFORE INSERT ON problem_bin_registration_resolutions
 FOR EACH ROW WHEN(COALESCE(NEW.request->>'representation','') NOT IN('aggregate_counted','whole_cohort')) EXECUTE FUNCTION validate_problem_bin_registration();
CREATE VIEW problem_bin_cohort_custody_legs WITH(security_invoker=true,security_barrier=true) AS
 SELECT m.shop_id,m.lasyncro_inventory_movement_id AS movement_id FROM inventory_movements m
 JOIN problem_bin_registration_operations r ON r.shop_id=m.shop_id AND r.operation_id=m.reference_id
 WHERE r.request->>'representation'='whole_cohort' AND m.reference_type='problem_bin_registration' AND m.movement_type='location_transfer'
 AND m.operator_id=r.operator_id AND m.platform='wms' AND m.triggered_by='problem_bin' AND r.result->>'variant_id'=m.lasyncro_variant_id::text
 AND ((m.location_code=r.result->>'source_location' AND m.quantity_delta=-(r.request->>'quantity')::integer AND m.lasyncro_inventory_movement_id::text=r.result->'movement_ids'->>0)
  OR (m.location_code=r.result->>'problem_bin_location' AND m.quantity_delta=(r.request->>'quantity')::integer AND m.lasyncro_inventory_movement_id::text=r.result->'movement_ids'->>1))
 UNION ALL
 SELECT m.shop_id,m.lasyncro_inventory_movement_id AS movement_id FROM inventory_movements m
 JOIN problem_bin_registration_resolutions z ON z.shop_id=m.shop_id AND z.operation_id=m.reference_id
 JOIN problem_bin_registration_operations r ON r.shop_id=z.shop_id AND r.operation_id=z.registration_id
 WHERE z.request->>'representation'='whole_cohort' AND r.request->>'representation'='whole_cohort'
 AND z.result->'member_ids'=r.request->'member_ids' AND z.result->>'cohort_fingerprint'=r.request->>'cohort_fingerprint'
 AND z.result->'quantity'=r.request->'quantity' AND z.result->>'remaining_quantity'='0'
 AND m.operator_id=z.operator_id AND m.platform='wms' AND m.triggered_by='problem_bin' AND z.result->>'variant_id'=m.lasyncro_variant_id::text
 AND ((z.request->>'action'='release' AND m.reference_type='problem_bin_registration_release' AND m.movement_type='location_transfer'
   AND ((m.location_code=r.result->>'problem_bin_location' AND m.quantity_delta=-(z.request->>'quantity')::integer AND m.lasyncro_inventory_movement_id::text=z.result->'movement_ids'->>0)
    OR (m.location_code=z.result->>'destination_location' AND m.quantity_delta=(z.request->>'quantity')::integer AND m.lasyncro_inventory_movement_id::text=z.result->'movement_ids'->>1)))
  OR (z.request->>'action'='write_off' AND m.reference_type='problem_bin_registration_write_off' AND m.movement_type='damage'
   AND m.location_code=r.result->>'problem_bin_location' AND m.quantity_delta=-(z.request->>'quantity')::integer AND m.lasyncro_inventory_movement_id::text=z.result->'movement_ids'->>0));
GRANT SELECT ON problem_bin_cohort_custody_legs TO sf_app;
CREATE FUNCTION assert_problem_bin_cohort_destination(s integer,v uuid,d text,before_q integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE units bigint;ledger bigint;
BEGIN
 IF s IS DISTINCT FROM current_setting('app.current_tenant')::integer OR before_q<0 THEN RAISE EXCEPTION 'PROBLEM_BIN_DESTINATION_UNPROVEN'; END IF;
 SELECT count(*) INTO units FROM inventory_units WHERE shop_id=s AND lasyncro_variant_id=v AND current_location_code=d;
 SELECT COALESCE(sum(quantity_delta),0) INTO ledger FROM inventory_movements WHERE shop_id=s AND lasyncro_variant_id=v AND location_code=d AND problem_bin_physical_movement(movement_type::text,reference_type,triggered_by);
 IF units<>before_q OR ledger<>before_q
  OR EXISTS(SELECT 1 FROM inventory_units WHERE shop_id=s AND lasyncro_variant_id=v AND current_location_code=d AND (status::text<>'stowed' OR identity_unverified IS DISTINCT FROM false OR label_printed_at IS NOT NULL OR COALESCE(reprint_count,0)<>0 OR held_placed_at IS NOT NULL OR quarantined_from_location IS NOT NULL OR quarantined_from_status IS NOT NULL OR (receive_job_line_id IS NULL)=(recount_line_id IS NULL)))
  OR EXISTS(SELECT 1 FROM inventory_truth WHERE shop_id=s AND lasyncro_variant_id=v AND location_code=d AND (on_hand_quantity<>before_q OR available_quantity<>on_hand_quantity OR reserved_quantity<>0 OR committed_quantity<>0))
  OR EXISTS(SELECT 1 FROM inventory_movements WHERE shop_id=s AND lasyncro_variant_id=v AND location_code=d AND movement_type IN('reservation_hold','reservation_release') GROUP BY location_code HAVING sum(quantity_delta)<>0)
 THEN RAISE EXCEPTION 'PROBLEM_BIN_DESTINATION_MIXED'; END IF;
END $$;
CREATE OR REPLACE FUNCTION assert_problem_bin_cohort_backing(s integer,v uuid,b text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE q bigint; units bigint; lots bigint; ledger bigint;
BEGIN
 IF s IS DISTINCT FROM current_setting('app.current_tenant')::integer THEN RAISE EXCEPTION 'PROBLEM_BIN_TENANT_INVALID'; END IF;
 SELECT on_hand_quantity INTO q FROM inventory_truth WHERE shop_id=s AND lasyncro_variant_id=v AND location_code=b FOR UPDATE;q:=COALESCE(q,0);
 IF q<0 OR EXISTS(SELECT 1 FROM inventory_truth WHERE shop_id=s AND lasyncro_variant_id=v AND location_code=b AND (available_quantity<>on_hand_quantity OR reserved_quantity<>0 OR committed_quantity<>0)) THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_BACKING_INVALID'; END IF;
 SELECT count(*) INTO units FROM inventory_units WHERE shop_id=s AND lasyncro_variant_id=v AND current_location_code=b;
 SELECT COALESCE(sum(x.remaining_quantity),0) INTO lots FROM problem_bin_registration_balances x JOIN problem_bin_registration_operations r ON r.shop_id=x.shop_id AND r.operation_id=x.registration_id
  WHERE x.shop_id=s AND r.result->>'variant_id'=v::text AND r.result->>'problem_bin_location'=b AND r.request->>'representation'='whole_cohort';
 IF units<>q OR lots<>q OR EXISTS(SELECT 1 FROM inventory_units u WHERE u.shop_id=s AND u.lasyncro_variant_id=v AND u.current_location_code=b
  AND (u.status::text<>'quarantined' OR u.identity_unverified IS DISTINCT FROM false OR u.label_printed_at IS NOT NULL OR COALESCE(u.reprint_count,0)<>0 OR u.held_placed_at IS NOT NULL
   OR NOT EXISTS(SELECT 1 FROM problem_bin_registration_members m JOIN problem_bin_registration_operations r ON r.shop_id=m.shop_id AND r.operation_id=m.registration_id
    JOIN problem_bin_registration_balances x ON x.shop_id=m.shop_id AND x.registration_id=m.registration_id
    WHERE m.shop_id=u.shop_id AND m.unit_id=u.id AND m.lasyncro_unit_id=u.lasyncro_unit_id AND m.lasyncro_variant_id=u.lasyncro_variant_id AND r.result->>'problem_bin_location'=b AND x.remaining_quantity=x.original_quantity AND x.remaining_quantity>0)))
 THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_BACKING_MIXED'; END IF;
 SELECT COALESCE(sum(quantity_delta),0) INTO ledger FROM inventory_movements WHERE shop_id=s AND lasyncro_variant_id=v AND location_code=b AND problem_bin_physical_movement(movement_type::text,reference_type,triggered_by);
 IF ledger<>q OR EXISTS(SELECT 1 FROM inventory_movements m WHERE m.shop_id=s AND m.lasyncro_variant_id=v AND m.location_code=b AND problem_bin_physical_movement(m.movement_type::text,m.reference_type,m.triggered_by)
  AND NOT EXISTS(SELECT 1 FROM problem_bin_cohort_custody_legs x WHERE x.shop_id=m.shop_id AND x.movement_id=m.lasyncro_inventory_movement_id))
 THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_BACKING_UNEXPLAINED'; END IF;
END $$;
CREATE FUNCTION validate_problem_bin_cohort_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE g problem_bin_registration_operations%ROWTYPE; b problem_bin_registration_balances%ROWTYPE; q integer; v uuid; bin text; dest text; authority text; bin_q bigint; dest_q bigint; n bigint; lots bigint; node record; warehouse uuid;
BEGIN
 IF NEW.shop_id IS DISTINCT FROM current_setting('app.current_tenant')::integer OR current_setting('transaction_isolation')<>'read committed' OR NEW.recorded_txid<>txid_current() THEN RAISE EXCEPTION 'PROBLEM_BIN_CONTEXT_INVALID'; END IF;
 PERFORM pg_advisory_xact_lock(1305,NEW.shop_id); authority:=problem_center_authority(NEW.shop_id,NEW.operator_id);
 IF NEW.request->>'mode' IS DISTINCT FROM 'quantity' OR NEW.request->>'representation' IS DISTINCT FROM 'whole_cohort'
  OR NEW.request->>'operation_id' IS DISTINCT FROM NEW.operation_id::text OR NEW.request->>'registration_id' IS DISTINCT FROM NEW.registration_id::text
  OR jsonb_typeof(NEW.request->'quantity') IS DISTINCT FROM 'number' OR COALESCE(NEW.request->>'quantity','')!~'^[1-9][0-9]*$'
  OR jsonb_typeof(NEW.request->'expected_version') IS DISTINCT FROM 'number' OR COALESCE(NEW.request->>'expected_version','')!~'^(0|[1-9][0-9]*)$'
  OR NOT(jsonb_exists_all(NEW.request, ARRAY['operation_id','registration_id','mode','representation','variant_id','action','problem_bin_scan','product_scan','quantity','expected_version','member_ids','cohort_fingerprint']))
  OR (NEW.request-ARRAY['operation_id','registration_id','mode','representation','variant_id','action','problem_bin_scan','product_scan','quantity','expected_version','member_ids','cohort_fingerprint',CASE WHEN NEW.request->>'action'='release' THEN 'destination_scan' ELSE 'write_off_reason' END])<>'{}'::jsonb
  OR NEW.result->>'context' IS DISTINCT FROM 'problem_bin_registration_resolution' OR NEW.result->>'mode' IS DISTINCT FROM 'quantity' OR NEW.result->>'representation' IS DISTINCT FROM 'whole_cohort'
  OR NEW.result->>'operation_id' IS DISTINCT FROM NEW.operation_id::text OR NEW.result->>'registration_id' IS DISTINCT FROM NEW.registration_id::text
  OR NEW.result->>'authority' IS DISTINCT FROM authority OR NEW.result->'quantity' IS DISTINCT FROM NEW.request->'quantity'
  OR NEW.result->'expected_version' IS DISTINCT FROM NEW.request->'expected_version' OR jsonb_exists(NEW.result, 'lasyncro_unit_id')
  OR NEW.result->'member_ids' IS DISTINCT FROM NEW.request->'member_ids' OR NEW.result->>'cohort_fingerprint' IS DISTINCT FROM NEW.request->>'cohort_fingerprint'
 THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_SETTLEMENT_INVALID'; END IF;
 q:=(NEW.request->>'quantity')::integer; v:=(NEW.request->>'variant_id')::uuid;
 SELECT * INTO g FROM problem_bin_registration_operations WHERE shop_id=NEW.shop_id AND operation_id=NEW.registration_id;
 IF NOT FOUND OR g.lasyncro_unit_id IS NOT NULL OR g.request->>'representation' IS DISTINCT FROM 'whole_cohort' OR g.result->>'variant_id' IS DISTINCT FROM v::text
  OR NEW.result->>'variant_id' IS DISTINCT FROM v::text OR NEW.request->'member_ids' IS DISTINCT FROM g.request->'member_ids' OR NEW.request->>'cohort_fingerprint' IS DISTINCT FROM g.request->>'cohort_fingerprint' OR NEW.request->'quantity' IS DISTINCT FROM g.request->'quantity' THEN RAISE EXCEPTION 'PROBLEM_BIN_LOT_MISMATCH'; END IF;
 SELECT * INTO b FROM problem_bin_registration_balances WHERE shop_id=NEW.shop_id AND registration_id=NEW.registration_id FOR UPDATE;
 IF NOT FOUND OR (NEW.request->>'expected_version')::integer<>b.version OR b.version>=2147483647 THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_STALE'; END IF;
 IF q<=0 OR q<>b.remaining_quantity OR b.remaining_quantity<>b.original_quantity OR b.released_quantity<>0 OR b.written_off_quantity<>0 OR b.original_quantity::bigint<>b.remaining_quantity::bigint+b.released_quantity::bigint+b.written_off_quantity::bigint THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_OVERDRAW'; END IF;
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
  SELECT location_code,parent_location_code,active,warehouse_id,type,ARRAY[location_code]::text[] AS seen,false AS cycle FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code IN(bin,dest)
  UNION ALL SELECT p.location_code,p.parent_location_code,p.active,p.warehouse_id,p.type,c.seen||p.location_code::text,p.location_code=ANY(c.seen) FROM ancestors c JOIN warehouse_locations p ON p.shop_id=NEW.shop_id AND p.location_code=c.parent_location_code WHERE NOT c.cycle
 ) SELECT * FROM ancestors LOOP
  IF node.cycle OR NOT node.active OR node.warehouse_id IS DISTINCT FROM warehouse
   OR (node.parent_location_code IS NULL AND NOT EXISTS(SELECT 1 FROM warehouses WHERE shop_id=NEW.shop_id AND warehouse_id=warehouse AND active AND root_location_code=node.location_code AND node.type::text='warehouse'))
   OR (node.parent_location_code IS NOT NULL AND NOT EXISTS(SELECT 1 FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code=node.parent_location_code)) THEN RAISE EXCEPTION 'PROBLEM_BIN_HIERARCHY_UNPROVEN'; END IF;
 END LOOP;
 PERFORM 1 FROM stow_tasks WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND status IN('pending','in_progress') ORDER BY created_at,stow_task_id FOR UPDATE NOWAIT;
 IF FOUND THEN RAISE EXCEPTION 'PROBLEM_BIN_PROTECTED_OWNER'; END IF;
 PERFORM 1 FROM inventory_units WHERE shop_id=NEW.shop_id AND id IN(SELECT unit_id FROM problem_bin_registration_members WHERE shop_id=NEW.shop_id AND registration_id=NEW.registration_id) ORDER BY id FOR UPDATE;
 SELECT count(*) INTO n FROM problem_bin_registration_members m WHERE m.shop_id=NEW.shop_id AND m.registration_id=NEW.registration_id;
 IF n<>q OR (SELECT jsonb_agg(unit_id ORDER BY unit_id) FROM problem_bin_registration_members WHERE shop_id=NEW.shop_id AND registration_id=NEW.registration_id) IS DISTINCT FROM g.request->'member_ids'
  OR EXISTS(SELECT 1 FROM problem_bin_registration_members m LEFT JOIN inventory_units u ON u.shop_id=m.shop_id AND u.id=m.unit_id
   WHERE m.shop_id=NEW.shop_id AND m.registration_id=NEW.registration_id AND (u.id IS NULL OR u.lasyncro_unit_id IS DISTINCT FROM m.lasyncro_unit_id OR u.lasyncro_variant_id IS DISTINCT FROM m.lasyncro_variant_id OR m.lasyncro_variant_id<>v
    OR m.cohort_fingerprint IS DISTINCT FROM g.request->>'cohort_fingerprint' OR u.status::text IS DISTINCT FROM 'quarantined' OR u.current_location_code IS DISTINCT FROM bin
    OR u.quarantined_from_location IS DISTINCT FROM m.source_location OR u.quarantined_from_status::text IS DISTINCT FROM m.source_status
    OR u.receive_job_line_id IS DISTINCT FROM m.receive_job_line_id OR u.recount_line_id IS DISTINCT FROM m.recount_line_id
    OR u.identity_unverified IS DISTINCT FROM false OR u.label_printed_at IS NOT NULL OR COALESCE(u.reprint_count,0)<>0 OR u.held_placed_at IS NOT NULL)) THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_MEMBERSHIP_CHANGED'; END IF;
 PERFORM 1 FROM inventory_truth WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code IN(bin,dest) ORDER BY location_code FOR UPDATE;
 PERFORM 1 FROM variants WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v FOR UPDATE NOWAIT;
 IF NOT FOUND
  OR EXISTS(SELECT 1 FROM stow_tasks WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND status IN('pending','in_progress'))
  OR EXISTS(SELECT 1 FROM problem_center_tasks WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND status IN('open','investigating'))
  OR EXISTS(SELECT 1 FROM inventory_recount_lines l JOIN inventory_recount_tasks t ON t.shop_id=l.shop_id AND t.recount_task_id=l.recount_task_id WHERE l.shop_id=NEW.shop_id AND l.lasyncro_variant_id=v AND l.location_code IN(bin,dest) AND t.status IN('draft','dispatched','claimed','counting','manual_review'))
 THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_OWNER_UNPROVEN'; END IF;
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
 SELECT on_hand_quantity INTO bin_q FROM inventory_truth WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code=bin AND available_quantity=on_hand_quantity AND reserved_quantity=0 AND committed_quantity=0;
 SELECT COALESCE(sum(x.remaining_quantity),0) INTO lots FROM problem_bin_registration_balances x JOIN problem_bin_registration_operations r ON r.shop_id=x.shop_id AND r.operation_id=x.registration_id WHERE x.shop_id=NEW.shop_id AND r.result->>'variant_id'=v::text AND r.result->>'problem_bin_location'=bin AND r.request->>'representation'='whole_cohort';
 IF bin_q IS NULL OR bin_q<0 OR lots<>bin_q+q OR (SELECT count(*) FROM inventory_units WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND current_location_code=bin)<>lots OR NEW.result->>'problem_bin_quantity_before' IS DISTINCT FROM (bin_q+q)::text
  OR EXISTS(SELECT 1 FROM inventory_movements WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code=bin AND movement_type IN('reservation_hold','reservation_release') GROUP BY location_code HAVING sum(quantity_delta)<>0) THEN RAISE EXCEPTION 'PROBLEM_BIN_BACKING_UNEXPLAINED'; END IF;
 IF EXISTS(SELECT 1 FROM inventory_units u WHERE u.shop_id=NEW.shop_id AND u.lasyncro_variant_id=v AND u.current_location_code=bin
  AND (u.status::text<>'quarantined' OR u.identity_unverified IS DISTINCT FROM false OR u.label_printed_at IS NOT NULL OR COALESCE(u.reprint_count,0)<>0 OR u.held_placed_at IS NOT NULL OR NOT EXISTS(
   SELECT 1 FROM problem_bin_registration_members m JOIN problem_bin_registration_balances x ON x.shop_id=m.shop_id AND x.registration_id=m.registration_id
   JOIN problem_bin_registration_operations r ON r.shop_id=m.shop_id AND r.operation_id=m.registration_id
   WHERE m.shop_id=u.shop_id AND m.unit_id=u.id AND m.lasyncro_unit_id=u.lasyncro_unit_id AND m.lasyncro_variant_id=u.lasyncro_variant_id AND r.request->>'representation'='whole_cohort' AND r.result->>'problem_bin_location'=bin AND x.remaining_quantity=x.original_quantity AND x.remaining_quantity>0))) THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_BACKING_MIXED'; END IF;
 IF EXISTS(SELECT 1 FROM inventory_movements m WHERE m.shop_id=NEW.shop_id AND m.lasyncro_variant_id=v AND m.location_code=bin AND problem_bin_physical_movement(m.movement_type::text,m.reference_type,m.triggered_by)
  AND NOT(COALESCE(m.reference_id=NEW.operation_id,false) AND m.reference_type IN('problem_bin_registration_release','problem_bin_registration_write_off'))
  AND NOT EXISTS(SELECT 1 FROM problem_bin_cohort_custody_legs x WHERE x.shop_id=m.shop_id AND x.movement_id=m.lasyncro_inventory_movement_id)) THEN RAISE EXCEPTION 'PROBLEM_BIN_BACKING_UNEXPLAINED'; END IF;
 IF dest IS NOT NULL THEN
  SELECT on_hand_quantity INTO dest_q FROM inventory_truth WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND location_code=dest AND available_quantity=on_hand_quantity AND reserved_quantity=0 AND committed_quantity=0;
  IF dest_q IS NULL OR dest_q<q OR NEW.result->>'destination_quantity_before' IS DISTINCT FROM (dest_q-q)::text THEN RAISE EXCEPTION 'PROBLEM_BIN_DESTINATION_STOCK_UNPROVEN'; END IF;
  IF (SELECT count(*) FROM inventory_units WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND current_location_code=dest)<>dest_q-q
   OR EXISTS(SELECT 1 FROM inventory_units WHERE shop_id=NEW.shop_id AND lasyncro_variant_id=v AND current_location_code=dest AND (status::text<>'stowed' OR identity_unverified IS DISTINCT FROM false OR label_printed_at IS NOT NULL OR COALESCE(reprint_count,0)<>0 OR held_placed_at IS NOT NULL OR quarantined_from_location IS NOT NULL OR quarantined_from_status IS NOT NULL OR (receive_job_line_id IS NULL)=(recount_line_id IS NULL))) THEN RAISE EXCEPTION 'PROBLEM_BIN_DESTINATION_MIXED'; END IF;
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
CREATE TRIGGER problem_bin_cohort_settlement_validate BEFORE INSERT ON problem_bin_registration_resolutions
 FOR EACH ROW WHEN (NEW.request->>'representation'='whole_cohort') EXECUTE FUNCTION validate_problem_bin_cohort_settlement();

DO $$ DECLARE f text;needle text; BEGIN
 SELECT pg_get_functiondef('guard_problem_bin_registration_balance()'::regprocedure) INTO f;
 needle:='request->>''representation''=''aggregate_counted'' AND (request->>''expected_version'')::integer=OLD.version';
 IF length(f)-length(replace(f,needle,''))<>length(needle) THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_BALANCE_ANCHOR_CHANGED'; END IF;
 EXECUTE replace(f,needle,'request->>''representation'' IN(''aggregate_counted'',''whole_cohort'') AND (request->>''expected_version'')::integer=OLD.version');
END $$;
CREATE FUNCTION advance_problem_bin_cohort_settlement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q integer;n integer; BEGIN
 q:=(NEW.request->>'quantity')::integer;
 UPDATE inventory_units u SET status=CASE WHEN NEW.request->>'action'='release' THEN 'stowed' ELSE 'written_off' END::inventory_unit_lifecycle_status,
  current_location_code=NEW.result->>'destination_location',quarantined_from_location=NULL,quarantined_from_status=NULL,updated_at=clock_timestamp()
 FROM problem_bin_registration_members m WHERE m.shop_id=NEW.shop_id AND m.registration_id=NEW.registration_id AND u.shop_id=m.shop_id AND u.id=m.unit_id AND u.status::text='quarantined' AND u.current_location_code=NEW.result->>'problem_bin_location';
 GET DIAGNOSTICS n=ROW_COUNT;IF n<>q THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_CHANGED'; END IF;
 UPDATE problem_bin_registration_balances SET remaining_quantity=0,
  released_quantity=released_quantity+CASE WHEN NEW.request->>'action'='release' THEN q ELSE 0 END,
  written_off_quantity=written_off_quantity+CASE WHEN NEW.request->>'action'='write_off' THEN q ELSE 0 END,version=version+1
 WHERE shop_id=NEW.shop_id AND registration_id=NEW.registration_id AND version=(NEW.request->>'expected_version')::integer AND remaining_quantity=q AND original_quantity=q AND released_quantity=0 AND written_off_quantity=0;
 GET DIAGNOSTICS n=ROW_COUNT;IF n<>1 THEN RAISE EXCEPTION 'PROBLEM_BIN_BALANCE_STALE'; END IF;
 PERFORM assert_problem_bin_cohort_backing(NEW.shop_id,(NEW.request->>'variant_id')::uuid,NEW.result->>'problem_bin_location');
 IF NEW.result->>'destination_location' IS NOT NULL THEN
  PERFORM assert_problem_bin_cohort_destination(NEW.shop_id,(NEW.request->>'variant_id')::uuid,NEW.result->>'destination_location',((NEW.result->>'destination_quantity_before')::bigint+q)::integer);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER problem_bin_cohort_settlement_advance AFTER INSERT ON problem_bin_registration_resolutions
 FOR EACH ROW WHEN(NEW.request->>'representation'='whole_cohort') EXECUTE FUNCTION advance_problem_bin_cohort_settlement();

`);
}
export async function down(_knex: Knex): Promise<void> { throw new Error('PROBLEM_BIN_COHORT_FORWARD_ONLY'); }
