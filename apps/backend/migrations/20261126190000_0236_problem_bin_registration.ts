import type { Knex } from 'knex';
/** I1 forward schema; authoring only, no execution authorization. */
export async function up(knex: Knex): Promise<void> {
 await knex.raw(`
CREATE TABLE problem_center_access_grants (
 shop_id integer NOT NULL REFERENCES shops(id), grant_id uuid NOT NULL DEFAULT gen_random_uuid(), user_id integer NOT NULL REFERENCES users(id),
 granted_by integer NOT NULL REFERENCES users(id), granted_at timestamptz NOT NULL DEFAULT now(), revoked_by integer REFERENCES users(id), revoked_at timestamptz,
 PRIMARY KEY(shop_id,grant_id), CHECK((revoked_at IS NULL)=(revoked_by IS NULL))
);
CREATE UNIQUE INDEX problem_center_access_active ON problem_center_access_grants(shop_id,user_id) WHERE revoked_at IS NULL;
CREATE FUNCTION problem_center_authority(s integer,a integer,management_only boolean DEFAULT false) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text; BEGIN
 SELECT role::text INTO r FROM shop_memberships WHERE shop_id=s AND user_id=a AND revoked_at IS NULL FOR SHARE;
 IF r IN ('owner','admin') THEN RETURN 'management'; END IF;
 IF NOT management_only AND r='operator' THEN
  PERFORM 1 FROM problem_center_access_grants WHERE shop_id=s AND user_id=a AND revoked_at IS NULL FOR SHARE;
  IF FOUND THEN RETURN 'problem_center'; END IF;
 END IF;
 RAISE EXCEPTION 'PROBLEM_CENTER_ACCESS_FORBIDDEN';
END $$;
CREATE FUNCTION guard_problem_center_access_grant() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'PROBLEM_CENTER_GRANT_IMMUTABLE'; END IF;
 IF TG_OP='INSERT' THEN
  PERFORM problem_center_authority(NEW.shop_id,NEW.granted_by,true);
  PERFORM 1 FROM shop_memberships WHERE shop_id=NEW.shop_id AND user_id=NEW.user_id AND role::text='operator' AND revoked_at IS NULL FOR SHARE;
  IF NOT FOUND OR NEW.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'PROBLEM_CENTER_TARGET_INVALID'; END IF;
 ELSE
  IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL OR (to_jsonb(NEW)-'revoked_at'-'revoked_by') IS DISTINCT FROM (to_jsonb(OLD)-'revoked_at'-'revoked_by') THEN RAISE EXCEPTION 'PROBLEM_CENTER_GRANT_IMMUTABLE'; END IF;
  PERFORM problem_center_authority(NEW.shop_id,NEW.revoked_by,true);
 END IF;
 INSERT INTO operator_audit_log(shop_id,operator_id,action_type,entity_type,entity_id,metadata,occurred_at)
 VALUES(NEW.shop_id,CASE WHEN TG_OP='INSERT' THEN NEW.granted_by ELSE NEW.revoked_by END,
   CASE WHEN TG_OP='INSERT' THEN 'problem_solver_grant' ELSE 'problem_solver_revoke' END,
   'problem_solver_designation',NEW.user_id::text,jsonb_build_object('scope','problem_center','grant_id',NEW.grant_id),now());
 RETURN NEW;
END $$;
CREATE TRIGGER problem_center_access_guard BEFORE INSERT OR UPDATE OR DELETE ON problem_center_access_grants FOR EACH ROW EXECUTE FUNCTION guard_problem_center_access_grant();
CREATE TABLE problem_bin_registration_operations (
 shop_id integer NOT NULL REFERENCES shops(id), operation_id uuid NOT NULL, operator_id integer NOT NULL REFERENCES users(id), lasyncro_unit_id varchar(20) NOT NULL,
 request jsonb NOT NULL, result jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(shop_id,operation_id),
 CHECK(request->>'mode'='exact'), CHECK(result->>'quantity'='1'), CHECK(request->>'operation_id'=operation_id::text), CHECK(result->>'registration_id'=operation_id::text),
 CHECK(request->>'lasyncro_unit_id'=lasyncro_unit_id), CHECK(result->>'lasyncro_unit_id'=lasyncro_unit_id)
);
CREATE TABLE problem_bin_registration_resolutions (
 shop_id integer NOT NULL REFERENCES shops(id), operation_id uuid NOT NULL, registration_id uuid NOT NULL, operator_id integer NOT NULL REFERENCES users(id),
 request jsonb NOT NULL, result jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now(), recorded_txid bigint NOT NULL DEFAULT txid_current(),
 PRIMARY KEY(shop_id,operation_id), UNIQUE(shop_id,registration_id), FOREIGN KEY(shop_id,registration_id) REFERENCES problem_bin_registration_operations(shop_id,operation_id),
 CHECK(request->>'action' IN ('release','write_off')), CHECK(result->>'quantity'='1'), CHECK(result->>'remaining_quantity'='0'),
 CHECK(request->>'operation_id'=operation_id::text), CHECK(result->>'operation_id'=operation_id::text), CHECK(request->>'registration_id'=registration_id::text)
);
CREATE FUNCTION prevent_problem_bin_registration_mutation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'PROBLEM_BIN_REGISTRATION_RECEIPT_IMMUTABLE'; END $$;
CREATE FUNCTION validate_problem_bin_registration() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE u inventory_units%ROWTYPE; r problem_bin_registration_operations%ROWTYPE; a text; n integer;
BEGIN
 IF NEW.request->>'operation_id' IS DISTINCT FROM NEW.operation_id::text OR NEW.result->>'operation_id' IS DISTINCT FROM NEW.operation_id::text OR NEW.result->>'quantity' IS DISTINCT FROM '1' THEN RAISE EXCEPTION 'PROBLEM_BIN_RECEIPT_INVALID'; END IF;
 IF TG_TABLE_NAME='problem_bin_registration_operations' THEN
  IF NEW.request->>'mode' IS DISTINCT FROM 'exact' OR NEW.request->>'lasyncro_unit_id' IS DISTINCT FROM NEW.lasyncro_unit_id OR NEW.result->>'lasyncro_unit_id' IS DISTINCT FROM NEW.lasyncro_unit_id OR NEW.result->>'context' IS DISTINCT FROM 'problem_bin_registration' OR NEW.result->>'registration_id' IS DISTINCT FROM NEW.operation_id::text THEN RAISE EXCEPTION 'PROBLEM_BIN_RECEIPT_INVALID'; END IF;
  PERFORM 1 FROM shop_memberships WHERE shop_id=NEW.shop_id AND user_id=NEW.operator_id AND revoked_at IS NULL AND role::text IN ('owner','admin','operator') FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'PROBLEM_BIN_REGISTRATION_FORBIDDEN'; END IF;
  SELECT * INTO u FROM inventory_units WHERE shop_id=NEW.shop_id AND lasyncro_unit_id=NEW.lasyncro_unit_id FOR UPDATE;
  IF NOT FOUND OR u.status::text NOT IN ('received','stowed') OR u.identity_unverified IS DISTINCT FROM false OR u.label_printed_at IS NULL OR u.held_placed_at IS NOT NULL
   OR NEW.request->>'custody_version' IS DISTINCT FROM u.updated_at::text OR NEW.result->>'variant_id' IS DISTINCT FROM u.lasyncro_variant_id::text
   OR NEW.result->>'source_status' IS DISTINCT FROM u.status::text OR NEW.result->>'source_location' IS DISTINCT FROM COALESCE(u.current_location_code,'WH-'||NEW.shop_id||'-ROOT')
   OR NEW.result->>'problem_bin_location' IS DISTINCT FROM NEW.request->>'problem_bin_location'
   OR NOT (jsonb_exists_all(NEW.request, ARRAY['operation_id','mode','lasyncro_unit_id','problem_bin_location','custody_version']))
   OR (NEW.request - ARRAY['operation_id','mode','lasyncro_unit_id','problem_bin_location','custody_version'])<>'{}'::jsonb
  THEN RAISE EXCEPTION 'PROBLEM_BIN_REGISTRATION_INVALID'; END IF;
  IF EXISTS(SELECT 1 FROM problem_center_tasks WHERE shop_id=NEW.shop_id AND lasyncro_unit_id=NEW.lasyncro_unit_id AND status IN ('open','investigating'))
   OR EXISTS(SELECT 1 FROM pick_scan_unit_settlement WHERE shop_id=NEW.shop_id AND lasyncro_unit_id=NEW.lasyncro_unit_id AND released_at IS NULL) THEN RAISE EXCEPTION 'PROBLEM_BIN_PROTECTED_OWNER'; END IF;
  SELECT count(*) INTO n FROM inventory_movements WHERE shop_id=NEW.shop_id AND reference_type='problem_bin_registration' AND reference_id=NEW.operation_id AND lasyncro_variant_id=u.lasyncro_variant_id AND operator_id=NEW.operator_id AND movement_type='location_transfer'
   AND ((location_code=NEW.result->>'source_location' AND quantity_delta=-1) OR (location_code=NEW.result->>'problem_bin_location' AND quantity_delta=1));
  IF n<>2 THEN RAISE EXCEPTION 'PROBLEM_BIN_REGISTRATION_LEDGER_REQUIRED'; END IF;
 ELSE
  IF NEW.request->>'registration_id' IS DISTINCT FROM NEW.registration_id::text OR NEW.result->>'registration_id' IS DISTINCT FROM NEW.registration_id::text OR NEW.result->>'context' IS DISTINCT FROM 'problem_bin_registration_resolution' OR NEW.result->>'remaining_quantity' IS DISTINCT FROM '0' THEN RAISE EXCEPTION 'PROBLEM_BIN_RECEIPT_INVALID'; END IF;
  a:=problem_center_authority(NEW.shop_id,NEW.operator_id);
  SELECT * INTO r FROM problem_bin_registration_operations WHERE shop_id=NEW.shop_id AND operation_id=NEW.registration_id;
  SELECT * INTO u FROM inventory_units WHERE shop_id=NEW.shop_id AND lasyncro_unit_id=r.lasyncro_unit_id FOR UPDATE;
  IF NOT FOUND OR u.status::text<>'quarantined' OR u.current_location_code IS DISTINCT FROM r.result->>'problem_bin_location'
   OR NEW.result->>'authority' IS DISTINCT FROM a OR NEW.request->>'lasyncro_unit_id' IS DISTINCT FROM r.lasyncro_unit_id
   OR NEW.result->>'lasyncro_unit_id' IS DISTINCT FROM r.lasyncro_unit_id OR NEW.result->>'problem_bin_location' IS DISTINCT FROM u.current_location_code
   OR NEW.recorded_txid<>txid_current() THEN RAISE EXCEPTION 'PROBLEM_BIN_SETTLEMENT_INVALID'; END IF;
  IF NOT EXISTS (SELECT 1 FROM warehouse_locations w WHERE w.shop_id=NEW.shop_id AND w.location_code=u.current_location_code AND (w.location_code=NEW.request->>'problem_bin_scan' OR w.barcode=NEW.request->>'problem_bin_scan')) THEN RAISE EXCEPTION 'PROBLEM_BIN_SCAN_MISMATCH'; END IF;
  SELECT count(*) INTO n FROM inventory_movements WHERE shop_id=NEW.shop_id AND reference_id=NEW.operation_id AND lasyncro_variant_id=u.lasyncro_variant_id AND operator_id=NEW.operator_id
    AND ((NEW.request->>'action'='release' AND reference_type='problem_bin_registration_release' AND movement_type='location_transfer'
      AND ((quantity_delta=-1 AND location_code=u.current_location_code) OR (quantity_delta=1 AND location_code=NEW.result->>'destination_location')))
    OR (NEW.request->>'action'='write_off' AND reference_type='problem_bin_registration_write_off' AND movement_type='damage' AND quantity_delta=-1 AND location_code=u.current_location_code));
  IF n <> (CASE WHEN NEW.request->>'action'='release' THEN 2 ELSE 1 END) THEN RAISE EXCEPTION 'PROBLEM_BIN_SETTLEMENT_LEDGER_REQUIRED'; END IF;
  IF NEW.request->>'action'='release' THEN
   IF NEW.result->>'outcome' IS DISTINCT FROM 'released' OR NEW.result->>'destination_location' IS NULL OR NOT EXISTS (SELECT 1 FROM warehouse_locations d JOIN warehouse_locations b ON b.shop_id=d.shop_id AND b.location_code=u.current_location_code WHERE d.shop_id=NEW.shop_id AND d.location_code=NEW.result->>'destination_location' AND d.active AND d.type::text='bin' AND d.zone_type::text IN ('pick','storage') AND d.warehouse_id=b.warehouse_id AND (d.location_code=NEW.request->>'destination_scan' OR d.barcode=NEW.request->>'destination_scan')) THEN RAISE EXCEPTION 'PROBLEM_BIN_SETTLEMENT_INVALID'; END IF;
  ELSE
   IF NEW.result->>'outcome' IS DISTINCT FROM 'written_off' OR NEW.result->>'destination_location' IS NOT NULL OR COALESCE(NEW.request->>'write_off_reason','') NOT IN ('damaged','defective') THEN RAISE EXCEPTION 'PROBLEM_BIN_SETTLEMENT_INVALID'; END IF;
  END IF;
 END IF; RETURN NEW;
END $$;
ALTER TABLE problem_center_access_grants ENABLE ROW LEVEL SECURITY; ALTER TABLE problem_center_access_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY problem_center_access_grants_tenant ON problem_center_access_grants USING(shop_id=current_setting('app.current_tenant')::int) WITH CHECK(shop_id=current_setting('app.current_tenant')::int);
REVOKE ALL ON problem_center_access_grants FROM sf_app; GRANT SELECT,INSERT,UPDATE ON problem_center_access_grants TO sf_app;
ALTER TABLE problem_bin_registration_operations ENABLE ROW LEVEL SECURITY; ALTER TABLE problem_bin_registration_operations FORCE ROW LEVEL SECURITY;
CREATE POLICY problem_bin_registration_operations_tenant ON problem_bin_registration_operations USING(shop_id=current_setting('app.current_tenant')::int) WITH CHECK(shop_id=current_setting('app.current_tenant')::int);
REVOKE ALL ON problem_bin_registration_operations FROM sf_app; GRANT SELECT,INSERT ON problem_bin_registration_operations TO sf_app;
CREATE TRIGGER problem_bin_registration_operations_immutable BEFORE UPDATE OR DELETE ON problem_bin_registration_operations FOR EACH ROW EXECUTE FUNCTION prevent_problem_bin_registration_mutation();
CREATE TRIGGER problem_bin_registration_operations_validate BEFORE INSERT ON problem_bin_registration_operations FOR EACH ROW EXECUTE FUNCTION validate_problem_bin_registration();
ALTER TABLE problem_bin_registration_resolutions ENABLE ROW LEVEL SECURITY; ALTER TABLE problem_bin_registration_resolutions FORCE ROW LEVEL SECURITY;
CREATE POLICY problem_bin_registration_resolutions_tenant ON problem_bin_registration_resolutions USING(shop_id=current_setting('app.current_tenant')::int) WITH CHECK(shop_id=current_setting('app.current_tenant')::int);
REVOKE ALL ON problem_bin_registration_resolutions FROM sf_app; GRANT SELECT,INSERT ON problem_bin_registration_resolutions TO sf_app;
CREATE TRIGGER problem_bin_registration_resolutions_immutable BEFORE UPDATE OR DELETE ON problem_bin_registration_resolutions FOR EACH ROW EXECUTE FUNCTION prevent_problem_bin_registration_mutation();
CREATE TRIGGER problem_bin_registration_resolutions_validate BEFORE INSERT ON problem_bin_registration_resolutions FOR EACH ROW EXECUTE FUNCTION validate_problem_bin_registration();
DO $$ DECLARE c record; BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='problem_bin_resolution_events'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%authority%' LOOP
 EXECUTE format('ALTER TABLE problem_bin_resolution_events DROP CONSTRAINT %I',c.conname); END LOOP;
END $$;
ALTER TABLE problem_bin_resolution_events ADD CONSTRAINT problem_bin_resolution_authority_v2 CHECK(authority IN ('management','problem_solver','problem_center'));
    CREATE OR REPLACE FUNCTION validate_problem_bin_resolution_event() RETURNS trigger AS $$
    DECLARE
      custody_reason varchar(20);
    BEGIN
      IF NEW.authority IS DISTINCT FROM problem_center_authority(NEW.shop_id,NEW.operator_id) THEN RAISE EXCEPTION 'PROBLEM_CENTER_ACCESS_FORBIDDEN'; END IF;
      IF NOT EXISTS (
        SELECT 1 FROM problem_center_tasks t
          JOIN inventory_units u ON u.shop_id = t.shop_id AND u.lasyncro_unit_id = t.lasyncro_unit_id
         WHERE t.shop_id = NEW.shop_id AND t.problem_task_id = NEW.problem_task_id
           AND t.source::text = 'warehouse' AND t.exception_type = 'quarantined_unit'
           AND t.status IN ('open', 'investigating')
           AND t.lasyncro_unit_id = NEW.lasyncro_unit_id
           AND t.problem_bin_location = NEW.problem_bin_location
           AND u.status::text = 'quarantined'
           AND u.current_location_code = NEW.problem_bin_location) THEN
        RAISE EXCEPTION 'PROBLEM_BIN_RESOLUTION_INVALID: % is not an open quarantine of % in %',
          NEW.problem_task_id, NEW.lasyncro_unit_id, NEW.problem_bin_location USING ERRCODE = 'P0001';
      END IF;
      SELECT e.quarantine_reason INTO custody_reason FROM problem_bin_custody_events e
       WHERE e.shop_id = NEW.shop_id AND e.problem_task_id = NEW.problem_task_id
         AND e.lasyncro_unit_id = NEW.lasyncro_unit_id AND e.problem_bin_location = NEW.problem_bin_location;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'PROBLEM_BIN_RESOLUTION_INVALID: % has no custody event', NEW.problem_task_id
          USING ERRCODE = 'P0001';
      END IF;
      IF NEW.authority = 'problem_solver' AND (
           custody_reason IS DISTINCT FROM 'routine'
           OR NOT EXISTS (
             SELECT 1 FROM problem_solver_designations d
               JOIN shop_memberships m ON m.shop_id = d.shop_id AND m.user_id = d.user_id
              WHERE d.shop_id = NEW.shop_id AND d.user_id = NEW.operator_id AND d.revoked_at IS NULL
                AND m.revoked_at IS NULL AND m.role::text = 'operator')) THEN
        RAISE EXCEPTION 'PROBLEM_BIN_RESOLUTION_UNAUTHORIZED: % is not a designated problem solver for a routine unit',
          NEW.operator_id USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END; $$ LANGUAGE plpgsql;
    CREATE OR REPLACE FUNCTION guard_problem_bin_unit_custody() RETURNS trigger AS $$
    BEGIN
      IF session_user <> 'sf_app' THEN
        RETURN NEW;
      END IF;
      IF (OLD.status::text='quarantined' OR NEW.status::text='quarantined') AND (NEW.shop_id IS DISTINCT FROM OLD.shop_id OR NEW.lasyncro_unit_id IS DISTINCT FROM OLD.lasyncro_unit_id OR NEW.lasyncro_variant_id IS DISTINCT FROM OLD.lasyncro_variant_id) THEN RAISE EXCEPTION 'PROBLEM_BIN_UNIT_IDENTITY_IMMUTABLE'; END IF;
      IF NEW.status::text='quarantined' AND OLD.status::text IN ('received','stowed')
        AND NEW.quarantined_from_status::text=OLD.status::text AND EXISTS (
          SELECT 1 FROM problem_bin_registration_operations r WHERE r.shop_id=OLD.shop_id AND r.lasyncro_unit_id=OLD.lasyncro_unit_id
            AND r.request->>'custody_version'=OLD.updated_at::text
            AND r.result->>'source_location'=NEW.quarantined_from_location
            AND r.result->>'problem_bin_location'=NEW.current_location_code
            AND NOT EXISTS(SELECT 1 FROM problem_bin_registration_resolutions x WHERE x.shop_id=r.shop_id AND x.registration_id=r.operation_id)) THEN RETURN NEW; END IF;
      IF OLD.status::text='quarantined' AND NEW.quarantined_from_location IS NULL AND NEW.quarantined_from_status IS NULL
        AND EXISTS (SELECT 1 FROM problem_bin_registration_resolutions x JOIN problem_bin_registration_operations r ON r.shop_id=x.shop_id AND r.operation_id=x.registration_id
          WHERE x.shop_id=OLD.shop_id AND r.lasyncro_unit_id=OLD.lasyncro_unit_id AND x.recorded_txid=txid_current()
            AND r.result->>'problem_bin_location'=OLD.current_location_code
            AND ((x.result->>'outcome'='released' AND NEW.status::text='stowed' AND NEW.current_location_code=x.result->>'destination_location')
              OR (x.result->>'outcome'='written_off' AND NEW.status::text='written_off' AND NEW.current_location_code IS NULL))) THEN RETURN NEW; END IF;
      IF OLD.status::text = 'quarantined' THEN
        IF NEW.status IS NOT DISTINCT FROM OLD.status
           AND NEW.current_location_code IS NOT DISTINCT FROM OLD.current_location_code
           AND NEW.quarantined_from_location IS NOT DISTINCT FROM OLD.quarantined_from_location
           AND NEW.quarantined_from_status IS NOT DISTINCT FROM OLD.quarantined_from_status THEN
          RETURN NEW;
        END IF;
        IF NEW.quarantined_from_location IS NULL AND NEW.quarantined_from_status IS NULL
           AND EXISTS (
             SELECT 1 FROM problem_bin_resolution_events r
               JOIN problem_center_tasks t
                 ON t.shop_id = r.shop_id AND t.problem_task_id = r.problem_task_id
              WHERE r.shop_id = OLD.shop_id AND r.lasyncro_unit_id = OLD.lasyncro_unit_id
                AND r.problem_bin_location = OLD.current_location_code
                AND t.status IN ('open', 'investigating')
                AND ((r.outcome = 'released' AND NEW.status::text = 'stowed'
                      AND NEW.current_location_code = r.destination_location)
                  OR (r.outcome = 'written_off' AND NEW.status::text = 'written_off'
                      AND NEW.current_location_code IS NULL))) THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'PROBLEM_BIN_CUSTODY_IMMUTABLE: % custody cannot change without its resolution event', OLD.lasyncro_unit_id
          USING ERRCODE = 'P0001';
      END IF;
      IF NEW.status::text = 'quarantined' THEN
        IF NEW.quarantined_from_status::text IS DISTINCT FROM OLD.status::text
           OR NOT EXISTS (
             SELECT 1 FROM problem_bin_custody_events e
               JOIN problem_center_tasks t
                 ON t.shop_id = e.shop_id AND t.problem_task_id = e.problem_task_id
              WHERE e.shop_id = OLD.shop_id AND e.lasyncro_unit_id = OLD.lasyncro_unit_id
                AND e.problem_bin_location = NEW.current_location_code
                AND e.source_location = NEW.quarantined_from_location
                AND e.source_status = OLD.status::text
                AND t.lasyncro_unit_id = OLD.lasyncro_unit_id
                AND t.status IN ('open', 'investigating')) THEN
          RAISE EXCEPTION 'PROBLEM_BIN_CUSTODY_EVENT_REQUIRED: % has no matching custody event', OLD.lasyncro_unit_id
            USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END IF;
      IF NEW.quarantined_from_location IS DISTINCT FROM OLD.quarantined_from_location
         OR NEW.quarantined_from_status IS DISTINCT FROM OLD.quarantined_from_status THEN
        RAISE EXCEPTION 'PROBLEM_BIN_CUSTODY_EVENT_REQUIRED: % origin is set only on quarantine', OLD.lasyncro_unit_id
          USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END; $$ LANGUAGE plpgsql;

`);
}
export async function down(_knex: Knex): Promise<void> { throw new Error('PROBLEM_BIN_REGISTRATION_FORWARD_ONLY'); }
