import type { Knex } from 'knex';
import { assertSecurityPostconditions as assert0277SecurityPostconditions } from './20270101120000_0277_shopify_credential_rejection_health.js';

/**
 * GH-1076 Release A.1 — historical shop erasure, late genuine requests, retained identity.
 *
 * 1. Three shops uninstalled before the privacy pipeline existed, so no shop/redact was ever
 *    recorded. Only authorize_historical_shop_erasure(), run by the founder with migration
 *    credentials, may record an openly operator-authorized case for them. The existing worker and
 *    bounded executor do the deletion; this function never deletes anything.
 * 2. A later request for an already erased period hit the erasure row's primary key, exhausted
 *    its retries and then held every reinstall. It now settles on the recorded erasure, and so does
 *    every other open erasure request of exactly that installation period.
 * 3. Erasure kept the workspace name, a notification address and an error text. One bounded
 *    definer helper (PRIVACY-HELPERS-01, fifth helper) clears them with the erasure.
 *
 * The certified gate, executor and completion functions keep their text: this migration only
 * inserts marked blocks, and DOWN removes exactly those blocks.
 */
export const config = { transaction: true };

const GATE = 'public.privacy_request_in_current_epoch(public.shopify_privacy_requests)';
const EXECUTOR = 'public.execute_shopify_shop_redaction(uuid)';
const COMPLETION = 'public.complete_shopify_privacy_request(integer,uuid,text,jsonb)';
const AUTHORIZE = 'public.authorize_historical_shop_erasure(integer,integer,text,jsonb,boolean)';
const TARGET = 'public.privacy_historical_erasure_target(integer)';
const HELPER = 'public.privacy_reset_erased_identity(integer,integer,bigint)';
const CASE_GUARD = 'public.historical_privacy_case_guard()';

/**
 * Uninstalls from this instant on belong to the recorded pipeline. Deployment evidence: Fly Deploy
 * run 49111925140 applied 0265-0267 at 13:38:10-13:44:16 UTC on 2026-12-13 and started replacing
 * the runtime at 13:44:17 UTC, so no earlier uninstall period can have been open at that time.
 */
const CUTOFF = "timestamptz '2026-12-13 00:00:00+00'";

const TARGET_BODY = ' SELECT p_shop IN (14, 15, 24) ';
/** Exported so a disposable test can restore the shipped allowlist after using synthetic tenants. */
export const HISTORICAL_TARGET_SQL = `
    CREATE OR REPLACE FUNCTION public.privacy_historical_erasure_target(p_shop integer) RETURNS boolean
    LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public AS $$${TARGET_BODY}$$;`;

/** Outcomes that stop a request without proving it belongs to another period. */
const STOPPED = "'PRIVACY_RETRY_EXHAUSTED','PRIVACY_DEADLINE_EXCEEDED','SHOP_ERASURE_RESIDUAL','SHOP_AUTHORITY_NOT_FENCED'";
const MAX_ATTEMPTS = 5;

/**
 * One authorization covers one bounded execution. Only the founder (the table owner, through
 * authorize_historical_shop_erasure and complete_shopify_privacy_request) may create, restart or
 * finish a case. Everyone else may only move a running case forward: claim the next attempt, record
 * a failure, stop it, or - the executor alone - settle it on an erasure this database has recorded.
 * Every column not named here is immutable, including ones added later.
 */
const CASE_GUARD_BODY = `
    DECLARE
      progress constant text[] := ARRAY['status','error_code','attempt_count','next_attempt_at','lease_expires_at',
        'db_redacted_at','updated_at','escalation_notice_attempts','escalation_notice_next_at',
        'escalation_notice_lease_until','escalation_notified_at','escalation_notice_error'];
      executor constant boolean := current_user = 'sf_privacy_executor';
      active boolean;
    BEGIN
      IF NEW.historical_case_id IS NULL AND (TG_OP = 'INSERT' OR OLD.historical_case_id IS NULL) THEN RETURN NEW; END IF;
      IF current_user = (SELECT pg_catalog.pg_get_userbyid(c.relowner) FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID) THEN
        RETURN NEW;
      END IF;
      IF TG_OP = 'UPDATE' AND to_jsonb(NEW) - progress = to_jsonb(OLD) - progress THEN
        active := OLD.status IN ('PENDING','PROCESSING','FAILED');
        IF (NEW.status, NEW.error_code, NEW.attempt_count, NEW.db_redacted_at)
          IS NOT DISTINCT FROM (OLD.status, OLD.error_code, OLD.attempt_count, OLD.db_redacted_at) THEN
          RETURN NEW;
        ELSIF active AND NEW.status = 'PROCESSING' AND NEW.db_redacted_at IS NULL
          AND NEW.attempt_count = OLD.attempt_count + 1 AND NEW.attempt_count <= ${MAX_ATTEMPTS} THEN
          RETURN NEW;
        ELSIF NEW.attempt_count = OLD.attempt_count AND active AND NEW.db_redacted_at IS NULL
          AND ((OLD.status = 'PROCESSING' AND NEW.status = 'FAILED')
            OR (NEW.status = 'ESCALATED' AND (NEW.error_code IN ('PRIVACY_RETRY_EXHAUSTED','PRIVACY_DEADLINE_EXCEEDED')
              OR (executor AND NEW.error_code IN
                ('PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS','SHOP_AUTHORITY_NOT_FENCED','SHOP_ERASURE_RESIDUAL'))))) THEN
          RETURN NEW;
        ELSIF executor AND NEW.attempt_count = OLD.attempt_count AND OLD.db_redacted_at IS NULL
          AND (active OR (OLD.status = 'ESCALATED' AND OLD.error_code IN (${STOPPED})))
          AND EXISTS (SELECT 1 FROM public.shopify_privacy_shop_erasures e
            WHERE e.shop_id = NEW.shop_id AND e.installation_id = NEW.installation_id
              AND e.installation_epoch = NEW.installation_epoch AND e.erased_at = NEW.db_redacted_at
              AND CASE WHEN e.request_id = NEW.id
                THEN NEW.status = 'ESCALATED' AND NEW.error_code = 'EXTERNAL_ERASURE_OUTSTANDING'
                ELSE (NEW.status = 'ESCALATED' AND NEW.error_code = 'ERASURE_ALREADY_RECORDED')
                  OR (NEW.status = 'COMPLETED' AND NEW.error_code IS NULL AND EXISTS (
                    SELECT 1 FROM public.shopify_privacy_requests o WHERE o.id = e.request_id
                      AND o.shop_id = NEW.shop_id AND o.status = 'COMPLETED')) END) THEN
          RETURN NEW;
        END IF;
      END IF;
      RAISE EXCEPTION 'PRIVACY_HISTORICAL_CASE_FORBIDDEN';
    END `;

/**
 * Settles every other open erasure request of one exactly identified, already erased installation
 * period. A shop erasure removes everything a customers/redact covers, and its completion evidence
 * is a superset, so those requests close with it. Never touched: another or unknown period,
 * PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS, and customers/data_request (an export is not an erasure).
 */
const settleErasedPeriod = (at: { shop: string; installation: string; epoch: string; original: string;
  erasedAt: string; closed: string }) => `
      UPDATE public.shopify_privacy_requests d SET
        status = CASE WHEN ${at.closed} THEN 'COMPLETED' ELSE 'ESCALATED' END,
        error_code = CASE WHEN ${at.closed} THEN NULL ELSE 'ERASURE_ALREADY_RECORDED' END,
        db_redacted_at = COALESCE(d.db_redacted_at, ${at.erasedAt}), lease_expires_at = NULL, updated_at = now()
        WHERE d.shop_id = ${at.shop} AND d.installation_id = ${at.installation} AND d.installation_epoch = ${at.epoch}
          AND d.id <> ${at.original} AND d.topic IN ('shop/redact','customers/redact')
          AND (d.status IN ('PENDING','PROCESSING','FAILED') OR (d.status = 'ESCALATED'
            AND (d.error_code IN ('ERASURE_ALREADY_RECORDED',${STOPPED})
              OR (d.topic = 'customers/redact' AND d.error_code IN ('EXTERNAL_ERASURE_OUTSTANDING','CUSTOMER_ID_UNRESOLVED')))));`;

/**
 * Fifth PRIVACY-HELPERS-01 helper. Writes three columns of one shop, and only while that exact
 * installation period is erased, still uninstalled and credential-fenced. A reinstall starts a
 * newer period, so a reinstalled workspace never matches.
 */
const HELPER_BODY = `
    DECLARE domain text;
    BEGIN
      IF NULLIF(current_setting('app.current_tenant', true), '')::integer IS DISTINCT FROM p_shop THEN RETURN false; END IF;
      SELECT i.shop_domain INTO domain FROM public.shopify_app_installations i
        WHERE i.id = p_installation AND i.shop_id = p_shop AND i.uninstalled_at IS NOT NULL;
      IF domain IS NULL
        OR NOT EXISTS (SELECT 1 FROM public.shopify_privacy_shop_erasures e WHERE e.shop_id = p_shop
          AND e.installation_id = p_installation AND e.installation_epoch = p_epoch)
        OR public.privacy_installation_epoch(p_shop, p_installation) IS DISTINCT FROM p_epoch
        OR public.privacy_shop_credentials_fenced(p_shop) IS DISTINCT FROM true THEN
        RETURN false;
      END IF;
      UPDATE public.shops SET name = domain WHERE id = p_shop AND name IS DISTINCT FROM domain;
      UPDATE public.integrations SET sync_notify_email = NULL, sync_last_error = NULL
        WHERE shop_id = p_shop AND (sync_notify_email IS NOT NULL OR sync_last_error IS NOT NULL);
      RETURN true;
    END `;

/**
 * One-time repair for shops erased before this migration: settle the requests their erasure already
 * covers, and clear the identity the executor now clears. The migration runner holds ACCESS
 * EXCLUSIVE on shops, installations, credentials and integrations here, so no reinstall can
 * interleave; the helper re-checks period, uninstall, erasure and fencing per shop.
 */
export const ERASED_PERIOD_REPAIR_SQL = `
    DO $repair$
    DECLARE e record; tenant text := COALESCE(current_setting('app.current_tenant', true), '');
    BEGIN
      FOR e IN SELECT s.shop_id, s.installation_id, s.installation_epoch, s.request_id, s.erased_at, EXISTS (
          SELECT 1 FROM public.shopify_privacy_requests o WHERE o.id = s.request_id AND o.status = 'COMPLETED') AS closed
        FROM public.shopify_privacy_shop_erasures s ORDER BY s.shop_id, s.installation_id, s.installation_epoch LOOP
        PERFORM set_config('app.current_tenant', e.shop_id::text, true);${settleErasedPeriod({ shop: 'e.shop_id',
    installation: 'e.installation_id', epoch: 'e.installation_epoch', original: 'e.request_id', erasedAt: 'e.erased_at', closed: 'e.closed' })}
        PERFORM public.privacy_reset_erased_identity(e.shop_id, e.installation_id, e.installation_epoch);
      END LOOP;
      PERFORM set_config('app.current_tenant', tenant, true);
    END $repair$;`;

const REF = "'^[A-Za-z0-9][A-Za-z0-9._:/-]{2,119}$'";
const AUTHORIZE_BODY = `
    DECLARE
      keys constant text[] := ARRAY['case_id','owner_authorization_ref','partner_uninstalled_at','partner_history_ref',
        'partner_no_later_install','scope_review_ref','offsite_evidence_ref','erasure_register_ref','manifest_sha256'];
      item text; partner_at timestamptz; used public.historical_shop_erasure_authorizations%ROWTYPE;
      known public.shopify_privacy_requests%ROWTYPE; domain text; epoch bigint; marked timestamptz; target uuid;
    BEGIN
      IF p_shop IS NULL OR p_installation IS NULL OR p_execute IS NULL
        OR p_operator IS NULL OR p_operator !~ '^[A-Za-z0-9._-]{3,80}$' THEN
        RAISE EXCEPTION 'PRIVACY_HISTORICAL_SCOPE';
      END IF;
      IF NOT public.privacy_historical_erasure_target(p_shop) THEN RAISE EXCEPTION 'PRIVACY_HISTORICAL_TARGET'; END IF;

      IF p_case IS NULL OR jsonb_typeof(p_case) <> 'object'
        OR (SELECT count(*) FROM jsonb_object_keys(p_case)) <> cardinality(keys) THEN
        RAISE EXCEPTION 'PRIVACY_HISTORICAL_EVIDENCE';
      END IF;
      FOREACH item IN ARRAY keys LOOP
        IF item = 'partner_no_later_install' THEN
          IF p_case->item IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION 'PRIVACY_HISTORICAL_EVIDENCE'; END IF;
        ELSIF p_case->item IS NULL OR jsonb_typeof(p_case->item) <> 'string' OR p_case->>item !~ (CASE item
            WHEN 'manifest_sha256' THEN '^[0-9a-f]{64}$'
            WHEN 'case_id' THEN '^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$'
            WHEN 'partner_uninstalled_at' THEN '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{8,15}Z$'
            ELSE ${REF} END) THEN
          RAISE EXCEPTION 'PRIVACY_HISTORICAL_EVIDENCE';
        END IF;
      END LOOP;
      BEGIN
        partner_at := (p_case->>'partner_uninstalled_at')::timestamptz;
      EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'PRIVACY_HISTORICAL_EVIDENCE';
      END;

      PERFORM set_config('app.current_tenant', p_shop::text, true);
      IF p_execute THEN
        -- The canonical erasure order: credential rotation, tenant row, exclusive erasure lock.
        PERFORM pg_advisory_xact_lock(hashtext('shopify_admin_credential_rotation'), p_shop);
        PERFORM 1 FROM public.shops s WHERE s.id = p_shop FOR NO KEY UPDATE;
        PERFORM pg_advisory_xact_lock(hashtextextended('privacy_shop_erasure:' || p_shop::text, 1076));
      END IF;

      -- An identical repeat is a no-op; anything else that reuses evidence is refused.
      SELECT a.* INTO used FROM public.historical_shop_erasure_authorizations a
        WHERE a.owner_authorization_ref = p_case->>'owner_authorization_ref';
      IF FOUND THEN
        IF used.evidence = p_case AND used.operator_identity = p_operator AND EXISTS (
          SELECT 1 FROM public.shopify_privacy_requests r WHERE r.id = used.request_id
            AND r.shop_id = p_shop AND r.installation_id = p_installation) THEN
          RETURN 'ALREADY_AUTHORIZED';
        END IF;
        RAISE EXCEPTION 'PRIVACY_HISTORICAL_REUSED';
      END IF;
      IF EXISTS (SELECT 1 FROM public.historical_shop_erasure_authorizations a
        JOIN public.shopify_privacy_requests r ON r.id = a.request_id
        WHERE r.shop_id <> p_shop AND (a.case_id = p_case->>'case_id'
          OR a.evidence->>'manifest_sha256' = p_case->>'manifest_sha256')) THEN
        RAISE EXCEPTION 'PRIVACY_HISTORICAL_REUSED';
      END IF;

      SELECT i.shop_domain INTO domain FROM public.shopify_app_installations i
        WHERE i.id = p_installation AND i.shop_id = p_shop;
      IF NOT FOUND THEN RAISE EXCEPTION 'PRIVACY_HISTORICAL_INSTALLATION'; END IF;
      IF EXISTS (SELECT 1 FROM public.shopify_app_installations i WHERE i.shop_id = p_shop AND i.uninstalled_at IS NULL) THEN
        RAISE EXCEPTION 'PRIVACY_HISTORICAL_NOT_UNINSTALLED';
      END IF;
      IF public.privacy_shop_credentials_fenced(p_shop) IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'PRIVACY_HISTORICAL_NOT_FENCED';
      END IF;
      IF EXISTS (SELECT 1 FROM public.shopify_privacy_requests r WHERE r.shop_id = p_shop
        AND r.topic = 'shop/redact' AND r.historical_case_id IS NULL) THEN
        RAISE EXCEPTION 'PRIVACY_HISTORICAL_GENUINE_REQUEST';
      END IF;
      IF EXISTS (SELECT 1 FROM public.shopify_privacy_shop_erasures e WHERE e.shop_id = p_shop) THEN
        RAISE EXCEPTION 'PRIVACY_HISTORICAL_ALREADY_ERASED';
      END IF;
      epoch := public.privacy_installation_epoch(p_shop, p_installation);
      SELECT max(m.uninstalled_at) INTO marked FROM public.shopify_privacy_installation_markers m
        WHERE m.shop_id = p_shop AND m.installation_id = p_installation;
      IF epoch IS NULL OR marked IS NULL OR marked >= ${CUTOFF} THEN RAISE EXCEPTION 'PRIVACY_HISTORICAL_CUTOFF'; END IF;
      IF partner_at NOT BETWEEN marked - interval '5 minutes' AND marked + interval '5 minutes' THEN
        RAISE EXCEPTION 'PRIVACY_HISTORICAL_PARTNER_MISMATCH';
      END IF;

      SELECT r.* INTO known FROM public.shopify_privacy_requests r
        WHERE r.shop_id = p_shop AND r.historical_case_id IS NOT NULL ORDER BY r.created_at DESC LIMIT 1;
      IF FOUND THEN
        IF known.historical_case_id <> p_case->>'case_id' OR known.installation_id <> p_installation THEN
          RAISE EXCEPTION 'PRIVACY_HISTORICAL_CASE_EXISTS';
        ELSIF known.status IN ('PENDING','PROCESSING','FAILED') THEN
          RAISE EXCEPTION 'PRIVACY_HISTORICAL_CASE_ACTIVE';
        ELSIF known.status <> 'ESCALATED' OR known.installation_epoch IS DISTINCT FROM epoch
          -- Transient outcomes of the existing retry and escalation path. Every other outcome
          -- (a reinstall, live authority) is permanent ineligibility.
          OR known.error_code IS NULL OR known.error_code NOT IN
            ('PRIVACY_RETRY_EXHAUSTED','PRIVACY_DEADLINE_EXCEEDED','SHOP_ERASURE_RESIDUAL') THEN
          RAISE EXCEPTION 'PRIVACY_HISTORICAL_CASE_CLOSED';
        END IF;
        IF NOT p_execute THEN RETURN 'ELIGIBLE_REAUTHORIZATION'; END IF;
        target := known.id;
        UPDATE public.shopify_privacy_requests SET status = 'PENDING', error_code = NULL, attempt_count = 0,
          next_attempt_at = now(), deadline_at = now() + interval '48 hours', lease_expires_at = NULL,
          escalation_notice_attempts = 0, escalation_notice_next_at = NULL, escalation_notice_lease_until = NULL,
          escalation_notified_at = NULL, escalation_notice_error = NULL, updated_at = now()
          WHERE id = target AND shop_id = p_shop;
      ELSE
        IF NOT p_execute THEN RETURN 'ELIGIBLE'; END IF;
        INSERT INTO public.shopify_privacy_requests (shop_id, shop_domain, event_id, topic, installation_id,
          installation_epoch, status, historical_case_id)
          VALUES (p_shop, domain, 'historical:' || (p_case->>'case_id'), 'shop/redact', p_installation,
            epoch, 'PENDING', p_case->>'case_id') RETURNING id INTO target;
      END IF;
      -- The primary key decides between concurrent cases; the loser waits here and is refused.
      INSERT INTO public.historical_shop_erasure_manifests (manifest_sha256, case_id)
        VALUES (p_case->>'manifest_sha256', p_case->>'case_id') ON CONFLICT DO NOTHING;
      IF NOT EXISTS (SELECT 1 FROM public.historical_shop_erasure_manifests m
        WHERE m.manifest_sha256 = p_case->>'manifest_sha256' AND m.case_id = p_case->>'case_id') THEN
        RAISE EXCEPTION 'PRIVACY_HISTORICAL_REUSED';
      END IF;
      INSERT INTO public.historical_shop_erasure_authorizations
        (owner_authorization_ref, request_id, case_id, operator_identity, evidence)
        VALUES (p_case->>'owner_authorization_ref', target, p_case->>'case_id', p_operator, p_case);
      RETURN CASE WHEN known.id IS NULL THEN 'AUTHORIZED' ELSE 'REAUTHORIZED' END;
    END `;

const block = (sql: string) => `\n/* RELEASE_A1_BEGIN */${sql}/* RELEASE_A1_END */`;

/** A historical case carries no Shopify fields; its authority is the founder-only case field. */
const GATE_BLOCK = block(`
      IF r.historical_case_id IS NOT NULL THEN
        RETURN COALESCE(r.topic = 'shop/redact' AND r.created_at IS NOT NULL
          AND r.installation_epoch = public.privacy_installation_epoch(r.shop_id, r.installation_id)
          AND (SELECT max(m.uninstalled_at) FROM public.shopify_privacy_installation_markers m
            WHERE m.shop_id = r.shop_id AND m.installation_id = r.installation_id) < ${CUTOFF}, false);
      END IF;
      `);
/**
 * Before the gate, because the gate reads the start of a later period from events that the erasure
 * itself deleted. The recorded erasure is the authority here: it must be of exactly this request's
 * period, that period must still be the installation's current one, and no credential may be usable.
 * Anything else falls through to the unchanged gate. Nothing is deleted on this path.
 * A historical case past its deadline or attempts needs a new owner authorization, not a late run.
 */
const REPLAY_BLOCK = block(`
      PERFORM pg_advisory_xact_lock(hashtextextended('privacy_shop_erasure:' || tenant::text, 1076));
      DECLARE prior public.shopify_privacy_shop_erasures%ROWTYPE; closed boolean;
      BEGIN
        SELECT e.* INTO prior FROM public.shopify_privacy_shop_erasures e WHERE e.shop_id = tenant
          AND e.installation_id = receipt.installation_id AND e.installation_epoch = receipt.installation_epoch
          AND e.installation_epoch = public.privacy_installation_epoch(tenant, e.installation_id);
        IF FOUND AND public.privacy_shop_credentials_fenced(tenant) THEN
          closed := EXISTS (SELECT 1 FROM public.shopify_privacy_requests o
            WHERE o.id = prior.request_id AND o.shop_id = tenant AND o.status = 'COMPLETED');${settleErasedPeriod({
    shop: 'tenant', installation: 'prior.installation_id', epoch: 'prior.installation_epoch', original: 'prior.request_id',
    erasedAt: 'prior.erased_at', closed: 'closed' })}
          RETURN 'ALREADY_ERASED';
        END IF;
      END;
      IF receipt.historical_case_id IS NOT NULL AND (receipt.deadline_at <= now() OR receipt.attempt_count > ${MAX_ATTEMPTS}
        OR (receipt.status <> 'PROCESSING' AND receipt.attempt_count = ${MAX_ATTEMPTS})) THEN
        UPDATE public.shopify_privacy_requests SET status = 'ESCALATED', error_code = CASE WHEN receipt.deadline_at <= now()
            THEN 'PRIVACY_DEADLINE_EXCEEDED' ELSE 'PRIVACY_RETRY_EXHAUSTED' END, lease_expires_at = NULL, updated_at = now()
          WHERE id = p_request AND shop_id = tenant;
        RETURN 'ESCALATED_AUTHORIZATION_SPENT';
      END IF;
      `);
/** In the erasure's own transaction, right after its record is written. */
const ERASED_BLOCK = block(`
      IF public.privacy_reset_erased_identity(tenant, receipt.installation_id, receipt.installation_epoch)
        IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'PRIVACY_IDENTITY_RESET_REFUSED';
      END IF;${settleErasedPeriod({ shop: 'tenant', installation: 'receipt.installation_id', epoch: 'receipt.installation_epoch',
    original: 'receipt.id', erasedAt: 'now()', closed: 'false' })}
      `);
/** Serializes with the executor, so a request settling now is either closed below or sees COMPLETED. */
const COMPLETION_LOCK_BLOCK = block(`
      IF EXISTS (SELECT 1 FROM public.shopify_privacy_requests r
        WHERE r.id = p_request AND r.shop_id = p_shop AND r.topic = 'shop/redact') THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('privacy_shop_erasure:' || p_shop::text, 1076));
      END IF;
      `);
/** Backups can only be shown to be gone after the erasure; an earlier check proves nothing. */
const COMPLETION_CLOSE_BLOCK = block(`
      IF receipt.topic = 'shop/redact' THEN
        IF (p_evidence->'backups'->>'verified_at')::timestamptz < receipt.db_redacted_at THEN
          RAISE EXCEPTION 'PRIVACY_COMPLETION_EVIDENCE';
        END IF;${settleErasedPeriod({ shop: 'p_shop', installation: 'receipt.installation_id', epoch: 'receipt.installation_epoch',
    original: 'receipt.id', erasedAt: 'receipt.db_redacted_at', closed: 'true' })}
      END IF;
      `);

/** [function, unique certified anchor, block placed directly after it] */
const INSERTIONS: ReadonlyArray<readonly [string, string, string]> = [
  [GATE, 'DECLARE now_epoch bigint; started timestamptz;\n    BEGIN', GATE_BLOCK],
  [EXECUTOR, '-- D04/D05: shop identity, current-period request and fenced authority before any deletion.', REPLAY_BLOCK],
  [EXECUTOR, "'outstanding', ARRAY['historical_application_logs','external_label_files','backups'],\n            'credentials_fenced', true));", ERASED_BLOCK],
  [COMPLETION, "PERFORM set_config('app.current_tenant', p_shop::text, true);", COMPLETION_LOCK_BLOCK],
  [COMPLETION, 'END LOOP;', COMPLETION_CLOSE_BLOCK],
];

async function definition(knex: Knex, signature: string): Promise<string> {
  const { rows } = await knex.raw(`SELECT pg_get_functiondef('${signature}'::regprocedure) AS source`);
  const source = String(rows[0].source);
  // knex rewrites every '?' into a positional binding, even inside SQL literals.
  if (source.includes('?')) throw new Error('PRIVACY_HISTORICAL_FUNCTION_UNSUPPORTED');
  return source;
}

async function insertBlocks(knex: Knex): Promise<void> {
  for (const signature of [GATE, EXECUTOR, COMPLETION]) {
    let source = await definition(knex, signature);
    if (source.includes('RELEASE_A1_')) throw new Error('PRIVACY_HISTORICAL_FUNCTION_UNEXPECTED');
    for (const [target, anchor, sql] of INSERTIONS) {
      if (target !== signature) continue;
      if (source.split(anchor).length !== 2) throw new Error('PRIVACY_HISTORICAL_FUNCTION_UNEXPECTED');
      source = source.replace(anchor, () => anchor + sql);
    }
    await knex.raw(source);
  }
}

async function removeBlocks(knex: Knex): Promise<void> {
  for (const signature of [GATE, EXECUTOR, COMPLETION]) {
    let source = await definition(knex, signature);
    for (const [target, , sql] of INSERTIONS) {
      if (target !== signature) continue;
      if (source.split(sql).length !== 2) throw new Error('PRIVACY_HISTORICAL_FUNCTION_UNEXPECTED');
      source = source.replace(sql, () => '');
    }
    if (source.includes('RELEASE_A1_')) throw new Error('PRIVACY_HISTORICAL_FUNCTION_UNEXPECTED');
    await knex.raw(source);
  }
}

/**
 * Complete text of every privileged function this release adds or extends, so a changed gate, skipped
 * check or altered block is refused, not only a missing one. The last four are the certified functions
 * (0266, 0267, 0281) with the blocks above; changing one later needs its own security evolution.
 * [signature, prosrc or its sha256, definer, volatility, language, result, owner role, other role that may execute, code]
 */
const PINNED_FUNCTIONS: ReadonlyArray<readonly [string, string, boolean, string, string, string, string | null, string | null, string]> = [
  [HELPER, HELPER_BODY, true, 'v', 'plpgsql', 'boolean', null, 'sf_privacy_executor', 'PRIVACY_IDENTITY_HELPER_INVALID'],
  [AUTHORIZE, AUTHORIZE_BODY, true, 'v', 'plpgsql', 'text', null, null, 'PRIVACY_HISTORICAL_AUTHORIZATION_INVALID'],
  [TARGET, TARGET_BODY, false, 'i', 'sql', 'boolean', null, null, 'PRIVACY_HISTORICAL_TARGET_INVALID'],
  [CASE_GUARD, CASE_GUARD_BODY, false, 'v', 'plpgsql', 'trigger', null, null, 'PRIVACY_HISTORICAL_GUARD_INVALID'],
  [GATE, '7f2d060f0a4712eb5b1b6c34b0d0213bd7979a11ca31939fdd140b2e6970d0d3', false, 's', 'plpgsql', 'boolean', null, 'sf_privacy_executor', 'PRIVACY_HISTORICAL_GATE_INVALID'],
  [EXECUTOR, 'ce76e161777e211c2aa818c3981cc220bee8842bd47594b0fa9df35f9228ffb9', true, 'v', 'plpgsql', 'text', 'sf_privacy_executor', 'sf_app', 'PRIVACY_HISTORICAL_EXECUTOR_INVALID'],
  [COMPLETION, '4e2410b7c044acc99b98d43760ff666053e438372e696d518ac4c4e899d20a37', true, 'v', 'plpgsql', 'text', null, null, 'PRIVACY_HISTORICAL_COMPLETION_INVALID'],
  ['public.privacy_completion_audit_immutable()', 'd51fcaf24986ee2917363803fc09c94e09d39339195745ab2627c04808d1d1c6', false, 'v', 'plpgsql', 'trigger', null, null, 'PRIVACY_HISTORICAL_AUDIT_INVALID'],
];
/** Exact schema objects, as PostgreSQL prints them with search_path = pg_catalog. OWNER is the table owner. */
const PINNED_SCHEMA: Readonly<Record<string, readonly string[]>> = {
  PRIVACY_HISTORICAL_GUARD_INVALID: [
    'column shopify_privacy_requests.historical_case_id text notnull=f generated= default=',
    "constraint shopify_privacy_requests_historical_check validated=t CHECK (((historical_case_id IS NULL) OR ((historical_case_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$'::text) AND (topic = 'shop/redact'::text) AND (event_id = ('historical:'::text || historical_case_id)) AND (shopify_triggered_at IS NULL) AND (payload_sha256 IS NULL) AND (credential_generation IS NULL) AND (customer_numeric_id IS NULL) AND (installation_id IS NOT NULL) AND (installation_epoch IS NOT NULL))))",
    'index valid=t CREATE UNIQUE INDEX shopify_privacy_requests_historical_case_idx ON public.shopify_privacy_requests USING btree (historical_case_id) WHERE (historical_case_id IS NOT NULL)',
    'index valid=t CREATE UNIQUE INDEX shopify_privacy_requests_historical_period_idx ON public.shopify_privacy_requests USING btree (shop_id, installation_id, installation_epoch) WHERE (historical_case_id IS NOT NULL)',
    'trigger enabled=O CREATE TRIGGER historical_case_guard BEFORE INSERT OR UPDATE ON public.shopify_privacy_requests FOR EACH ROW EXECUTE FUNCTION public.historical_privacy_case_guard()',
  ],
  PRIVACY_HISTORICAL_AUDIT_INVALID: [
    'column historical_shop_erasure_authorizations.authorized_at timestamp with time zone notnull=t generated= default=now()',
    'column historical_shop_erasure_authorizations.case_id text notnull=t generated= default=',
    'column historical_shop_erasure_authorizations.evidence jsonb notnull=t generated= default=',
    "column historical_shop_erasure_authorizations.manifest_sha256 text notnull=t generated=s default=(evidence ->> 'manifest_sha256'::text)",
    'column historical_shop_erasure_authorizations.operator_identity text notnull=t generated= default=',
    'column historical_shop_erasure_authorizations.owner_authorization_ref text notnull=t generated= default=',
    'column historical_shop_erasure_authorizations.request_id uuid notnull=t generated= default=',
    'column historical_shop_erasure_manifests.case_id text notnull=t generated= default=',
    'column historical_shop_erasure_manifests.manifest_sha256 text notnull=t generated= default=',
    'constraint historical_authorization_manifest_fkey validated=t FOREIGN KEY (manifest_sha256, case_id) REFERENCES public.historical_shop_erasure_manifests(manifest_sha256, case_id)',
    'constraint historical_manifest_case_key validated=t UNIQUE (manifest_sha256, case_id)',
    'constraint historical_shop_erasure_authorizations_pkey validated=t PRIMARY KEY (owner_authorization_ref)',
    'constraint historical_shop_erasure_authorizations_request_id_fkey validated=t FOREIGN KEY (request_id) REFERENCES public.shopify_privacy_requests(id)',
    'constraint historical_shop_erasure_manifests_pkey validated=t PRIMARY KEY (manifest_sha256)',
    'index valid=t CREATE UNIQUE INDEX historical_manifest_case_key ON public.historical_shop_erasure_manifests USING btree (manifest_sha256, case_id)',
    'index valid=t CREATE UNIQUE INDEX historical_shop_erasure_authorizations_pkey ON public.historical_shop_erasure_authorizations USING btree (owner_authorization_ref)',
    'index valid=t CREATE UNIQUE INDEX historical_shop_erasure_manifests_pkey ON public.historical_shop_erasure_manifests USING btree (manifest_sha256)',
    'policy historical_shop_erasure_authorizations.historical_authorization_owner cmd=* permissive=t roles=OWNER using=true check=true',
    'policy historical_shop_erasure_manifests.historical_manifest_owner cmd=* permissive=t roles=OWNER using=true check=true',
    'table historical_shop_erasure_authorizations rls=t force=t owner=t other_grants=0 disabled_checks=0',
    'table historical_shop_erasure_manifests rls=t force=t owner=t other_grants=0 disabled_checks=0',
    'trigger enabled=O CREATE TRIGGER historical_authorization_immutable BEFORE DELETE OR UPDATE ON public.historical_shop_erasure_authorizations FOR EACH ROW EXECUTE FUNCTION public.privacy_completion_audit_immutable()',
    'trigger enabled=O CREATE TRIGGER historical_manifest_immutable BEFORE DELETE OR UPDATE ON public.historical_shop_erasure_manifests FOR EACH ROW EXECUTE FUNCTION public.privacy_completion_audit_immutable()',
  ],
};

const literal = (value: string | boolean | null) =>
  value === null ? 'NULL' : typeof value === 'boolean' ? String(value) : `'${value.replace(/'/g, "''")}'`;

/**
 * 0277's complete contract (which carries 0266's and the reconnect boundary) plus the exact
 * authority added here. Every later migration and the deployment prerequisite check run this.
 */
export async function assertSecurityPostconditions(knex: Knex): Promise<void> {
  await assert0277SecurityPostconditions(knex);
  await knex.raw(`
  DO $historical$
  DECLARE owner_id oid := (SELECT relowner FROM pg_catalog.pg_class WHERE oid = 'public.shopify_privacy_requests'::regclass);
    f pg_catalog.pg_proc%ROWTYPE; v record; actual text; path text := current_setting('search_path');
    requests oid := 'public.shopify_privacy_requests'::regclass;
    audits oid[] := ARRAY[pg_catalog.to_regclass('public.historical_shop_erasure_authorizations')::oid,
      pg_catalog.to_regclass('public.historical_shop_erasure_manifests')::oid];
  BEGIN
    PERFORM set_config('search_path', 'pg_catalog', true);
    FOR v IN SELECT * FROM (VALUES
        ${PINNED_FUNCTIONS.map(row => `(${row.map(literal).join(', ')})`).join(',\n        ')}
      ) AS t(sig, body, definer, volatility, lang, result, owner_role, grantee, code) LOOP
      SELECT * INTO f FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure(v.sig);
      actual := encode(sha256(convert_to(f.prosrc, 'UTF8')), 'hex');
      IF f.oid IS NULL OR (CASE WHEN v.body ~ '^[0-9a-f]{64}$' THEN actual ELSE f.prosrc END) IS DISTINCT FROM v.body OR f.prosecdef IS DISTINCT FROM v.definer
        OR f.provolatile::text IS DISTINCT FROM v.volatility OR f.prorettype IS DISTINCT FROM v.result::regtype OR f.proretset
        OR f.prolang IS DISTINCT FROM (SELECT oid FROM pg_catalog.pg_language WHERE lanname = v.lang)
        OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public']
        OR f.proowner IS DISTINCT FROM COALESCE(v.owner_role::regrole::oid, owner_id) OR f.proacl IS NULL
        OR EXISTS (SELECT 1 FROM pg_catalog.aclexplode(f.proacl) a
          WHERE a.privilege_type <> 'EXECUTE' OR a.is_grantable
            OR (a.grantee <> f.proowner AND (a.grantee = 0 OR v.grantee IS NULL OR a.grantee::regrole::text <> v.grantee)))
        OR (SELECT count(*) FROM pg_catalog.aclexplode(f.proacl) a WHERE a.grantee <> f.proowner)
          <> (CASE WHEN v.grantee IS NULL THEN 0 ELSE 1 END)
      THEN RAISE EXCEPTION '%', v.code USING DETAIL = pg_catalog.concat_ws(' ', v.sig, actual); END IF;
    END LOOP;

    FOR v IN SELECT * FROM (VALUES
        ${Object.entries(PINNED_SCHEMA).map(([code, lines]) => `(${literal(code)}, ${literal([...lines].sort().join('\n'))})`).join(',\n        ')}
      ) AS t(code, expected) LOOP
      WITH rel AS (
        SELECT c.* FROM pg_catalog.pg_class c WHERE v.code = 'PRIVACY_HISTORICAL_AUDIT_INVALID' AND c.oid = ANY (audits)
      ), lines(line) AS (
        SELECT format('table %s rls=%s force=%s owner=%s other_grants=%s disabled_checks=%s', r.relname, r.relrowsecurity,
            r.relforcerowsecurity, r.relowner = owner_id,
            (SELECT count(*) FROM aclexplode(r.relacl) a WHERE a.grantee <> r.relowner)
              + (SELECT count(*) FROM pg_attribute a WHERE a.attrelid = r.oid AND a.attacl IS NOT NULL),
            (SELECT count(*) FROM pg_trigger t WHERE t.tgrelid = r.oid AND t.tgisinternal AND t.tgenabled <> 'O')) FROM rel r
        UNION ALL SELECT format('column %s.%s %s notnull=%s generated=%s default=%s', c.relname, a.attname,
            format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attgenerated, pg_get_expr(d.adbin, d.adrelid))
          FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
          LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
          WHERE a.attnum > 0 AND NOT a.attisdropped AND (a.attrelid IN (SELECT oid FROM rel)
            OR (v.code = 'PRIVACY_HISTORICAL_GUARD_INVALID' AND a.attrelid = requests AND a.attname = 'historical_case_id'))
        UNION ALL SELECT format('constraint %s validated=%s %s', k.conname, k.convalidated, pg_get_constraintdef(k.oid))
          FROM pg_constraint k WHERE k.contype <> 'n' AND (k.conrelid IN (SELECT oid FROM rel)
            OR (v.code = 'PRIVACY_HISTORICAL_GUARD_INVALID' AND k.conrelid = requests
              AND k.conname = 'shopify_privacy_requests_historical_check'))
        UNION ALL SELECT format('index valid=%s %s', i.indisvalid AND i.indisready AND i.indislive, pg_get_indexdef(i.indexrelid))
          FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE i.indrelid IN (SELECT oid FROM rel)
            OR (v.code = 'PRIVACY_HISTORICAL_GUARD_INVALID' AND i.indrelid = requests AND c.relname LIKE '%historical%')
        UNION ALL SELECT format('trigger enabled=%s %s', t.tgenabled, pg_get_triggerdef(t.oid))
          FROM pg_trigger t WHERE NOT t.tgisinternal AND (t.tgrelid IN (SELECT oid FROM rel)
            OR (v.code = 'PRIVACY_HISTORICAL_GUARD_INVALID' AND t.tgrelid = requests AND t.tgname = 'historical_case_guard'))
        UNION ALL SELECT format('policy %s.%s cmd=%s permissive=%s roles=%s using=%s check=%s', c.relname, p.polname, p.polcmd,
            p.polpermissive, CASE WHEN p.polroles = ARRAY[owner_id] THEN 'OWNER' ELSE p.polroles::text END,
            pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid))
          FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE p.polrelid IN (SELECT oid FROM rel)
      ) SELECT string_agg(line, E'\n' ORDER BY line COLLATE "C") INTO actual FROM lines;
      IF actual IS DISTINCT FROM v.expected THEN RAISE EXCEPTION '%', v.code USING DETAIL = actual; END IF;
    END LOOP;
    PERFORM set_config('search_path', path, true);
  END $historical$;`);
}

export async function up(knex: Knex): Promise<void> {
  await assert0277SecurityPostconditions(knex);
  await knex.raw(`
    ALTER TABLE public.shopify_privacy_requests ADD COLUMN historical_case_id text,
      ADD CONSTRAINT shopify_privacy_requests_historical_check CHECK (historical_case_id IS NULL OR (
        historical_case_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{2,79}$' AND topic = 'shop/redact'
        AND event_id = 'historical:' || historical_case_id
        AND shopify_triggered_at IS NULL AND payload_sha256 IS NULL AND credential_generation IS NULL
        AND customer_numeric_id IS NULL AND installation_id IS NOT NULL AND installation_epoch IS NOT NULL));
    CREATE UNIQUE INDEX shopify_privacy_requests_historical_case_idx
      ON public.shopify_privacy_requests (historical_case_id) WHERE historical_case_id IS NOT NULL;
    CREATE UNIQUE INDEX shopify_privacy_requests_historical_period_idx
      ON public.shopify_privacy_requests (shop_id, installation_id, installation_epoch) WHERE historical_case_id IS NOT NULL;
    CREATE FUNCTION public.historical_privacy_case_guard() RETURNS trigger
      LANGUAGE plpgsql SET search_path = pg_catalog, public AS $guard$${CASE_GUARD_BODY}$guard$;
    REVOKE ALL ON FUNCTION public.historical_privacy_case_guard() FROM PUBLIC;
    CREATE TRIGGER historical_case_guard BEFORE INSERT OR UPDATE ON public.shopify_privacy_requests
      FOR EACH ROW EXECUTE FUNCTION public.historical_privacy_case_guard();

    -- One case per manifest, for ever; a case may cite its own manifest again or bring a newer one.
    CREATE TABLE public.historical_shop_erasure_manifests (
      manifest_sha256 text PRIMARY KEY,
      case_id text NOT NULL,
      CONSTRAINT historical_manifest_case_key UNIQUE (manifest_sha256, case_id)
    );
    -- One row per owner authorization. No shop_id column: it is not tenant data and outlives erasure.
    CREATE TABLE public.historical_shop_erasure_authorizations (
      owner_authorization_ref text PRIMARY KEY,
      request_id uuid NOT NULL REFERENCES public.shopify_privacy_requests(id),
      case_id text NOT NULL,
      operator_identity text NOT NULL,
      evidence jsonb NOT NULL,
      manifest_sha256 text NOT NULL GENERATED ALWAYS AS (evidence->>'manifest_sha256') STORED,
      authorized_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT historical_authorization_manifest_fkey FOREIGN KEY (manifest_sha256, case_id)
        REFERENCES public.historical_shop_erasure_manifests (manifest_sha256, case_id)
    );
    ALTER TABLE public.historical_shop_erasure_manifests ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.historical_shop_erasure_manifests FORCE ROW LEVEL SECURITY;
    ALTER TABLE public.historical_shop_erasure_authorizations ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.historical_shop_erasure_authorizations FORCE ROW LEVEL SECURITY;
    DO $policy$ BEGIN
      EXECUTE format('CREATE POLICY historical_authorization_owner ON public.historical_shop_erasure_authorizations TO %I USING (true) WITH CHECK (true)', current_user);
      EXECUTE format('CREATE POLICY historical_manifest_owner ON public.historical_shop_erasure_manifests TO %I USING (true) WITH CHECK (true)', current_user);
    END $policy$;
    REVOKE ALL ON public.historical_shop_erasure_authorizations, public.historical_shop_erasure_manifests
      FROM PUBLIC, sf_app, sf_privacy_executor;
    CREATE TRIGGER historical_manifest_immutable
      BEFORE UPDATE OR DELETE ON public.historical_shop_erasure_manifests
      FOR EACH ROW EXECUTE FUNCTION public.privacy_completion_audit_immutable();
    CREATE TRIGGER historical_authorization_immutable
      BEFORE UPDATE OR DELETE ON public.historical_shop_erasure_authorizations
      FOR EACH ROW EXECUTE FUNCTION public.privacy_completion_audit_immutable();

    ${HISTORICAL_TARGET_SQL}
    REVOKE ALL ON FUNCTION ${TARGET} FROM PUBLIC;
    CREATE FUNCTION public.privacy_reset_erased_identity(p_shop integer, p_installation integer, p_epoch bigint) RETURNS boolean
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $helper$${HELPER_BODY}$helper$;
    REVOKE ALL ON FUNCTION ${HELPER} FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION ${HELPER} TO sf_privacy_executor;
    CREATE FUNCTION public.authorize_historical_shop_erasure(p_shop integer, p_installation integer, p_operator text,
      p_case jsonb, p_execute boolean) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $authorize$${AUTHORIZE_BODY}$authorize$;
    REVOKE ALL ON FUNCTION ${AUTHORIZE} FROM PUBLIC;
  `);
  await insertBlocks(knex);
  await knex.raw(ERASED_PERIOD_REPAIR_SQL);
  await assertSecurityPostconditions(knex);
}

export async function down(knex: Knex): Promise<void> {
  const { rows } = await knex.raw(`SELECT
    EXISTS (SELECT 1 FROM public.historical_shop_erasure_authorizations) AS audited,
    EXISTS (SELECT 1 FROM public.shopify_privacy_requests
      WHERE status = 'ESCALATED' AND error_code = 'ERASURE_ALREADY_RECORDED') AS settling`);
  if (rows[0].audited) throw new Error('PRIVACY_HISTORICAL_AUDIT_IRREVERSIBLE');
  // Without this release those requests could never be closed.
  if (rows[0].settling) throw new Error('PRIVACY_HISTORICAL_DUPLICATES_OPEN');
  await removeBlocks(knex);
  await knex.raw(`
    DROP FUNCTION ${AUTHORIZE};
    DROP FUNCTION ${HELPER};
    DROP FUNCTION ${TARGET};
    DROP TABLE public.historical_shop_erasure_authorizations;
    DROP TABLE public.historical_shop_erasure_manifests;
    DROP TRIGGER historical_case_guard ON public.shopify_privacy_requests;
    DROP FUNCTION ${CASE_GUARD};
    ALTER TABLE public.shopify_privacy_requests DROP COLUMN historical_case_id;
  `);
  await assert0277SecurityPostconditions(knex);
}
