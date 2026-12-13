import type { Knex } from 'knex';
import { assertSecurityPostconditions as assertReconnect0220Postconditions }
  from './20261021130000_0220_add_state_bound_shopify_reconnect_proof.js';

/**
 * GH-1076 M2 (D03/D05): customer redaction, immutable-event sanitization and
 * replay fencing under SAFE-02-PRIVACY-1076, PRIVACY-EXECUTOR-01 and
 * PRIVACY-FENCE-01. Registered as a protected-runner security evolution.
 */
export const config = { transaction: true };

// Pinned body of the only additional domain_events trigger function.
export const EVENT_FENCE_BODY = `
    DECLARE p jsonb; field text; numeric_id text; target_hash char(64); external_id text;
    BEGIN
      -- Column access via to_jsonb: PL/pgSQL resolves NEW.<field> in every
      -- branch, and each table has only one of event_payload / payload.
      field := CASE WHEN TG_TABLE_NAME = 'domain_events' THEN 'event_payload' ELSE 'payload' END;
      p := to_jsonb(NEW) -> field;
      numeric_id := substring(COALESCE(p #>> '{customer,id}', p->>'customer_id') FROM '([1-9][0-9]*)$');
      -- Helper calls stay in IF blocks: PL/pgSQL checks EXECUTE when planning an
      -- expression, and writers without customer data (e.g. the reconnect owner's
      -- intent insert) must need no privilege beyond their existing grants.
      target_hash := (p #>> '{customer,hashedId}')::char(64);
      IF target_hash IS NULL AND numeric_id IS NOT NULL THEN
        target_hash := public.privacy_customer_hash(NEW.shop_id, numeric_id);
      END IF;
      external_id := substring(COALESCE(p->>'order_id', p #>> '{order,id}',
        CASE WHEN NEW.event_type LIKE 'orders/%' OR NEW.event_type LIKE 'orders.%' THEN p->>'id' END)
        FROM '([1-9][0-9]*)$');
      -- Every event of an erased shop period is refused. Writers without EXECUTE on the
      -- erasure check (only the protected reconnect roles, whose finalizer itself starts the
      -- newer installation period) are not evaluated.
      IF pg_catalog.has_function_privilege('public.privacy_shop_erased(integer)', 'EXECUTE') THEN
        IF public.privacy_shop_erased(NEW.shop_id) THEN RAISE EXCEPTION 'PRIVACY_SHOP_ERASED'; END IF;
      END IF;
      IF target_hash IS NULL AND external_id IS NOT NULL THEN
        SELECT public.privacy_order_customer_hash(NEW.shop_id, m.lasyncro_order_id)
          INTO target_hash FROM public.external_order_identity_map m
          WHERE m.shop_id = NEW.shop_id AND m.platform = 'shopify'
            AND m.external_order_id = external_id LIMIT 1;
      END IF;
      IF target_hash IS NULL THEN RETURN NEW; END IF;
      IF NULLIF(current_setting('app.current_tenant', true), '') IS NOT NULL
        AND NULLIF(current_setting('app.current_tenant', true), '')::integer <> NEW.shop_id THEN
        RAISE EXCEPTION 'PRIVACY_FENCE_TENANT_MISMATCH';
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(NEW.shop_id::text || ':' || target_hash, 1076));
      IF EXISTS (SELECT 1 FROM public.shopify_redacted_customers t
          WHERE t.shop_id = NEW.shop_id AND t.customer_hash = target_hash
            AND t.installation_epoch = COALESCE(public.privacy_installation_epoch(NEW.shop_id, t.installation_id), t.installation_epoch)) THEN
        NEW := jsonb_populate_record(NEW, jsonb_build_object(field, public.privacy_scrub_jsonb(p)));
      END IF;
      RETURN NEW;
    END `;

// The exact 0220 domain_events trigger pin, and its PRIVACY-FENCE-01 extension.
// Only this literal changes; every other 0220 reconnect check runs verbatim.
const RECONNECT_TRIGGER_PIN = `
              'domain_events_no_update:public.prevent_domain_event_mutation:19:O']`;
const RECONNECT_TRIGGER_PIN_WITH_PRIVACY = `
              'domain_events_no_update:public.prevent_domain_event_mutation:19:O',
              'privacy_domain_event_fence:public.privacy_event_write_fence:23:O']`;

// M3 erasure scope: every public table carrying shop_id, except these. The four reconnect-
// protected tables cannot gain executor grants without reconnect contract review and are
// retained (reported as an outstanding obligation); users are erased explicitly (shared-
// account check); privacy evidence and reconnect proof/authorization records are retained.
export const ERASURE_EXCLUDED = [
  'shops', 'shopify_app_installations', 'shopify_admin_credentials', 'integrations', 'users',
  'shopify_privacy_requests', 'shopify_privacy_installation_markers', 'shopify_privacy_shop_erasures',
  'shopify_reconnect_recovery_proofs', 'shopify_uninstall_recovery_authorizations',
  'shopify_app_disconnect_attempts', 'carrier_label_legacy_orders',
] as const;
/**
 * Retained, not erased: reconnect authority records and the 0237 append-only label-safety
 * quarantine (order identifiers keyed by shop domain that block duplicate legacy label
 * purchases for a re-created shop). Each is an explicit outstanding obligation in the
 * completion evidence pending contract review; the executor holds no grant on them.
 */
export const ERASURE_RETAINED_PROTECTED = [
  'shops', 'shopify_app_installations', 'shopify_admin_credentials', 'integrations',
  'shopify_reconnect_recovery_proofs', 'shopify_uninstall_recovery_authorizations',
  'shopify_app_disconnect_attempts', 'carrier_label_legacy_orders',
] as const;
const sqlArray = (items: readonly string[]) => `ARRAY[${items.map(i => `'${i}'`).join(',')}]::text[]`;
const EXCLUDED_SQL = sqlArray(ERASURE_EXCLUDED);
const erasureStart = '/* PRIVACY_SHOP_ERASURE_BEGIN */';
const erasureEnd = '/* PRIVACY_SHOP_ERASURE_END */';
// Admits erasure deletes (and FK cascade SET NULL updates) only inside the executor's own
// transaction while it holds an erasure session for the row's shop. FK cascades run as the
// table owner, so the session, not current_user, is the authority. Nested IFs: the helper is
// planned only when the erasure flag is present.
const ERASURE_GUARD_EXCEPTION = `
    IF TG_OP IN ('DELETE','UPDATE') AND NULLIF(current_setting('sf.privacy_shop_erasure', true), '') IS NOT NULL THEN
      IF public.privacy_erasure_active(CASE WHEN TG_LEVEL = 'ROW' THEN to_jsonb(OLD)->>'shop_id' END) THEN
        IF TG_LEVEL = 'STATEMENT' THEN RETURN NULL; END IF;
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END IF;
    END IF;`;
// Reconnect-pinned bodies and the privacy fences are never modified.
const ERASURE_GUARD_SKIP = ['auto_create_domain_event_outbox', 'enforce_sync_status_transition',
  'set_order_priority_flag', 'clear_priority_flag_on_batch', 'privacy_event_write_fence',
  'privacy_customer_write_fence', 'privacy_order_write_fence', 'privacy_order_payload_write_fence',
  'guard_carrier_label_legacy_quarantine'];


/** PRIVACY-HELPERS-01: the four ratified definer helper bodies, pinned verbatim by the assertion. */
const HELPER_EPOCH_BODY = `
      SELECT CASE
          -- Installed: one period per recorded uninstall transition.
          WHEN i.uninstalled_at IS NULL THEN k.n
          -- Uninstalled and the current period's transition is recorded (a marker newer than
          -- the last reinstall boundary): still the same period. Duplicate app/uninstalled
          -- re-stamps uninstalled_at but records no marker, so it never adds a period.
          WHEN EXISTS (SELECT 1 FROM public.shopify_privacy_installation_markers m
                 WHERE m.shop_id = shop AND m.installation_id = inst
                   AND m.uninstalled_at > COALESCE((SELECT max(e.event_time) FROM public.domain_events e
                     WHERE e.shop_id = shop AND e.event_type = 'integration/sync_dispatch_requested'
                       AND e.event_payload->>'installation_id' = inst::text
                       AND e.event_payload->>'source' IN ('reconnect', 'install')), '-infinity'::timestamptz))
            THEN k.n - 1
          -- An unrecorded uninstall: identity unresolvable (NULL fails closed everywhere).
          ELSE NULL END
        FROM public.shopify_app_installations i,
          LATERAL (SELECT count(*) AS n FROM public.shopify_privacy_installation_markers m
            WHERE m.shop_id = shop AND m.installation_id = inst) k
        WHERE i.id = inst AND i.shop_id = shop
          AND NULLIF(current_setting('app.current_tenant', true), '')::integer = shop
    `;
const HELPER_FENCED_BODY = `
      SELECT NULLIF(current_setting('app.current_tenant', true), '')::integer = shop
        AND EXISTS (SELECT 1 FROM public.shopify_app_installations i WHERE i.shop_id = shop)
        AND NOT EXISTS (SELECT 1 FROM public.shopify_app_installations i
          WHERE i.shop_id = shop AND i.uninstalled_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM public.shopify_admin_credentials c WHERE c.shop_id = shop
          AND (c.access_token_encrypted IS NOT NULL OR c.refresh_token_encrypted IS NOT NULL))
    `;
const HELPER_OTHER_AUTHORITY_BODY = `
      WITH t AS (SELECT NULLIF(current_setting('app.current_tenant', true), '')::integer AS shop)
      SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM public.users u, t WHERE u.id = p_user AND (u.shop_id = t.shop
                 OR EXISTS (SELECT 1 FROM public.shop_memberships m WHERE m.user_id = u.id AND m.shop_id = t.shop)))
        THEN NULL
        ELSE EXISTS (SELECT 1 FROM public.users u, t WHERE u.id = p_user AND u.shop_id <> t.shop)
          OR EXISTS (SELECT 1 FROM public.shop_memberships m, t WHERE m.user_id = p_user
            AND m.shop_id <> t.shop AND m.revoked_at IS NULL) END
    `;
const HELPER_ERASURE_ACTIVE_BODY = `
      SELECT EXISTS (SELECT 1 FROM public.shopify_privacy_erasure_sessions s
        WHERE s.txid = pg_catalog.txid_current() AND (shop IS NULL OR s.erasing_tenant::text = shop))
    `;
/** M3: refuses inserts into an erased shop period on every erasable table (same rule as above). */
export const ERASED_WRITE_FENCE_BODY = `
    DECLARE shop integer;
    BEGIN
      shop := (pg_catalog.to_jsonb(NEW) ->> 'shop_id')::integer;
      IF shop IS NOT NULL AND pg_catalog.has_function_privilege('public.privacy_shop_erased(integer)', 'EXECUTE') THEN
        IF public.privacy_shop_erased(shop) THEN RAISE EXCEPTION 'PRIVACY_SHOP_ERASED'; END IF;
      END IF;
      RETURN NEW;
    END `;
/** Tables whose own privacy fence already refuses erased-period writes, or privacy bookkeeping. */
const ERASED_WRITE_FENCE_EXEMPT = ['customers', 'orders', 'domain_events', 'integration_webhook_events',
  'shopify_redacted_customers', 'shopify_redacted_order_links'] as const;
const ERASED_FENCE_TABLES_SQL = `SELECT c.oid, c.relname FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace ns ON ns.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attname = 'shop_id' AND NOT a.attisdropped
    WHERE ns.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relispartition
      AND c.relname <> ALL (${sqlArray(ERASURE_EXCLUDED)})
      AND c.relname <> ALL (${sqlArray(ERASED_WRITE_FENCE_EXEMPT)})`;

const PRIVACY_FENCE_POSTCONDITIONS = `
  DO $postconditions$
  DECLARE f pg_catalog.pg_proc%ROWTYPE; r pg_catalog.pg_roles%ROWTYPE; sig text; allowed text[]; body text; is_strict boolean;
  BEGIN
    SELECT * INTO f FROM pg_catalog.pg_proc
      WHERE oid = pg_catalog.to_regprocedure('public.privacy_event_write_fence()');
    IF f.oid IS NULL OR f.prosecdef
       OR f.prolang <> (SELECT oid FROM pg_catalog.pg_language WHERE lanname = 'plpgsql')
       OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public']
       OR f.proowner IN ('sf_app'::regrole, 'sf_privacy_executor'::regrole,
            'sf_shopify_reconnect_executor'::regrole, 'sf_shopify_reconnect_owner'::regrole)
       OR f.prosrc IS DISTINCT FROM $pin$${EVENT_FENCE_BODY}$pin$
       OR (SELECT count(*) FROM pg_catalog.pg_trigger t
           WHERE t.tgrelid = 'public.domain_events'::regclass AND NOT t.tgisinternal
             AND t.tgname = 'privacy_domain_event_fence' AND t.tgfoid = f.oid
             AND t.tgtype = 23 AND t.tgenabled = 'O' AND t.tgqual IS NULL
             AND t.tgnargs = 0 AND t.tgattr::text = '') <> 1
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_trigger t
           WHERE t.tgfoid = f.oid AND NOT t.tgisinternal AND t.tgrelid NOT IN
             ('public.domain_events'::regclass, 'public.integration_webhook_events'::regclass))
    THEN RAISE EXCEPTION 'PRIVACY_FENCE_TRIGGER_INVALID'; END IF;

    SELECT * INTO r FROM pg_catalog.pg_roles WHERE rolname = 'sf_privacy_executor';
    IF r.oid IS NULL OR r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole
       OR r.rolcreatedb OR r.rolreplication OR r.rolinherit IS DISTINCT FROM true
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members m
                  WHERE m.member = r.oid OR m.roleid = r.oid)
       OR pg_catalog.has_schema_privilege(r.oid, 'public', 'CREATE')
    THEN RAISE EXCEPTION 'PRIVACY_EXECUTOR_ROLE_INVALID'; END IF;

    -- Table-level INSERT only on tombstone/evidence/session tables; DELETE only on the
    -- erasure scope (public shop_id tables outside the exclusions), users and sessions;
    -- every UPDATE is an explicit column grant from the allowlist below.
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_class c
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND c.relkind IN ('r','p','v','m','f')
           AND (pg_catalog.has_table_privilege(r.oid, c.oid, 'UPDATE,TRUNCATE,REFERENCES,TRIGGER')
             OR (pg_catalog.has_table_privilege(r.oid, c.oid, 'INSERT')
                 AND c.oid NOT IN ('public.shopify_redacted_customers'::regclass,
                                   'public.shopify_redacted_order_links'::regclass,
                                   'public.shopify_privacy_shop_erasures'::regclass,
                                   'public.shopify_privacy_erasure_sessions'::regclass))
             OR (pg_catalog.has_table_privilege(r.oid, c.oid, 'DELETE')
                 AND NOT (n.nspname = 'public' AND c.relkind IN ('r','p')
                   AND (c.relname IN ('users','shopify_privacy_erasure_sessions')
                     OR (c.relname <> ALL (${EXCLUDED_SQL}) AND EXISTS (SELECT 1 FROM pg_catalog.pg_attribute s
                       WHERE s.attrelid = c.oid AND s.attname = 'shop_id' AND NOT s.attisdropped)))))))
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
         JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND a.attnum > 0 AND NOT a.attisdropped
           AND pg_catalog.has_column_privilege(r.oid, c.oid, a.attnum, 'UPDATE')
           AND (c.relname || '.' || a.attname) <> ALL (ARRAY[
             'shopify_privacy_requests.status','shopify_privacy_requests.attempt_count',
             'shopify_privacy_requests.next_attempt_at','shopify_privacy_requests.lease_expires_at',
             'shopify_privacy_requests.error_code','shopify_privacy_requests.customer_numeric_id',
             'shopify_privacy_requests.updated_at','shopify_privacy_requests.db_redacted_at',
             'customers.external_customer_id','customers.email','customers.first_name','customers.last_name',
             'orders.customer_hashed_id','orders.shipping_name','orders.shipping_address1',
             'orders.shipping_address2','orders.shipping_city','orders.shipping_zip','orders.shipping_phone',
             'integration_webhook_events.payload','domain_events.event_payload',
             'order_shipment_tracking.tracking_number','order_shipment_tracking.tracking_url',
             'order_shipment_tracking.label_url','order_shipment_tracking.label_pdf',
             'parcel_tracking_events.raw_payload','parcel_tracking_events.location',
             'carrier_label_purchase_attempts.outcome_detail','carrier_label_purchase_attempts.resolution_evidence',
             'carrier_label_purchase_attempts.void_evidence','carrier_label_purchase_attempts.resolution_reason',
             'carrier_label_purchase_attempts.void_reason',
             'order_delivery_commitments.shipping_lines','order_delivery_commitments.presented_name',
             'order_reconciliation_intents.observed',
             'shopify_fulfillment_writebacks.request','shopify_fulfillment_writebacks.outcome_detail',
             'pack_order_resolution_events.request','pack_order_resolution_events.result']))
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute a
         JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND c.relkind IN ('r','p','v','m','f')
           AND a.attnum > 0 AND NOT a.attisdropped
           AND pg_catalog.has_column_privilege(r.oid, c.oid, a.attnum, 'SELECT')
           AND NOT (n.nspname = 'public' AND (c.relname = ANY (ARRAY[
             'shopify_redacted_customers','shopify_redacted_order_links','shopify_privacy_requests',
             'customers','orders','external_order_identity_map','integration_webhook_events',
             'domain_events','order_shipment_tracking','parcel_tracking_events',
             'carrier_label_purchase_attempts','order_delivery_commitments',
             'order_reconciliation_intents','shopify_fulfillment_writebacks',
             'pack_order_resolution_events','shopify_privacy_installation_markers',
             'shopify_privacy_shop_erasures','shopify_privacy_erasure_sessions'])
             OR (a.attname = 'shop_id' AND c.relname <> ALL (${EXCLUDED_SQL}))
             OR (c.relname = 'users' AND a.attname IN ('id','shop_id')))))
    THEN RAISE EXCEPTION 'PRIVACY_EXECUTOR_GRANTS_INVALID'; END IF;

    -- PRIVACY-HELPERS-01: exactly four read-only SECURITY DEFINER helpers. Body, language,
    -- volatility, strictness, return type, search path, owner (the migration owner of the
    -- privacy tables) and EXECUTE ACL are pinned; any drift fails every later evolution.
    FOR sig, allowed, body, is_strict IN SELECT v.s, v.g, v.b, v.x FROM (VALUES
        ('public.privacy_installation_epoch(integer,integer)', ARRAY['sf_app','sf_privacy_executor'], $hb$${HELPER_EPOCH_BODY}$hb$, true),
        ('public.privacy_shop_credentials_fenced(integer)', ARRAY['sf_privacy_executor'], $hb$${HELPER_FENCED_BODY}$hb$, true),
        ('public.privacy_user_has_other_authority(integer)', ARRAY['sf_privacy_executor'], $hb$${HELPER_OTHER_AUTHORITY_BODY}$hb$, true),
        ('public.privacy_erasure_active(text)', ARRAY['PUBLIC'], $hb$${HELPER_ERASURE_ACTIVE_BODY}$hb$, false)) AS v(s, g, b, x) LOOP
      SELECT * INTO f FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure(sig);
      IF f.oid IS NULL OR NOT f.prosecdef OR f.prosrc IS DISTINCT FROM body
         OR f.prolang <> (SELECT oid FROM pg_catalog.pg_language WHERE lanname = 'sql')
         OR f.provolatile <> 's' OR f.proisstrict IS DISTINCT FROM is_strict OR f.proretset
         OR f.prorettype <> (CASE WHEN sig LIKE 'public.privacy_installation_epoch%'
                                  THEN 'bigint'::regtype ELSE 'boolean'::regtype END)
         OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public']
         OR f.proowner IS DISTINCT FROM (SELECT c.relowner FROM pg_catalog.pg_class c
              WHERE c.oid = 'public.shopify_privacy_requests'::regclass)
         OR f.proowner IN ('sf_app'::regrole, r.oid,
              'sf_shopify_reconnect_executor'::regrole, 'sf_shopify_reconnect_owner'::regrole)
         OR f.proacl IS NULL
         OR EXISTS (SELECT 1 FROM pg_catalog.aclexplode(f.proacl) a
                    WHERE (a.grantee <> f.proowner
                           AND NOT (a.grantee = 0 AND 'PUBLIC' = ANY (allowed))
                           AND NOT (a.grantee <> 0 AND a.grantee::regrole::text = ANY (allowed)))
                       OR a.privilege_type <> 'EXECUTE' OR a.is_grantable)
         OR (SELECT count(*) FROM pg_catalog.aclexplode(f.proacl) a WHERE a.grantee <> f.proowner)
            <> cardinality(allowed)
      THEN RAISE EXCEPTION 'PRIVACY_DEFINER_HELPER_INVALID'; END IF;
    END LOOP;

    FOR sig IN SELECT unnest(ARRAY['public.execute_shopify_customer_redaction(uuid)',
        'public.execute_shopify_shop_redaction(uuid)']) LOOP
    SELECT * INTO f FROM pg_catalog.pg_proc WHERE oid = pg_catalog.to_regprocedure(sig);
    IF f.oid IS NULL OR NOT f.prosecdef OR f.proowner <> r.oid
       OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public']
       OR EXISTS (SELECT 1 FROM pg_catalog.aclexplode(f.proacl) a
                  WHERE a.grantee NOT IN (f.proowner, 'sf_app'::regrole)
                     OR a.privilege_type <> 'EXECUTE' OR a.is_grantable)
       OR (SELECT count(*) FROM pg_catalog.pg_proc p WHERE p.proowner = r.oid) <> 2
       OR pg_catalog.has_function_privilege('sf_shopify_reconnect_owner', f.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('sf_shopify_reconnect_executor', f.oid, 'EXECUTE')
    THEN RAISE EXCEPTION 'PRIVACY_EXECUTOR_FUNCTION_INVALID'; END IF;
    END LOOP;

    -- M3 erased-period write fence: pinned invoker body, attached BEFORE INSERT FOR EACH
    -- ROW and enabled on every erasable shop_id table, including tables added later.
    SELECT * INTO f FROM pg_catalog.pg_proc
      WHERE oid = pg_catalog.to_regprocedure('public.privacy_erased_shop_write_fence()');
    IF f.oid IS NULL OR f.prosecdef OR f.prosrc IS DISTINCT FROM $wf$${ERASED_WRITE_FENCE_BODY}$wf$
       OR f.prolang <> (SELECT oid FROM pg_catalog.pg_language WHERE lanname = 'plpgsql')
       OR f.proconfig IS DISTINCT FROM ARRAY['search_path=pg_catalog, public']
       OR EXISTS (SELECT 1 FROM (${ERASED_FENCE_TABLES_SQL}) t
            WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger g
              WHERE g.tgrelid = t.oid AND g.tgname = 'privacy_erased_shop_write_fence'
                AND g.tgfoid = f.oid AND g.tgtype = 7 AND g.tgenabled = 'O' AND NOT g.tgisinternal))
       OR EXISTS (SELECT 1 FROM pg_catalog.pg_trigger g WHERE g.tgfoid = f.oid
            AND (g.tgtype <> 7 OR g.tgenabled <> 'O'))
    THEN RAISE EXCEPTION 'PRIVACY_ERASED_WRITE_FENCE_INVALID'; END IF;
  END $postconditions$;
`;

/**
 * PRIVACY-FENCE-01: the 0220 reconnect contract, unchanged except that the
 * pinned domain_events trigger list admits exactly the privacy fence, which is
 * itself pinned (identity, function body, timing, ACL) above.
 */
export async function assertSecurityPostconditions(knex: Knex): Promise<void> {
  let rewrites = 0;
  const extended = {
    raw: (sql: string, bindings?: Knex.RawBinding[]) => {
      if (typeof sql !== 'string') throw new Error('PRIVACY_FENCE_ASSERTION_NON_STRING_SQL');
      const occurrences = sql.split(RECONNECT_TRIGGER_PIN).length - 1;
      if (occurrences > 1) throw new Error('PRIVACY_FENCE_RECONNECT_ASSERTION_DRIFT');
      if (occurrences === 1) { sql = sql.replace(RECONNECT_TRIGGER_PIN, RECONNECT_TRIGGER_PIN_WITH_PRIVACY); rewrites++; }
      return bindings === undefined ? knex.raw(sql) : knex.raw(sql, bindings);
    },
  } as unknown as Knex;
  await assertReconnect0220Postconditions(extended);
  if (rewrites !== 1) throw new Error('PRIVACY_FENCE_RECONNECT_ASSERTION_DRIFT');
  await knex.raw(PRIVACY_FENCE_POSTCONDITIONS);
}

const DUE_TENANTS = (topics: string) => `
    CREATE OR REPLACE FUNCTION public.list_due_shopify_privacy_tenants()
      RETURNS TABLE(shop_id integer)
      LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
      AS $$
        SELECT DISTINCT p.shop_id FROM public.shopify_privacy_requests p
        WHERE p.topic IN (${topics})
          AND p.status IN ('PENDING','FAILED','PROCESSING','REVIEW_REQUIRED')
          AND (p.deadline_at <= now()
            OR (p.status IN ('PENDING','FAILED') AND p.next_attempt_at <= now())
            OR (p.status = 'PROCESSING' AND p.lease_expires_at <= now())
            OR (p.status = 'REVIEW_REQUIRED' AND p.review_available_until <= now()))
          OR (p.status = 'ESCALATED' AND p.escalation_notified_at IS NULL
            AND (p.escalation_notice_next_at IS NULL OR p.escalation_notice_next_at <= now())
            AND (p.escalation_notice_lease_until IS NULL OR p.escalation_notice_lease_until <= now()))
      $$;`;

const markerStart = '/* PRIVACY_EXECUTOR_01_BEGIN */';
const markerEnd = '/* PRIVACY_EXECUTOR_01_END */';

async function extendGuard(knex: Knex, signature: string, exception: string,
  start = markerStart, end = markerEnd): Promise<void> {
  const result = await knex.raw('SELECT pg_get_functiondef(?::regprocedure) AS source', [signature]);
  const source = String(result.rows[0].source);
  if (source.includes(start) || !source.includes('BEGIN')) throw new Error('PRIVACY_GUARD_BASELINE_UNEXPECTED');
  // knex rewrites every '?' into a positional binding, even inside SQL literals.
  if (source.includes('?')) throw new Error('PRIVACY_GUARD_SOURCE_UNSUPPORTED');
  await knex.raw(source.replace('BEGIN', `BEGIN\n${start}\n${exception}\n${end}`));
}

async function restoreGuard(knex: Knex, signature: string,
  startMarker = markerStart, endMarker = markerEnd): Promise<void> {
  const result = await knex.raw('SELECT pg_get_functiondef(?::regprocedure) AS source', [signature]);
  const source = String(result.rows[0].source);
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker);
  if (start < 0 || end < start) throw new Error('PRIVACY_GUARD_RESTORE_UNEXPECTED');
  await knex.raw(source.slice(0, start) + source.slice(end + endMarker.length));
}


const SHOP_REDACTION = `
    CREATE FUNCTION public.execute_shopify_shop_redaction(p_request uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $shop$
    DECLARE tenant integer; receipt public.shopify_privacy_requests%ROWTYPE;
      t record; tbl text; pending text[]; done text[]; progressed boolean; n bigint; pass integer := 0;
      deleted jsonb := '{}'::jsonb; failures jsonb := '{}'::jsonb; residual jsonb := '{}'::jsonb;
      exclusive_users integer[]; shared_users integer; users_deleted bigint := 0;
      label_refs jsonb := '[]'::jsonb;
    BEGIN
      tenant := NULLIF(current_setting('app.current_tenant', true), '')::integer;
      IF tenant IS NULL THEN RAISE EXCEPTION 'PRIVACY_TENANT_REQUIRED'; END IF;
      SELECT * INTO receipt FROM public.shopify_privacy_requests
        WHERE id = p_request AND shop_id = tenant AND topic = 'shop/redact' FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'PRIVACY_REQUEST_NOT_AUTHORIZED'; END IF;
      IF receipt.status = 'COMPLETED' THEN RETURN 'COMPLETED'; END IF;
      IF receipt.db_redacted_at IS NOT NULL THEN RETURN 'DB_REDACTED_EXTERNAL_PENDING'; END IF;
      IF receipt.status NOT IN ('PENDING','FAILED','PROCESSING') THEN
        RAISE EXCEPTION 'PRIVACY_REQUEST_NOT_PROCESSABLE';
      END IF;
      -- D04/D05: shop identity, current-period request and fenced authority before any deletion.
      IF NOT public.privacy_request_in_current_epoch(receipt) THEN
        UPDATE public.shopify_privacy_requests SET status = 'ESCALATED',
          error_code = 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS', lease_expires_at = NULL, updated_at = now()
          WHERE id = p_request AND shop_id = tenant;
        RETURN 'ESCALATED_EPOCH_AMBIGUOUS';
      END IF;
      IF NOT public.privacy_shop_credentials_fenced(tenant) THEN
        UPDATE public.shopify_privacy_requests SET status = 'ESCALATED',
          error_code = 'SHOP_AUTHORITY_NOT_FENCED', lease_expires_at = NULL, updated_at = now()
          WHERE id = p_request AND shop_id = tenant;
        RETURN 'ESCALATED_NOT_FENCED';
      END IF;

      -- Exclusive: no tenant write straddles the erasure (fences hold the shared lock).
      PERFORM pg_advisory_xact_lock(hashtextextended('privacy_shop_erasure:' || tenant::text, 1076));
      INSERT INTO public.shopify_privacy_erasure_sessions (txid, erasing_tenant) VALUES (txid_current(), tenant);
      PERFORM set_config('sf.privacy_shop_erasure', tenant::text, true);

      SELECT COALESCE(array_agg(u.id) FILTER (WHERE public.privacy_user_has_other_authority(u.id) = false), ARRAY[]::integer[]),
             count(*) FILTER (WHERE public.privacy_user_has_other_authority(u.id) IS DISTINCT FROM false)
        INTO exclusive_users, shared_users FROM public.users u WHERE u.shop_id = tenant;

      -- Carrier-held label copies: keep the opaque provider references (no personal data)
      -- that a provider erasure request needs; the rows holding them are deleted below.
      SELECT COALESCE(jsonb_agg(DISTINCT jsonb_build_object('provider', a.provider_api,
               'object_id', a.provider_object_id)), '[]'::jsonb)
        INTO label_refs FROM public.carrier_label_purchase_attempts a
        WHERE a.shop_id = tenant AND a.provider_object_id IS NOT NULL;

      SELECT array_agg(c.relname::text ORDER BY c.relname) INTO pending
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace ns ON ns.oid = c.relnamespace
        JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attname = 'shop_id' AND NOT a.attisdropped
        WHERE ns.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relispartition
          AND c.relname <> ALL (${EXCLUDED_SQL});
      -- Dependency-safe order by fixed point: each table in its own subtransaction; a table
      -- blocked by a dependent row is retried after its dependants are gone.
      LOOP
        pass := pass + 1; progressed := false; done := ARRAY[]::text[];
        FOREACH tbl IN ARRAY pending LOOP
          BEGIN
            EXECUTE format('DELETE FROM public.%I WHERE shop_id = $1', tbl) USING tenant;
            GET DIAGNOSTICS n = ROW_COUNT;
            IF n > 0 THEN deleted := deleted || jsonb_build_object(tbl,
              COALESCE((deleted->>tbl)::bigint, 0) + n); END IF;
            done := done || tbl; progressed := true;
            failures := failures - tbl;
          EXCEPTION WHEN OTHERS THEN
            failures := failures || jsonb_build_object(tbl, SQLSTATE);
          END;
        END LOOP;
        pending := ARRAY(SELECT x FROM unnest(pending) x WHERE x <> ALL (done));
        EXIT WHEN cardinality(pending) = 0 OR NOT progressed OR pass > 64;
      END LOOP;

      BEGIN
        DELETE FROM public.users WHERE shop_id = tenant AND id = ANY (exclusive_users);
        GET DIAGNOSTICS users_deleted = ROW_COUNT;
      EXCEPTION WHEN OTHERS THEN failures := failures || jsonb_build_object('users', SQLSTATE);
      END;
      UPDATE public.shopify_privacy_requests SET customer_numeric_id = NULL
        WHERE shop_id = tenant AND customer_numeric_id IS NOT NULL;

      -- Post-state: every in-scope table re-counted; any remaining row is residual.
      FOR t IN SELECT c.relname::text AS relname
          FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace ns ON ns.oid = c.relnamespace
          JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attname = 'shop_id' AND NOT a.attisdropped
          WHERE ns.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relispartition
            AND c.relname <> ALL (${EXCLUDED_SQL}) LOOP
        BEGIN
          EXECUTE format('SELECT count(*) FROM public.%I WHERE shop_id = $1', t.relname) INTO n USING tenant;
        EXCEPTION WHEN OTHERS THEN n := -1;
        END;
        IF n <> 0 THEN residual := residual || jsonb_build_object(t.relname, n); END IF;
      END LOOP;
      IF EXISTS (SELECT 1 FROM public.users u WHERE u.shop_id = tenant AND u.id = ANY (exclusive_users)) THEN
        residual := residual || jsonb_build_object('users', 'exclusive_accounts_remaining');
      END IF;

      DELETE FROM public.shopify_privacy_erasure_sessions WHERE txid = txid_current();
      PERFORM set_config('sf.privacy_shop_erasure', '', true);

      IF residual <> '{}'::jsonb THEN
        -- Non-identifying operator signal: table names and counts only.
        RAISE NOTICE 'PRIVACY_SHOP_ERASURE_RESIDUAL % %', residual, failures;
        -- Partial deletion stays committed (it was authorized); never reported as done.
        UPDATE public.shopify_privacy_requests SET status = 'ESCALATED',
          error_code = 'SHOP_ERASURE_RESIDUAL', lease_expires_at = NULL, updated_at = now()
          WHERE id = p_request AND shop_id = tenant;
        RETURN 'ESCALATED_RESIDUAL';
      END IF;
      -- Minimal non-identifying evidence: table names and row counts only.
      INSERT INTO public.shopify_privacy_shop_erasures
        (shop_id, installation_id, installation_epoch, request_id, evidence)
        VALUES (tenant, receipt.installation_id, receipt.installation_epoch, receipt.id,
          jsonb_build_object('deleted_rows', deleted, 'exclusive_users_deleted', users_deleted,
            'shared_users_retained', shared_users, 'passes', pass,
            -- Retained: reconnect lifecycle and label-safety records. Schema-verified to hold
            -- no customer personal data (merchant/order identifiers and hashes only).
            'retained_non_personal_tables', ${sqlArray(ERASURE_RETAINED_PROTECTED)},
            'external_label_references', label_refs,
            'outstanding', ARRAY['historical_application_logs','external_label_files','backups'],
            'credentials_fenced', true));
      UPDATE public.shopify_privacy_requests SET status = 'ESCALATED',
        error_code = 'EXTERNAL_ERASURE_OUTSTANDING', db_redacted_at = now(),
        lease_expires_at = NULL, updated_at = now()
        WHERE id = p_request AND shop_id = tenant;
      RETURN 'DB_REDACTED_EXTERNAL_PENDING';
    END $shop$;
    REVOKE ALL ON FUNCTION public.execute_shopify_shop_redaction(uuid) FROM PUBLIC;
    GRANT CREATE ON SCHEMA public TO sf_privacy_executor;
    ALTER FUNCTION public.execute_shopify_shop_redaction(uuid) OWNER TO sf_privacy_executor;
    REVOKE CREATE ON SCHEMA public FROM sf_privacy_executor;
    GRANT EXECUTE ON FUNCTION public.execute_shopify_shop_redaction(uuid) TO sf_app;
`;

/** M3 grants, executor tenant policies and guard exceptions over the live erasure scope. */
async function setUpShopErasure(knex: Knex): Promise<void> {
  const tables = await knex.raw(`SELECT c.relname::text AS name, c.relrowsecurity AS rls,
      pg_catalog.format_type(a.atttypid, a.atttypmod) AS shop_type
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid AND a.attname = 'shop_id' AND NOT a.attisdropped
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relispartition
      AND c.relname <> ALL (${EXCLUDED_SQL}) ORDER BY 1`);
  const targets = [...tables.rows, { name: 'users', rls: true, shop_type: 'integer' }];
  for (const { name, rls, shop_type: type } of targets as Array<{ name: string; rls: boolean; shop_type: string }>) {
    const table = `public."${name.replace(/"/g, '""')}"`;
    const tenant = `shop_id = NULLIF(current_setting('app.current_tenant', true), '')::${type}`;
    await knex.raw(`GRANT DELETE ON ${table} TO sf_privacy_executor;
      GRANT SELECT (shop_id${name === 'users' ? ', id' : ''}) ON ${table} TO sf_privacy_executor`);
    if (rls) {
      await knex.raw(`CREATE POLICY privacy_erasure_select ON ${table} FOR SELECT TO sf_privacy_executor USING (${tenant});
        CREATE POLICY privacy_erasure_delete ON ${table} FOR DELETE TO sf_privacy_executor USING (${tenant})`);
    }
  }
  const guards = await knex.raw(`SELECT DISTINCT p.oid::regprocedure::text AS sig
    FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
    JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_catalog.pg_language l ON l.oid = p.prolang
    WHERE n.nspname = 'public' AND NOT t.tgisinternal AND (t.tgtype & 8) = 8 AND l.lanname = 'plpgsql'
      AND c.relname <> ALL (${sqlArray(ERASURE_RETAINED_PROTECTED)})
      AND p.proname <> ALL (${sqlArray(ERASURE_GUARD_SKIP)}) ORDER BY 1`);
  for (const { sig } of guards.rows as Array<{ sig: string }>) {
    await extendGuard(knex, sig, ERASURE_GUARD_EXCEPTION, erasureStart, erasureEnd);
  }
}

async function tearDownShopErasure(knex: Knex): Promise<void> {
  const guards = await knex.raw(`SELECT p.oid::regprocedure::text AS sig FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND position('PRIVACY_SHOP_ERASURE_BEGIN' in p.prosrc) > 0`);
  for (const { sig } of guards.rows as Array<{ sig: string }>) {
    await restoreGuard(knex, sig, erasureStart, erasureEnd);
  }
  const policies = await knex.raw(`SELECT polrelid::regclass::text AS tbl, polname FROM pg_catalog.pg_policy
    WHERE polname IN ('privacy_erasure_select','privacy_erasure_delete')`);
  for (const { tbl, polname } of policies.rows as Array<{ tbl: string; polname: string }>) {
    await knex.raw(`DROP POLICY ${polname} ON ${tbl}`);
  }
}

/** PRIVACY-EXECUTOR-01: no-login, RLS-bound customer redaction authority. */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(DUE_TENANTS("'customers/data_request','customers/redact','shop/redact'"));
  await knex.raw(`
    DO $role$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sf_privacy_executor') THEN
        CREATE ROLE sf_privacy_executor NOLOGIN NOSUPERUSER NOBYPASSRLS;
      END IF;
    END $role$;
    CREATE TABLE shopify_redacted_customers (
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      customer_hash char(64) NOT NULL CHECK (customer_hash ~ '^[0-9a-f]{64}$'),
      installation_id integer NOT NULL,
      installation_epoch bigint NOT NULL CHECK (installation_epoch >= 0),
      request_id uuid NOT NULL REFERENCES shopify_privacy_requests(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (shop_id, customer_hash, installation_id, installation_epoch)
    );
    CREATE TABLE shopify_redacted_order_links (
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      lasyncro_order_id uuid NOT NULL REFERENCES orders(lasyncro_order_id) ON DELETE CASCADE,
      customer_hash char(64) NOT NULL,
      installation_id integer NOT NULL,
      PRIMARY KEY (shop_id, lasyncro_order_id, installation_id)
    );
    ALTER TABLE shopify_privacy_requests ADD COLUMN db_redacted_at timestamptz,
      ADD COLUMN installation_epoch bigint, ADD COLUMN shopify_triggered_at timestamptz,
      -- SHA-256 of the HMAC-verified raw body: the signed anchor for cross-period replay.
      ADD COLUMN payload_sha256 char(64) CHECK (payload_sha256 ~ '^[0-9a-f]{64}$');
    CREATE INDEX shopify_privacy_requests_payload_digest_idx
      ON shopify_privacy_requests (shop_id, topic, payload_sha256);
    -- D05 installation epochs. credential_generation is NOT an epoch: it advances on every
    -- token rotation, re-auth and uninstall. Each recorded active->uninstalled transition
    -- closes a period; written by the uninstall handler in the fencing transaction.
    CREATE TABLE shopify_privacy_installation_markers (
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      installation_id integer NOT NULL,
      uninstalled_at timestamptz NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (installation_id, uninstalled_at)
    );
    ALTER TABLE shopify_privacy_installation_markers ENABLE ROW LEVEL SECURITY;
    ALTER TABLE shopify_privacy_installation_markers FORCE ROW LEVEL SECURITY;
    CREATE POLICY privacy_marker_tenant ON shopify_privacy_installation_markers
      USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer)
      WITH CHECK (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer);
    REVOKE ALL ON shopify_privacy_installation_markers FROM PUBLIC;
    GRANT SELECT, INSERT ON shopify_privacy_installation_markers TO sf_app;
    GRANT SELECT ON shopify_privacy_installation_markers TO sf_privacy_executor;
    -- M3: minimal non-identifying shop-erasure evidence; also the post-erasure write fence.
    CREATE TABLE shopify_privacy_shop_erasures (
      shop_id integer NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
      installation_id integer NOT NULL,
      installation_epoch bigint NOT NULL CHECK (installation_epoch >= 0),
      request_id uuid NOT NULL REFERENCES shopify_privacy_requests(id),
      erased_at timestamptz NOT NULL DEFAULT now(),
      evidence jsonb NOT NULL,
      PRIMARY KEY (shop_id, installation_id, installation_epoch)
    );
    ALTER TABLE shopify_privacy_shop_erasures ENABLE ROW LEVEL SECURITY;
    ALTER TABLE shopify_privacy_shop_erasures FORCE ROW LEVEL SECURITY;
    CREATE POLICY privacy_shop_erasure_tenant ON shopify_privacy_shop_erasures
      USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer)
      WITH CHECK (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer);
    REVOKE ALL ON shopify_privacy_shop_erasures FROM PUBLIC;
    GRANT SELECT ON shopify_privacy_shop_erasures TO sf_app;
    GRANT SELECT, INSERT ON shopify_privacy_shop_erasures TO sf_privacy_executor;
    -- Erasure session: inserted and removed inside the executor's own transaction, so it is
    -- never visible to any other transaction. Guards (also when run as a table owner by FK
    -- cascades) admit erasure deletes only while this transaction holds a session row.
    CREATE TABLE shopify_privacy_erasure_sessions (
      txid bigint PRIMARY KEY,
      erasing_tenant integer NOT NULL, -- not a tenant-data column: transaction-private, no RLS
      created_at timestamptz NOT NULL DEFAULT now()
    );
    REVOKE ALL ON shopify_privacy_erasure_sessions FROM PUBLIC;
    GRANT SELECT, INSERT, DELETE ON shopify_privacy_erasure_sessions TO sf_privacy_executor;

    -- Backfill: an installation already uninstalled has one closed period.
    INSERT INTO shopify_privacy_installation_markers (shop_id, installation_id, uninstalled_at)
      SELECT shop_id, id, uninstalled_at FROM shopify_app_installations WHERE uninstalled_at IS NOT NULL;
    ALTER TABLE shopify_redacted_customers ENABLE ROW LEVEL SECURITY;
    ALTER TABLE shopify_redacted_customers FORCE ROW LEVEL SECURITY;
    ALTER TABLE shopify_redacted_order_links ENABLE ROW LEVEL SECURITY;
    ALTER TABLE shopify_redacted_order_links FORCE ROW LEVEL SECURITY;
    CREATE POLICY privacy_customer_tenant ON shopify_redacted_customers
      USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer)
      WITH CHECK (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer);
    CREATE POLICY privacy_order_tenant ON shopify_redacted_order_links
      USING (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer)
      WITH CHECK (shop_id = NULLIF(current_setting('app.current_tenant', true), '')::integer);
    REVOKE ALL ON shopify_redacted_customers, shopify_redacted_order_links FROM PUBLIC;
    GRANT SELECT ON shopify_redacted_customers, shopify_redacted_order_links TO sf_app;
    GRANT USAGE ON SCHEMA public TO sf_privacy_executor;
    GRANT SELECT, INSERT ON shopify_redacted_customers, shopify_redacted_order_links TO sf_privacy_executor;
    GRANT SELECT ON shopify_privacy_requests, customers, orders,
      external_order_identity_map, integration_webhook_events, domain_events,
      order_shipment_tracking, parcel_tracking_events, carrier_label_purchase_attempts,
      order_delivery_commitments, order_reconciliation_intents,
      shopify_fulfillment_writebacks, pack_order_resolution_events TO sf_privacy_executor;
    GRANT UPDATE (status, attempt_count, next_attempt_at, lease_expires_at, error_code,
      customer_numeric_id, db_redacted_at, updated_at) ON shopify_privacy_requests TO sf_privacy_executor;
    GRANT UPDATE (external_customer_id, email, first_name, last_name) ON customers TO sf_privacy_executor;
    GRANT UPDATE (customer_hashed_id, shipping_name, shipping_address1,
      shipping_address2, shipping_city, shipping_zip, shipping_phone) ON orders TO sf_privacy_executor;
    GRANT UPDATE (payload) ON integration_webhook_events TO sf_privacy_executor;
    GRANT UPDATE (event_payload) ON domain_events TO sf_privacy_executor;
    GRANT UPDATE (tracking_number, tracking_url, label_url, label_pdf)
      ON order_shipment_tracking TO sf_privacy_executor;
    GRANT UPDATE (raw_payload, location) ON parcel_tracking_events TO sf_privacy_executor;
    GRANT UPDATE (outcome_detail, resolution_evidence, void_evidence,
      resolution_reason, void_reason) ON carrier_label_purchase_attempts TO sf_privacy_executor;
    GRANT UPDATE (shipping_lines, presented_name) ON order_delivery_commitments TO sf_privacy_executor;
    GRANT UPDATE (observed) ON order_reconciliation_intents TO sf_privacy_executor;
    GRANT UPDATE (request, outcome_detail) ON shopify_fulfillment_writebacks TO sf_privacy_executor;
    GRANT UPDATE (request, result) ON pack_order_resolution_events TO sf_privacy_executor;

    CREATE FUNCTION public.privacy_customer_hash(shop integer, numeric_id text) RETURNS char(64)
    LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, public AS $$
      SELECT encode(public.digest(convert_to(shop::text || ':' || numeric_id, 'UTF8'), 'sha256'), 'hex')::char(64)
    $$;
    REVOKE ALL ON FUNCTION public.privacy_customer_hash(integer,text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.privacy_customer_hash(integer,text) TO sf_app, sf_privacy_executor;

    -- D05 installation epoch: recorded uninstalls of the installation, minus one while it is
    -- still uninstalled (that period has not been superseded by a reinstall). Token rotation
    -- never changes it. Definer only to read the installation row (no table ACL change);
    -- NULL for an unknown installation or a caller whose tenant names another shop.
    CREATE FUNCTION public.privacy_installation_epoch(shop integer, inst integer) RETURNS bigint
    LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog, public AS $$${HELPER_EPOCH_BODY}$$;
    REVOKE ALL ON FUNCTION public.privacy_installation_epoch(integer,integer) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.privacy_installation_epoch(integer,integer) TO sf_app, sf_privacy_executor;

    -- Start of an epoch's period: the first reconnect sync intent after the uninstall that
    -- closed the previous period (the reinstall). NULL when unknowable: fail closed.
    CREATE FUNCTION public.privacy_epoch_start(shop integer, inst integer, epoch bigint) RETURNS timestamptz
    LANGUAGE sql STABLE STRICT SET search_path = pg_catalog, public AS $$
      SELECT CASE WHEN epoch = 0 THEN '-infinity'::timestamptz ELSE (
        SELECT min(e.event_time) FROM public.domain_events e
          WHERE e.shop_id = shop AND e.event_type = 'integration/sync_dispatch_requested'
            AND e.event_payload->>'installation_id' = inst::text
            -- Both supported reinstall paths commit this intent with the reinstall:
            -- the reconnect finalizer ('reconnect') and OAuth install/bootstrap ('install').
            AND e.event_payload->>'source' IN ('reconnect', 'install')
            AND e.event_time > (SELECT m.uninstalled_at FROM public.shopify_privacy_installation_markers m
              WHERE m.shop_id = shop AND m.installation_id = inst
              ORDER BY m.uninstalled_at OFFSET epoch - 1 LIMIT 1)) END
    $$;
    REVOKE ALL ON FUNCTION public.privacy_epoch_start(integer,integer,bigint) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.privacy_epoch_start(integer,integer,bigint) TO sf_privacy_executor;

    CREATE FUNCTION public.privacy_erasure_active(shop text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$${HELPER_ERASURE_ACTIVE_BODY}$$;
    REVOKE ALL ON FUNCTION public.privacy_erasure_active(text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.privacy_erasure_active(text) TO PUBLIC;

    -- Writers take the shared lock; the erasure takes it exclusively, so no in-flight write
    -- straddles an erasure and every later write sees the evidence row.
    CREATE FUNCTION public.privacy_shop_erased(shop integer) RETURNS boolean
    LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $erased$
    BEGIN
      PERFORM pg_advisory_xact_lock_shared(hashtextextended('privacy_shop_erasure:' || shop::text, 1076));
      RETURN EXISTS (SELECT 1 FROM public.shopify_privacy_shop_erasures e
        WHERE e.shop_id = shop
          AND e.installation_epoch = COALESCE(public.privacy_installation_epoch(shop, e.installation_id), e.installation_epoch));
    END $erased$;
    REVOKE ALL ON FUNCTION public.privacy_shop_erased(integer) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.privacy_shop_erased(integer) TO sf_app, sf_privacy_executor;

    -- D04 precondition: every installation of the shop uninstalled and every credential's
    -- tokens already cleared by the uninstall hard-fence. Read-only, tenant-bound.
    CREATE FUNCTION public.privacy_shop_credentials_fenced(shop integer) RETURNS boolean
    LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog, public AS $$${HELPER_FENCED_BODY}$$;
    REVOKE ALL ON FUNCTION public.privacy_shop_credentials_fenced(integer) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.privacy_shop_credentials_fenced(integer) TO sf_privacy_executor;

    -- Shared-account protection: tenant RLS hides other shops' memberships, so this narrow
    -- read-only boolean answers only for a user linked to the current tenant (NULL otherwise).
    CREATE FUNCTION public.privacy_user_has_other_authority(p_user integer) RETURNS boolean
    LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path = pg_catalog, public AS $$${HELPER_OTHER_AUTHORITY_BODY}$$;
    REVOKE ALL ON FUNCTION public.privacy_user_has_other_authority(integer) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.privacy_user_has_other_authority(integer) TO sf_privacy_executor;

    -- Shared request gate (D05): the request must carry the epoch snapshotted at ingress and
    -- Shopify's trigger time; both must place it in the installation's current period.
    CREATE FUNCTION public.privacy_request_in_current_epoch(r public.shopify_privacy_requests) RETURNS boolean
    LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $gate$
    DECLARE now_epoch bigint; started timestamptz;
    BEGIN
      -- X-Shopify-Triggered-At is not covered by the HMAC. It may only narrow authority:
      -- destructive work also requires the server-observed receipt time inside the period,
      -- a bounded header skew, and a signed-body digest never received in an earlier period.
      IF r.installation_id IS NULL OR r.installation_epoch IS NULL OR r.shopify_triggered_at IS NULL
         OR r.payload_sha256 IS NULL OR r.created_at IS NULL THEN
        RETURN false;
      END IF;
      now_epoch := public.privacy_installation_epoch(r.shop_id, r.installation_id);
      IF now_epoch IS DISTINCT FROM r.installation_epoch THEN RETURN false; END IF;
      started := public.privacy_epoch_start(r.shop_id, r.installation_id, now_epoch);
      IF started IS NULL OR r.created_at <= started OR r.shopify_triggered_at <= started
         OR r.shopify_triggered_at > r.created_at + interval '5 minutes' THEN
        RETURN false;
      END IF;
      RETURN NOT EXISTS (SELECT 1 FROM public.shopify_privacy_requests o
        WHERE o.shop_id = r.shop_id AND o.topic = r.topic AND o.payload_sha256 = r.payload_sha256
          AND o.id <> r.id AND (o.installation_epoch IS NULL OR o.installation_epoch < r.installation_epoch
            OR o.created_at <= started));
    END $gate$;
    REVOKE ALL ON FUNCTION public.privacy_request_in_current_epoch(public.shopify_privacy_requests) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.privacy_request_in_current_epoch(public.shopify_privacy_requests) TO sf_privacy_executor;

    -- Shopify Order/Customer resource keys that carry personal data, wherever nested.
    CREATE FUNCTION public.privacy_is_pii_key(k text) RETURNS boolean
    LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
      SELECT lower(k) ~ '^(customer|customer_id|customerid|customer_hashed_id|customer_hash|first_{0,1}name|last_{0,1}name|full_{0,1}name|recipient(_name){0,1}|company|shipping_{0,1}address|billing_{0,1}address|default_address|addresses|destination|address[12]{0,1}|city|zip|postal_{0,1}code|province(_code){0,1}|latitude|longitude|note|notes|note_attributes|properties|client_details|browser_ip|user_agent|landing_site(_ref){0,1}|referring_site|cart_token|checkout_token|token|tracking_{0,1}(url|urls|number|numbers)|label_{0,1}url|access_{0,1}token|api_{0,1}key|authorization|password|secret)$'
        OR lower(k) ~ '(^|_)(email|phone|ip)($|_)'
    $$;
    REVOKE ALL ON FUNCTION public.privacy_is_pii_key(text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.privacy_is_pii_key(text) TO sf_app, sf_privacy_executor;

    -- Identity values (not business codes such as currency) found inside PII subtrees.
    CREATE FUNCTION public.privacy_collect_identity(value jsonb, under_pii boolean, leaf_key text)
      RETURNS text[] LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public AS $collect$
    DECLARE k text; v jsonb; out text[] := ARRAY[]::text[];
    BEGIN
      IF value IS NULL THEN RETURN out; END IF;
      IF jsonb_typeof(value) = 'object' THEN
        FOR k, v IN SELECT x.key, x.value FROM jsonb_each(value) AS x LOOP
          out := out || public.privacy_collect_identity(v, under_pii OR public.privacy_is_pii_key(k), k);
        END LOOP;
      ELSIF jsonb_typeof(value) = 'array' THEN
        FOR v IN SELECT x.value FROM jsonb_array_elements(value) AS x LOOP
          out := out || public.privacy_collect_identity(v, under_pii, leaf_key);
        END LOOP;
      ELSIF jsonb_typeof(value) = 'string' AND under_pii
        AND lower(COALESCE(leaf_key, '')) ~ '^(email|contact_email|phone|first_{0,1}name|last_{0,1}name|full_{0,1}name|name|recipient(_name){0,1}|company|address[12]|value)$'
        AND length(btrim(value #>> '{}')) >= 3 THEN
        out := out || (value #>> '{}');
      END IF;
      RETURN out;
    END $collect$;
    REVOKE ALL ON FUNCTION public.privacy_collect_identity(jsonb,boolean,text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.privacy_collect_identity(jsonb,boolean,text) TO sf_privacy_executor;

    CREATE FUNCTION public.privacy_identity_digest(v text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog, public AS $$
      SELECT encode(public.digest(convert_to(lower(btrim(v)), 'UTF8'), 'sha256'), 'hex')
    $$;
    REVOKE ALL ON FUNCTION public.privacy_identity_digest(text) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.privacy_identity_digest(text) TO sf_app, sf_privacy_executor;

    -- Three layers: (1) PII keys removed at any depth; (2) string leaves whose digest
    -- matches the redacted customer's identity values (transaction-local digests set
    -- by the executor only, never persisted) removed under any key; (3) e-mail
    -- addresses inside any remaining free text replaced.
    CREATE FUNCTION public.privacy_scrub_jsonb(value jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE STRICT SET search_path = pg_catalog, public AS $scrub$
    DECLARE key text; item jsonb; output jsonb; digests text; scrubbed jsonb; text_value text; token text;
    BEGIN
      IF jsonb_typeof(value) = 'object' THEN
        output := '{}'::jsonb;
        FOR key, item IN SELECT k, v FROM jsonb_each(value) AS x(k,v) LOOP
          IF public.privacy_is_pii_key(key) THEN CONTINUE; END IF;
          scrubbed := public.privacy_scrub_jsonb(item);
          IF scrubbed IS NULL THEN CONTINUE; END IF;
          output := output || jsonb_build_object(key, scrubbed);
        END LOOP;
        RETURN output;
      ELSIF jsonb_typeof(value) = 'array' THEN
        RETURN (SELECT COALESCE(jsonb_agg(e.s), '[]'::jsonb) FROM (
          SELECT public.privacy_scrub_jsonb(x.value) AS s FROM jsonb_array_elements(value)
            WITH ORDINALITY AS x(value, n) ORDER BY x.n) e WHERE e.s IS NOT NULL);
      ELSIF jsonb_typeof(value) = 'string' THEN
        digests := NULLIF(current_setting('sf.privacy_identity_digests', true), '');
        IF digests IS NOT NULL AND public.privacy_identity_digest(value #>> '{}')
            = ANY(string_to_array(digests, ',')) THEN
          RETURN NULL;
        END IF;
        text_value := regexp_replace(value #>> '{}',
          '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+[.][A-Za-z]{2,}', '[redacted]', 'g');
        IF digests IS NOT NULL THEN
          -- Identity embedded in free text: phone-like runs matched on their digits, then
          -- any word of the redacted customer's identity values.
          FOR token IN SELECT DISTINCT m[1] FROM regexp_matches(text_value, '([+0-9][0-9 ().-]{5,}[0-9])', 'g') AS m LOOP
            IF public.privacy_identity_digest(regexp_replace(token, '[^0-9]', '', 'g'))
                = ANY(string_to_array(digests, ',')) THEN
              text_value := replace(text_value, token, '[redacted]');
            END IF;
          END LOOP;
          FOR token IN SELECT DISTINCT m[1] FROM regexp_matches(text_value, '([[:alnum:]]{3,})', 'g') AS m LOOP
            IF public.privacy_identity_digest(token) = ANY(string_to_array(digests, ',')) THEN
              text_value := regexp_replace(text_value, '\\m' || token || '\\M', '[redacted]', 'gi');
            END IF;
          END LOOP;
        END IF;
        RETURN to_jsonb(text_value);
      END IF;
      RETURN value;
    END;
    $scrub$;
    REVOKE ALL ON FUNCTION public.privacy_scrub_jsonb(jsonb) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.privacy_scrub_jsonb(jsonb) TO sf_app, sf_privacy_executor;

    CREATE FUNCTION public.privacy_order_customer_hash(p_shop integer, p_order uuid)
      RETURNS char(64) LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
      SELECT COALESCE(
        (SELECT l.customer_hash FROM public.shopify_redacted_order_links l
          WHERE l.shop_id = p_shop AND l.lasyncro_order_id = p_order LIMIT 1),
        (SELECT o.customer_hashed_id::char(64) FROM public.orders o
          WHERE o.shop_id = p_shop AND o.lasyncro_order_id = p_order LIMIT 1))
    $$;
    REVOKE ALL ON FUNCTION public.privacy_order_customer_hash(integer,uuid) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION public.privacy_order_customer_hash(integer,uuid) TO sf_app, sf_privacy_executor;

    CREATE FUNCTION public.privacy_customer_write_fence() RETURNS trigger
    LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $fence$
    DECLARE target_hash text;
    BEGIN
      IF public.privacy_shop_erased(NEW.shop_id) THEN RAISE EXCEPTION 'PRIVACY_SHOP_ERASED'; END IF;
      target_hash := NEW.external_customer_id;
      IF target_hash IS NULL THEN RETURN NEW; END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(NEW.shop_id::text || ':' || target_hash, 1076));
      IF EXISTS (SELECT 1 FROM public.shopify_redacted_customers t
          WHERE t.shop_id = NEW.shop_id AND t.customer_hash = target_hash
            AND t.installation_epoch = COALESCE(public.privacy_installation_epoch(NEW.shop_id, t.installation_id), t.installation_epoch)) THEN
        NEW.external_customer_id := NULL; NEW.email := NULL;
        NEW.first_name := NULL; NEW.last_name := NULL;
      END IF;
      RETURN NEW;
    END $fence$;
    CREATE TRIGGER privacy_customer_write_fence BEFORE INSERT OR UPDATE ON customers
      FOR EACH ROW EXECUTE FUNCTION public.privacy_customer_write_fence();

    CREATE FUNCTION public.privacy_order_write_fence() RETURNS trigger
    LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $fence$
    DECLARE target_hash char(64);
    BEGIN
      IF public.privacy_shop_erased(NEW.shop_id) THEN RAISE EXCEPTION 'PRIVACY_SHOP_ERASED'; END IF;
      target_hash := COALESCE(NEW.customer_hashed_id::char(64),
        public.privacy_order_customer_hash(NEW.shop_id, NEW.lasyncro_order_id));
      IF target_hash IS NULL THEN RETURN NEW; END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(NEW.shop_id::text || ':' || target_hash, 1076));
      IF EXISTS (SELECT 1 FROM public.shopify_redacted_customers t
          WHERE t.shop_id = NEW.shop_id AND t.customer_hash = target_hash
            AND t.installation_epoch = COALESCE(public.privacy_installation_epoch(NEW.shop_id, t.installation_id), t.installation_epoch)) THEN
        NEW.customer_hashed_id := NULL;
        NEW.shipping_name := NULL; NEW.shipping_address1 := NULL;
        NEW.shipping_address2 := NULL; NEW.shipping_city := NULL;
        NEW.shipping_zip := NULL; NEW.shipping_phone := NULL;
      END IF;
      RETURN NEW;
    END $fence$;
    CREATE TRIGGER privacy_order_write_fence BEFORE INSERT OR UPDATE ON orders
      FOR EACH ROW EXECUTE FUNCTION public.privacy_order_write_fence();

    CREATE FUNCTION public.privacy_event_write_fence() RETURNS trigger
    LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $fence$${EVENT_FENCE_BODY}$fence$;
    CREATE TRIGGER privacy_integration_event_fence BEFORE INSERT OR UPDATE ON integration_webhook_events
      FOR EACH ROW EXECUTE FUNCTION public.privacy_event_write_fence();
    CREATE TRIGGER privacy_domain_event_fence BEFORE INSERT OR UPDATE ON domain_events
      FOR EACH ROW EXECUTE FUNCTION public.privacy_event_write_fence();

    CREATE FUNCTION public.privacy_order_payload_write_fence() RETURNS trigger
    LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $fence$
    DECLARE target_hash char(64); record_json jsonb; field text;
    BEGIN
      target_hash := public.privacy_order_customer_hash(NEW.shop_id, NEW.lasyncro_order_id);
      IF target_hash IS NULL THEN RETURN NEW; END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended(NEW.shop_id::text || ':' || target_hash, 1076));
      IF NOT EXISTS (SELECT 1 FROM public.shopify_redacted_customers t
          WHERE t.shop_id = NEW.shop_id AND t.customer_hash = target_hash
            AND t.installation_epoch = COALESCE(public.privacy_installation_epoch(NEW.shop_id, t.installation_id), t.installation_epoch)) THEN RETURN NEW; END IF;
      record_json := to_jsonb(NEW);
      FOREACH field IN ARRAY ARRAY['request','result','raw_payload','outcome_detail',
        'resolution_evidence','void_evidence','shipping_lines','observed',
        'measurement_snapshot','selection_snapshot'] LOOP
        IF jsonb_typeof(record_json->field) IN ('object','array') THEN
          record_json := jsonb_set(record_json, ARRAY[field],
            public.privacy_scrub_jsonb(record_json->field));
        END IF;
      END LOOP;
      FOREACH field IN ARRAY ARRAY['tracking_number','tracking_url','label_url','label_pdf',
        'location','presented_name','resolution_reason','void_reason'] LOOP
        IF record_json->field IS NOT NULL THEN
          record_json := jsonb_set(record_json, ARRAY[field], 'null'::jsonb);
        END IF;
      END LOOP;
      IF TG_TABLE_NAME = 'shopify_fulfillment_writebacks' THEN
        record_json := jsonb_set(record_json, '{outcome_detail}', 'null'::jsonb);
      END IF;
      NEW := jsonb_populate_record(NEW, record_json);
      RETURN NEW;
    END $fence$;
    CREATE TRIGGER privacy_shipment_fence BEFORE INSERT OR UPDATE ON order_shipment_tracking
      FOR EACH ROW EXECUTE FUNCTION public.privacy_order_payload_write_fence();
    CREATE TRIGGER privacy_parcel_fence BEFORE INSERT OR UPDATE ON parcel_tracking_events
      FOR EACH ROW EXECUTE FUNCTION public.privacy_order_payload_write_fence();
    CREATE TRIGGER privacy_carrier_attempt_fence BEFORE INSERT OR UPDATE ON carrier_label_purchase_attempts
      FOR EACH ROW EXECUTE FUNCTION public.privacy_order_payload_write_fence();
    CREATE TRIGGER privacy_commitment_fence BEFORE INSERT OR UPDATE ON order_delivery_commitments
      FOR EACH ROW EXECUTE FUNCTION public.privacy_order_payload_write_fence();
    CREATE TRIGGER privacy_reconciliation_fence BEFORE INSERT OR UPDATE ON order_reconciliation_intents
      FOR EACH ROW EXECUTE FUNCTION public.privacy_order_payload_write_fence();
    CREATE TRIGGER privacy_writeback_fence BEFORE INSERT OR UPDATE ON shopify_fulfillment_writebacks
      FOR EACH ROW EXECUTE FUNCTION public.privacy_order_payload_write_fence();
    CREATE TRIGGER privacy_pack_resolution_fence BEFORE INSERT OR UPDATE ON pack_order_resolution_events
      FOR EACH ROW EXECUTE FUNCTION public.privacy_order_payload_write_fence();
  `);

  await extendGuard(knex, 'public.prevent_domain_event_mutation()', `
    IF TG_OP = 'UPDATE' AND current_user = 'sf_privacy_executor'
      AND to_jsonb(NEW) - 'event_payload' = to_jsonb(OLD) - 'event_payload'
      AND NEW.event_payload = public.privacy_scrub_jsonb(OLD.event_payload)
    THEN RETURN NEW; END IF;`);
  await extendGuard(knex, 'public.guard_pack_order_resolution_event()', `
    IF TG_OP = 'UPDATE' AND current_user = 'sf_privacy_executor'
      AND EXISTS (SELECT 1 FROM public.shopify_redacted_order_links l
        WHERE l.shop_id = OLD.shop_id AND l.lasyncro_order_id = OLD.lasyncro_order_id)
      AND to_jsonb(NEW) - ARRAY['request','result'] = to_jsonb(OLD) - ARRAY['request','result']
      AND NEW.request = public.privacy_scrub_jsonb(OLD.request)
      AND NEW.result = public.privacy_scrub_jsonb(OLD.result)
    THEN RETURN NEW; END IF;`);
  await extendGuard(knex, 'public.guard_shopify_fulfillment_writebacks()', `
    IF TG_OP = 'UPDATE' AND current_user = 'sf_privacy_executor'
      AND EXISTS (SELECT 1 FROM public.shopify_redacted_order_links l
        WHERE l.shop_id = OLD.shop_id AND l.lasyncro_order_id = OLD.lasyncro_order_id)
      AND to_jsonb(NEW) - ARRAY['request','outcome_detail']
        = to_jsonb(OLD) - ARRAY['request','outcome_detail']
      AND NEW.request = public.privacy_scrub_jsonb(OLD.request)
      AND NEW.outcome_detail IS NULL
    THEN RETURN NEW; END IF;`);
  await extendGuard(knex, 'public.guard_carrier_label_purchase_attempts()', `
    IF TG_OP = 'UPDATE' AND current_user = 'sf_privacy_executor'
      AND EXISTS (SELECT 1 FROM public.shopify_redacted_order_links l
        WHERE l.shop_id = OLD.shop_id AND l.lasyncro_order_id = OLD.lasyncro_order_id)
      AND to_jsonb(NEW) - ARRAY['outcome_detail','resolution_evidence','void_evidence','resolution_reason','void_reason']
        = to_jsonb(OLD) - ARRAY['outcome_detail','resolution_evidence','void_evidence','resolution_reason','void_reason']
      AND NEW.outcome_detail IS NOT DISTINCT FROM public.privacy_scrub_jsonb(OLD.outcome_detail)
      AND NEW.resolution_evidence IS NOT DISTINCT FROM public.privacy_scrub_jsonb(OLD.resolution_evidence)
      AND NEW.void_evidence IS NOT DISTINCT FROM public.privacy_scrub_jsonb(OLD.void_evidence)
      AND NEW.resolution_reason IS NULL AND NEW.void_reason IS NULL
    THEN RETURN NEW; END IF;`);

  await knex.raw(`
    CREATE FUNCTION public.execute_shopify_customer_redaction(p_request uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $redact$
    DECLARE tenant integer; receipt public.shopify_privacy_requests%ROWTYPE;
      target_hash char(64); order_ids uuid[]; external_ids text[];
      identity text[];
    BEGIN
      tenant := NULLIF(current_setting('app.current_tenant', true), '')::integer;
      IF tenant IS NULL THEN RAISE EXCEPTION 'PRIVACY_TENANT_REQUIRED'; END IF;
      SELECT * INTO receipt FROM public.shopify_privacy_requests
        WHERE id = p_request AND shop_id = tenant AND topic = 'customers/redact'
        FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'PRIVACY_REQUEST_NOT_AUTHORIZED'; END IF;
      IF receipt.status = 'COMPLETED' THEN RETURN 'COMPLETED'; END IF;
      -- Database redaction already evidenced: never repeat the mutations.
      IF receipt.db_redacted_at IS NOT NULL THEN RETURN 'DB_REDACTED_EXTERNAL_PENDING'; END IF;
      IF receipt.status NOT IN ('PENDING','FAILED','PROCESSING')
        OR receipt.customer_numeric_id IS NULL OR receipt.installation_id IS NULL THEN
        RAISE EXCEPTION 'PRIVACY_REQUEST_NOT_PROCESSABLE';
      END IF;
      -- D05: only a request placed in the installation's current period may erase or fence.
      -- Historical, delayed or cross-reinstall requests stay escalated, unmutated.
      IF NOT public.privacy_request_in_current_epoch(receipt) THEN
        UPDATE public.shopify_privacy_requests SET status = 'ESCALATED',
          error_code = 'PRIVACY_INSTALLATION_EPOCH_AMBIGUOUS', lease_expires_at = NULL,
          updated_at = now() WHERE id = p_request AND shop_id = tenant;
        RETURN 'ESCALATED_EPOCH_AMBIGUOUS';
      END IF;
      target_hash := public.privacy_customer_hash(tenant, receipt.customer_numeric_id);
      PERFORM pg_advisory_xact_lock(hashtextextended(tenant::text || ':' || target_hash, 1076));
      INSERT INTO public.shopify_redacted_customers
        (shop_id, customer_hash, installation_id, installation_epoch, request_id)
        VALUES (tenant, target_hash, receipt.installation_id, receipt.installation_epoch, receipt.id)
        ON CONFLICT DO NOTHING;
      INSERT INTO public.shopify_redacted_order_links
        (shop_id, lasyncro_order_id, customer_hash, installation_id)
        SELECT tenant, o.lasyncro_order_id, target_hash, receipt.installation_id
          FROM public.orders o
          WHERE o.shop_id = tenant AND o.customer_hashed_id = target_hash
        ON CONFLICT DO NOTHING;
      SELECT COALESCE(array_agg(l.lasyncro_order_id), ARRAY[]::uuid[])
        INTO order_ids FROM public.shopify_redacted_order_links l
        WHERE l.shop_id = tenant AND l.customer_hash = target_hash;
      SELECT COALESCE(array_agg(m.external_order_id), ARRAY[]::text[])
        INTO external_ids FROM public.external_order_identity_map m
        WHERE m.shop_id = tenant AND m.platform = 'shopify'
          AND m.lasyncro_order_id = ANY(order_ids);

      -- Identity values of this customer only, gathered before erasure, used as
      -- transaction-local digests so copies under any key are also removed.
      SELECT COALESCE(array_agg(DISTINCT x) FILTER (WHERE length(btrim(x)) >= 3), ARRAY[]::text[])
        INTO identity FROM (
          SELECT unnest(ARRAY[c.email, c.first_name, c.last_name,
            btrim(COALESCE(c.first_name,'') || ' ' || COALESCE(c.last_name,''))]) AS x
            FROM public.customers c WHERE c.shop_id = tenant AND c.external_customer_id = target_hash
          UNION ALL
          SELECT unnest(ARRAY[o.shipping_name, o.shipping_address1, o.shipping_address2, o.shipping_phone])
            FROM public.orders o WHERE o.shop_id = tenant AND o.lasyncro_order_id = ANY(order_ids)
          UNION ALL
          SELECT unnest(public.privacy_collect_identity(e.payload, false, NULL))
            FROM public.integration_webhook_events e
            WHERE e.shop_id = tenant AND e.integration = 'shopify' AND (
              e.payload #>> '{customer,id}' IN (receipt.customer_numeric_id,
                'gid://shopify/Customer/' || receipt.customer_numeric_id)
              OR e.payload->>'order_id' = ANY(external_ids)
              OR (e.event_type LIKE 'orders/%' AND e.payload->>'id' = ANY(external_ids)))
          UNION ALL
          SELECT unnest(public.privacy_collect_identity(e.event_payload, false, NULL))
            FROM public.domain_events e
            WHERE e.shop_id = tenant AND (
              e.event_payload #>> '{customer,id}' IN (receipt.customer_numeric_id,
                'gid://shopify/Customer/' || receipt.customer_numeric_id)
              OR e.event_payload->>'order_id' = ANY(external_ids)
              OR ((e.event_type LIKE 'orders/%' OR e.event_type LIKE 'orders.%')
                AND e.event_payload->>'id' = ANY(external_ids)))) ids;
      -- Digests only (never plaintext): whole values, each word of 3+ characters and the
      -- digits of phone-like values, so identity embedded in free text is also matched.
      PERFORM set_config('sf.privacy_identity_digests',
        (SELECT COALESCE(string_agg(DISTINCT public.privacy_identity_digest(t), ','), '')
           FROM (SELECT x AS t FROM unnest(identity) AS x
                 UNION SELECT w[1] FROM unnest(identity) AS x,
                   LATERAL regexp_matches(x, '([[:alnum:]]{3,})', 'g') AS w
                 UNION SELECT regexp_replace(x, '[^0-9]', '', 'g') FROM unnest(identity) AS x
                   WHERE length(regexp_replace(x, '[^0-9]', '', 'g')) >= 7) tokens
           WHERE t IS NOT NULL AND t <> ''), true);

      UPDATE public.customers SET external_customer_id = NULL, email = NULL,
        first_name = NULL, last_name = NULL
        WHERE shop_id = tenant AND external_customer_id = target_hash;
      UPDATE public.orders SET customer_hashed_id = NULL, shipping_name = NULL,
        shipping_address1 = NULL, shipping_address2 = NULL, shipping_city = NULL,
        shipping_zip = NULL, shipping_phone = NULL
        WHERE shop_id = tenant AND lasyncro_order_id = ANY(order_ids);

      UPDATE public.integration_webhook_events e
        SET payload = public.privacy_scrub_jsonb(e.payload)
        WHERE e.shop_id = tenant AND e.integration = 'shopify' AND (
          e.payload #>> '{customer,id}' IN (receipt.customer_numeric_id,
            'gid://shopify/Customer/' || receipt.customer_numeric_id)
          OR e.payload #>> '{customer,hashedId}' = target_hash
          OR e.payload->>'order_id' = ANY(external_ids)
          OR e.payload #>> '{order,id}' = ANY(external_ids)
          OR (e.event_type LIKE 'orders/%' AND e.payload->>'id' = ANY(external_ids)));
      UPDATE public.domain_events e
        SET event_payload = public.privacy_scrub_jsonb(e.event_payload)
        WHERE e.shop_id = tenant AND (
          e.event_payload #>> '{customer,id}' IN (receipt.customer_numeric_id,
            'gid://shopify/Customer/' || receipt.customer_numeric_id)
          OR e.event_payload #>> '{customer,hashedId}' = target_hash
          OR e.event_payload->>'order_id' = ANY(external_ids)
          OR e.event_payload #>> '{order,id}' = ANY(external_ids)
          OR ((e.event_type LIKE 'orders/%' OR e.event_type LIKE 'orders.%')
            AND e.event_payload->>'id' = ANY(external_ids)));

      UPDATE public.order_shipment_tracking SET tracking_number = NULL,
        tracking_url = NULL, label_url = NULL, label_pdf = NULL
        WHERE shop_id = tenant AND lasyncro_order_id = ANY(order_ids);
      UPDATE public.parcel_tracking_events SET raw_payload = public.privacy_scrub_jsonb(raw_payload),
        location = NULL WHERE shop_id = tenant AND lasyncro_order_id = ANY(order_ids);
      UPDATE public.carrier_label_purchase_attempts
        SET outcome_detail = public.privacy_scrub_jsonb(outcome_detail),
          resolution_evidence = public.privacy_scrub_jsonb(resolution_evidence),
          void_evidence = public.privacy_scrub_jsonb(void_evidence),
          resolution_reason = NULL, void_reason = NULL
        WHERE shop_id = tenant AND lasyncro_order_id = ANY(order_ids);
      UPDATE public.order_delivery_commitments
        SET shipping_lines = public.privacy_scrub_jsonb(shipping_lines), presented_name = NULL
        WHERE shop_id = tenant AND lasyncro_order_id = ANY(order_ids);
      UPDATE public.order_reconciliation_intents
        SET observed = public.privacy_scrub_jsonb(observed)
        WHERE shop_id = tenant AND lasyncro_order_id = ANY(order_ids);
      UPDATE public.shopify_fulfillment_writebacks
        SET request = public.privacy_scrub_jsonb(request), outcome_detail = NULL
        WHERE shop_id = tenant AND lasyncro_order_id = ANY(order_ids);
      UPDATE public.pack_order_resolution_events
        SET request = public.privacy_scrub_jsonb(request),
          result = public.privacy_scrub_jsonb(result)
        WHERE shop_id = tenant AND lasyncro_order_id = ANY(order_ids);

      IF EXISTS (SELECT 1 FROM public.customers c WHERE c.shop_id = tenant
          AND c.external_customer_id = target_hash)
        OR EXISTS (SELECT 1 FROM public.orders o WHERE o.shop_id = tenant
          AND o.lasyncro_order_id = ANY(order_ids) AND (o.customer_hashed_id IS NOT NULL
            OR o.shipping_name IS NOT NULL OR o.shipping_address1 IS NOT NULL
            OR o.shipping_phone IS NOT NULL)) THEN
        RAISE EXCEPTION 'PRIVACY_POST_STATE_INCOMPLETE';
      END IF;
      PERFORM set_config('sf.privacy_identity_digests', '', true);
      -- Database redaction is evidenced, but D02/D06 stores (historical application
      -- logs, externally hosted label files, backups) are not erased here: never COMPLETED.
      UPDATE public.shopify_privacy_requests SET status = 'ESCALATED',
        error_code = 'EXTERNAL_ERASURE_OUTSTANDING', db_redacted_at = now(),
        customer_numeric_id = NULL, lease_expires_at = NULL,
        updated_at = now() WHERE id = p_request AND shop_id = tenant;
      RETURN 'DB_REDACTED_EXTERNAL_PENDING';
    END $redact$;
    REVOKE ALL ON FUNCTION public.execute_shopify_customer_redaction(uuid) FROM PUBLIC;
    GRANT CREATE ON SCHEMA public TO sf_privacy_executor;
    ALTER FUNCTION public.execute_shopify_customer_redaction(uuid) OWNER TO sf_privacy_executor;
    REVOKE CREATE ON SCHEMA public FROM sf_privacy_executor;
    GRANT EXECUTE ON FUNCTION public.execute_shopify_customer_redaction(uuid) TO sf_app;
    REVOKE ALL ON FUNCTION public.privacy_event_write_fence(), public.privacy_customer_write_fence(),
      public.privacy_order_write_fence(), public.privacy_order_payload_write_fence() FROM PUBLIC;
  `);
  await setUpShopErasure(knex);
  await knex.raw(SHOP_REDACTION);
  await knex.raw(`CREATE FUNCTION public.privacy_erased_shop_write_fence() RETURNS trigger
    LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $wf$${ERASED_WRITE_FENCE_BODY}$wf$;
    REVOKE ALL ON FUNCTION public.privacy_erased_shop_write_fence() FROM PUBLIC`);
  const fenced = await knex.raw(`SELECT t.relname FROM (${ERASED_FENCE_TABLES_SQL}) t ORDER BY 1`);
  for (const { relname } of fenced.rows as Array<{ relname: string }>) {
    await knex.raw(`CREATE TRIGGER privacy_erased_shop_write_fence BEFORE INSERT ON public.?? FOR EACH ROW
      EXECUTE FUNCTION public.privacy_erased_shop_write_fence()`, [relname]);
  }
  await assertSecurityPostconditions(knex);
}

export async function down(knex: Knex): Promise<void> {
  const fenced = await knex.raw(`SELECT c.relname FROM pg_catalog.pg_trigger g JOIN pg_catalog.pg_class c ON c.oid = g.tgrelid
    WHERE g.tgname = 'privacy_erased_shop_write_fence' AND NOT g.tgisinternal AND g.tgparentid = 0`);
  for (const { relname } of fenced.rows as Array<{ relname: string }>) {
    await knex.raw('DROP TRIGGER privacy_erased_shop_write_fence ON public.??', [relname]);
  }
  await knex.raw('DROP FUNCTION IF EXISTS public.privacy_erased_shop_write_fence()');
  await knex.raw('DROP FUNCTION IF EXISTS public.execute_shopify_shop_redaction(uuid)');
  await tearDownShopErasure(knex);
  await knex.raw('DROP FUNCTION IF EXISTS public.execute_shopify_customer_redaction(uuid)');
  await knex.raw(DUE_TENANTS("'customers/data_request'"));
  await restoreGuard(knex, 'public.guard_carrier_label_purchase_attempts()');
  await restoreGuard(knex, 'public.guard_shopify_fulfillment_writebacks()');
  await restoreGuard(knex, 'public.guard_pack_order_resolution_event()');
  await restoreGuard(knex, 'public.prevent_domain_event_mutation()');
  await knex.raw(`
    DROP FUNCTION IF EXISTS public.privacy_scrub_jsonb(jsonb);
    DROP FUNCTION IF EXISTS public.privacy_identity_digest(text);
    DROP FUNCTION IF EXISTS public.privacy_collect_identity(jsonb,boolean,text);
    DROP FUNCTION IF EXISTS public.privacy_is_pii_key(text);
    DROP TRIGGER IF EXISTS privacy_pack_resolution_fence ON pack_order_resolution_events;
    DROP TRIGGER IF EXISTS privacy_writeback_fence ON shopify_fulfillment_writebacks;
    DROP TRIGGER IF EXISTS privacy_reconciliation_fence ON order_reconciliation_intents;
    DROP TRIGGER IF EXISTS privacy_commitment_fence ON order_delivery_commitments;
    DROP TRIGGER IF EXISTS privacy_carrier_attempt_fence ON carrier_label_purchase_attempts;
    DROP TRIGGER IF EXISTS privacy_parcel_fence ON parcel_tracking_events;
    DROP TRIGGER IF EXISTS privacy_shipment_fence ON order_shipment_tracking;
    DROP FUNCTION IF EXISTS public.privacy_order_payload_write_fence();
    DROP TRIGGER IF EXISTS privacy_domain_event_fence ON domain_events;
    DROP TRIGGER IF EXISTS privacy_integration_event_fence ON integration_webhook_events;
    DROP TRIGGER IF EXISTS privacy_order_write_fence ON orders;
    DROP TRIGGER IF EXISTS privacy_customer_write_fence ON customers;
    DROP FUNCTION IF EXISTS public.privacy_event_write_fence();
    DROP FUNCTION IF EXISTS public.privacy_order_write_fence();
    DROP FUNCTION IF EXISTS public.privacy_customer_write_fence();
    DROP FUNCTION IF EXISTS public.privacy_order_customer_hash(integer,uuid);
    DROP FUNCTION IF EXISTS public.privacy_customer_hash(integer,text);
    DROP TABLE IF EXISTS shopify_redacted_order_links;
    DROP TABLE IF EXISTS shopify_redacted_customers;
    DROP FUNCTION IF EXISTS public.privacy_request_in_current_epoch(public.shopify_privacy_requests);
    DROP FUNCTION IF EXISTS public.privacy_shop_erased(integer);
    DROP FUNCTION IF EXISTS public.privacy_erasure_active(text);
    DROP FUNCTION IF EXISTS public.privacy_shop_credentials_fenced(integer);
    DROP FUNCTION IF EXISTS public.privacy_user_has_other_authority(integer);
    DROP TABLE IF EXISTS shopify_privacy_erasure_sessions;
    DROP TABLE IF EXISTS shopify_privacy_shop_erasures;
    DROP FUNCTION IF EXISTS public.privacy_epoch_start(integer,integer,bigint);
    DROP FUNCTION IF EXISTS public.privacy_installation_epoch(integer,integer);
    DROP TABLE IF EXISTS shopify_privacy_installation_markers;
    ALTER TABLE shopify_privacy_requests DROP COLUMN IF EXISTS db_redacted_at,
      DROP COLUMN IF EXISTS installation_epoch, DROP COLUMN IF EXISTS shopify_triggered_at,
      DROP COLUMN IF EXISTS payload_sha256;
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM sf_privacy_executor;
    REVOKE ALL ON SCHEMA public FROM sf_privacy_executor;
  `);
}
