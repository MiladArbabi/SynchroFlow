import type { Knex } from 'knex';
import { assertSecurityPostconditions as assert0266SecurityPostconditions } from './20261222120000_0266_shopify_customer_redaction.js';

const REJECTION_TRIGGER_BODY = `BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.rejected_generation IS NOT NULL THEN
      RAISE EXCEPTION 'SHOPIFY_REJECTION_EVIDENCE_NOT_LEASE_OWNED';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.access_token_encrypted IS DISTINCT FROM OLD.access_token_encrypted
     OR NEW.refresh_token_encrypted IS DISTINCT FROM OLD.refresh_token_encrypted THEN
    NEW.rejected_generation := NULL;
    RETURN NEW;
  END IF;

  IF NEW.credential_generation IS DISTINCT FROM OLD.credential_generation THEN
    IF OLD.credential_state = 'ACTIVE'
       AND NEW.credential_state = 'REAUTH_REQUIRED'
       AND OLD.rejected_generation = OLD.credential_generation
       AND NEW.rejected_generation = NEW.credential_generation
       AND NEW.credential_generation = OLD.credential_generation + 1
       AND NEW.rotation_lease_token IS NOT NULL
       AND NEW.rotation_lease_expires_at IS NOT NULL
       AND NEW.rotation_started_at IS NOT NULL THEN
      RETURN NEW;
    END IF;
    NEW.rejected_generation := NULL;
    RETURN NEW;
  END IF;

  IF NEW.rejected_generation IS NOT NULL
     AND NEW.rejected_generation IS DISTINCT FROM NEW.credential_generation THEN
    RAISE EXCEPTION 'SHOPIFY_REJECTION_GENERATION_MISMATCH';
  END IF;

  IF NEW.rejected_generation IS DISTINCT FROM OLD.rejected_generation
     AND NEW.rejected_generation IS NOT NULL THEN
    IF OLD.credential_state = 'ACTIVE'
       AND NEW.credential_state = 'ACTIVE'
       AND OLD.rotation_lease_token IS NOT NULL
       AND NEW.rotation_lease_token IS NULL
       AND NEW.rotation_lease_expires_at IS NULL
       AND NEW.rotation_started_at IS NULL THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'SHOPIFY_REJECTION_EVIDENCE_NOT_LEASE_OWNED';
  END IF;

  RETURN NEW;
END`;

const EXPECTED_REJECTION_TRIGGER_BODY = `BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.rejected_generation IS NOT NULL THEN
      RAISE EXCEPTION 'SHOPIFY_REJECTION_EVIDENCE_NOT_LEASE_OWNED';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.access_token_encrypted IS DISTINCT FROM OLD.access_token_encrypted
     OR NEW.refresh_token_encrypted IS DISTINCT FROM OLD.refresh_token_encrypted THEN
    NEW.rejected_generation := NULL;
    RETURN NEW;
  END IF;

  IF NEW.credential_generation IS DISTINCT FROM OLD.credential_generation THEN
    IF OLD.credential_state = 'ACTIVE'
       AND NEW.credential_state = 'REAUTH_REQUIRED'
       AND OLD.rejected_generation = OLD.credential_generation
       AND NEW.rejected_generation = NEW.credential_generation
       AND NEW.credential_generation = OLD.credential_generation + 1
       AND NEW.rotation_lease_token IS NOT NULL
       AND NEW.rotation_lease_expires_at IS NOT NULL
       AND NEW.rotation_started_at IS NOT NULL THEN
      RETURN NEW;
    END IF;
    NEW.rejected_generation := NULL;
    RETURN NEW;
  END IF;

  IF NEW.rejected_generation IS NOT NULL
     AND NEW.rejected_generation IS DISTINCT FROM NEW.credential_generation THEN
    RAISE EXCEPTION 'SHOPIFY_REJECTION_GENERATION_MISMATCH';
  END IF;

  IF NEW.rejected_generation IS DISTINCT FROM OLD.rejected_generation
     AND NEW.rejected_generation IS NOT NULL THEN
    IF OLD.credential_state = 'ACTIVE'
       AND NEW.credential_state = 'ACTIVE'
       AND OLD.rotation_lease_token IS NOT NULL
       AND NEW.rotation_lease_token IS NULL
       AND NEW.rotation_lease_expires_at IS NULL
       AND NEW.rotation_started_at IS NULL THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'SHOPIFY_REJECTION_EVIDENCE_NOT_LEASE_OWNED';
  END IF;

  RETURN NEW;
END`;

export async function assertSecurityPostconditions(knex: Knex): Promise<void> {
  await assert0266SecurityPostconditions(knex);
  await knex.raw(`
    DO $rejection_health$
    DECLARE credential_table oid := 'public.shopify_admin_credentials'::regclass;
            evidence_attnum smallint;
            generation_attnum smallint;
            trigger_function pg_catalog.pg_proc%ROWTYPE;
            trigger_language text;
    BEGIN
      SELECT attnum INTO evidence_attnum
        FROM pg_catalog.pg_attribute
       WHERE attrelid = credential_table AND attname = 'rejected_generation'
         AND attnum > 0 AND NOT attisdropped AND atttypid = 'bigint'::regtype
         AND NOT attnotnull AND NOT atthasdef
         AND attidentity = '' AND attgenerated = '';
      IF evidence_attnum IS NULL OR (
        SELECT count(*) FROM pg_catalog.pg_attribute
         WHERE attrelid = credential_table AND attname = 'rejected_generation'
           AND attnum > 0 AND NOT attisdropped
      ) <> 1 THEN
        RAISE EXCEPTION 'SHOPIFY_REJECTION_COLUMN_INVALID';
      END IF;

      SELECT attnum INTO generation_attnum
        FROM pg_catalog.pg_attribute
       WHERE attrelid = credential_table
         AND attname = 'credential_generation'
         AND attnum > 0 AND NOT attisdropped;

      IF generation_attnum IS NULL THEN
        RAISE EXCEPTION 'SHOPIFY_REJECTION_CONSTRAINT_INVALID';
      END IF;

      IF (SELECT count(*) FROM pg_catalog.pg_constraint c
           WHERE c.conrelid = credential_table
             AND c.conname = 'shopify_credential_rejected_generation_check'
             AND c.contype = 'c' AND c.convalidated AND NOT c.condeferrable
             AND cardinality(c.conkey) = 2
             AND c.conkey @> ARRAY[evidence_attnum, generation_attnum]::smallint[]
             AND regexp_replace(pg_catalog.pg_get_constraintdef(c.oid),
               '[[:space:]()]', '', 'g')
               = 'CHECKrejected_generationISNULLORrejected_generation=credential_generation'
      ) <> 1 OR (
        SELECT count(*) FROM pg_catalog.pg_constraint c
         WHERE c.conrelid = credential_table
           AND c.conname = 'shopify_credential_rejected_generation_check'
      ) <> 1 THEN
        RAISE EXCEPTION 'SHOPIFY_REJECTION_CONSTRAINT_INVALID';
      END IF;

      SELECT p.* INTO trigger_function
        FROM pg_catalog.pg_proc p
       WHERE p.oid = (
         SELECT t.tgfoid FROM pg_catalog.pg_trigger t
          WHERE t.tgrelid = credential_table
            AND t.tgname = 'shopify_credential_rejection_integrity'
            AND NOT t.tgisinternal AND t.tgenabled = 'O' AND t.tgtype = 23
       );
      SELECT lanname INTO trigger_language
        FROM pg_catalog.pg_language
       WHERE oid = trigger_function.prolang;

      IF trigger_function.oid IS NULL
         OR trigger_function.proname <> 'clear_shopify_credential_rejection_on_replacement'
         OR trigger_function.pronamespace <> 'public'::regnamespace
         OR trigger_function.pronargs <> 0
         OR trigger_language <> 'plpgsql'
         OR trigger_function.prorettype <> 'trigger'::regtype
         OR trigger_function.prosecdef
         OR (trigger_function.proconfig @> ARRAY['search_path=pg_catalog, pg_temp']) IS DISTINCT FROM true
         OR trigger_function.prosrc IS DISTINCT FROM $expected_body$
    ${EXPECTED_REJECTION_TRIGGER_BODY}
    $expected_body$
         OR trigger_function.proacl IS NULL
         OR (SELECT count(*) FROM pg_catalog.aclexplode(trigger_function.proacl)) <> 1
         OR NOT EXISTS (
           SELECT 1 FROM pg_catalog.aclexplode(trigger_function.proacl) a
            WHERE a.grantee = trigger_function.proowner
              AND a.privilege_type = 'EXECUTE' AND NOT a.is_grantable
         )
         OR trigger_function.proowner IN ('sf_app'::regrole,
             'sf_shopify_reconnect_executor'::regrole, 'sf_shopify_reconnect_owner'::regrole)
         OR EXISTS (
           SELECT 1 FROM pg_catalog.aclexplode(trigger_function.proacl) a
            WHERE a.grantee <> trigger_function.proowner
               OR a.privilege_type <> 'EXECUTE' OR a.is_grantable
         )
         OR (SELECT count(*) FROM pg_catalog.pg_trigger t
              WHERE t.tgrelid = credential_table
                AND t.tgname = 'shopify_credential_rejection_integrity'
                AND NOT t.tgisinternal AND t.tgenabled = 'O' AND t.tgtype = 23) <> 1
         OR (SELECT count(*) FROM pg_catalog.pg_proc p
              JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
             WHERE n.nspname = 'public'
               AND p.proname = 'clear_shopify_credential_rejection_on_replacement') <> 1 THEN
        RAISE EXCEPTION 'SHOPIFY_REJECTION_TRIGGER_INVALID';
      END IF;
    END;
    $rejection_health$;
  `);
}

export const config = { transaction: true };

export async function up(knex: Knex): Promise<void> {
  await assert0266SecurityPostconditions(knex);
  await knex.schema.alterTable('shopify_admin_credentials', table => {
    table.bigInteger('rejected_generation').nullable();
  });
  await knex.raw(`ALTER TABLE public.shopify_admin_credentials
    ADD CONSTRAINT shopify_credential_rejected_generation_check
    CHECK (rejected_generation IS NULL OR rejected_generation = credential_generation)`);
  await knex.raw(`CREATE FUNCTION public.clear_shopify_credential_rejection_on_replacement()
    RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
    SET search_path = pg_catalog, pg_temp AS $function$
    ${REJECTION_TRIGGER_BODY}
    $function$;
    REVOKE ALL ON FUNCTION public.clear_shopify_credential_rejection_on_replacement()
      FROM PUBLIC, sf_app, sf_shopify_reconnect_executor, sf_shopify_reconnect_owner;
    CREATE TRIGGER shopify_credential_rejection_integrity
      BEFORE INSERT OR UPDATE ON public.shopify_admin_credentials
      FOR EACH ROW EXECUTE FUNCTION public.clear_shopify_credential_rejection_on_replacement()`);
  await assertSecurityPostconditions(knex);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw('SET LOCAL row_security = off');
  await knex.raw(`LOCK TABLE public.shopify_admin_credentials IN ACCESS EXCLUSIVE MODE`);
  await assertSecurityPostconditions(knex);
  const { rows } = await knex.raw(`
    SELECT EXISTS (
      SELECT 1 FROM public.shopify_admin_credentials
       WHERE rejected_generation = credential_generation
    ) AS has_current_rejection`);
  if (rows[0]?.has_current_rejection === true) {
    throw new Error('SHOPIFY_REJECTION_ROLLBACK_BLOCKED');
  }
  await knex.raw(`DROP TRIGGER shopify_credential_rejection_integrity
      ON public.shopify_admin_credentials;
    DROP FUNCTION public.clear_shopify_credential_rejection_on_replacement()`);
  await knex.schema.alterTable('shopify_admin_credentials', table => {
    table.dropColumn('rejected_generation');
  });
  await assert0266SecurityPostconditions(knex);
}
