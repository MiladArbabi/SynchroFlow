import { createHash } from 'node:crypto';
import type { Knex } from 'knex';

// Forward correction for the confirmed registration and aggregate-settlement SQL defects.
// Historical migrations/checksums, trigger bindings and authority stay intact.
export const config = { transaction: true };

const expectedBodies: Record<string, readonly string[]> = {
  validate_problem_bin_aggregate_settlement: ['63ad00f37302b737a2430dbe9cef6aec43127828a4c144d845b705e9eb008d1a', '16adaedd3a532062aa6e7966f036bec007308641511beddadfcfcf5c968dfd51'],
  validate_problem_bin_aggregate_registration: ['cc38a41e46502224c7d76f9faee568942a4dc940ddc017295a217f06b76a05f1', '6da99da79bf1fd2e35b271c2fb115eb860befa5e600d422aa3aec2db4c339a8b'],
  validate_problem_bin_cohort_registration: ['065b5c45e906499d537fa5ddbafb0db57bb53bf89675e399ed8d9ebe072c7eb2', 'cde3887ac21972ee105c4134844cef8ac92e4fc2c48f53ae1043824273f2c69a'],
};

export async function up(knex: Knex): Promise<void> {
  const installed = await knex.raw(`
    SELECT p.proname, p.prosrc
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.pronargs = 0
      AND p.proname IN ('validate_problem_bin_aggregate_registration',
                        'validate_problem_bin_cohort_registration',
                        'validate_problem_bin_aggregate_settlement')
    ORDER BY p.proname
  `);
  if (installed.rows.length !== 3 || installed.rows.some(
    (row: { proname: string; prosrc: string }) => !expectedBodies[row.proname]?.includes(
      createHash('sha256').update(row.prosrc).digest('hex')
    )
  )) throw new Error('PROBLEM_BIN_REGISTRATION_SQL_REPAIR_PRECONDITION_FAILED');

  await knex.raw(String.raw`
CREATE OR REPLACE FUNCTION public.validate_problem_bin_aggregate_registration()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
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
  SELECT location_code,parent_location_code,active,warehouse_id,type,ARRAY[location_code]::text[] AS seen,false AS cycle FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code IN(src,bin)
  UNION ALL SELECT p.location_code,p.parent_location_code,p.active,p.warehouse_id,p.type,c.seen||p.location_code::text,p.location_code=ANY(c.seen)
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
END $function$;

CREATE OR REPLACE FUNCTION public.validate_problem_bin_cohort_registration()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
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
  OR EXISTS(SELECT 1 FROM inventory_units stored_unit WHERE stored_unit.shop_id=NEW.shop_id AND stored_unit.lasyncro_variant_id=v AND stored_unit.current_location_code=bin AND (stored_unit.status::text<>'quarantined' OR stored_unit.label_printed_at IS NOT NULL OR stored_unit.identity_unverified IS DISTINCT FROM false OR NOT EXISTS(SELECT 1 FROM problem_bin_registration_members m JOIN problem_bin_registration_balances x ON x.shop_id=m.shop_id AND x.registration_id=m.registration_id WHERE m.shop_id=stored_unit.shop_id AND m.unit_id=stored_unit.id AND x.remaining_quantity>0))) THEN RAISE EXCEPTION 'PROBLEM_BIN_COHORT_BACKING_MIXED'; END IF;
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
END $function$;
CREATE OR REPLACE FUNCTION public.validate_problem_bin_aggregate_settlement()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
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
  SELECT location_code,parent_location_code,active,warehouse_id,type,ARRAY[location_code]::text[] AS seen,false AS cycle FROM warehouse_locations WHERE shop_id=NEW.shop_id AND location_code IN(bin,dest)
  UNION ALL SELECT p.location_code,p.parent_location_code,p.active,p.warehouse_id,p.type,c.seen||p.location_code::text,p.location_code=ANY(c.seen) FROM ancestors c JOIN warehouse_locations p ON p.shop_id=NEW.shop_id AND p.location_code=c.parent_location_code WHERE NOT c.cycle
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
END $function$;
`);
}

export async function down(_knex: Knex): Promise<void> {
  throw new Error('PROBLEM_BIN_REGISTRATION_SQL_REPAIR_FORWARD_ONLY');
}
