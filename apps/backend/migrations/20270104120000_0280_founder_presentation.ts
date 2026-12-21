import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE public.shop_founder_identity
      ADD COLUMN display_first_name text, ADD COLUMN display_last_name text, ADD COLUMN display_email text;
    GRANT UPDATE (display_first_name, display_last_name, display_email) ON public.shop_founder_identity TO sf_app;
    CREATE FUNCTION public.founder_profile_erasure_guard() RETURNS trigger
      LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
      BEGIN
        IF public.privacy_shop_erased(NEW.shop_id) THEN RAISE EXCEPTION 'PRIVACY_SHOP_ERASED'; END IF;
        RETURN NEW;
      END $$;
    REVOKE ALL ON FUNCTION public.founder_profile_erasure_guard() FROM PUBLIC;
    CREATE TRIGGER founder_presentation_erasure_fence BEFORE UPDATE ON public.shop_founder_identity
      FOR EACH ROW EXECUTE FUNCTION public.founder_profile_erasure_guard();
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    SET LOCAL row_security = off;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM public.shop_founder_identity
        WHERE display_first_name IS NOT NULL OR display_last_name IS NOT NULL OR display_email IS NOT NULL) THEN
        RAISE EXCEPTION 'FOUNDER_PRESENTATION_DOWN_WOULD_ERASE_DATA';
      END IF;
    END $$;
    DROP TRIGGER IF EXISTS founder_presentation_erasure_fence ON public.shop_founder_identity;
    DROP FUNCTION IF EXISTS public.founder_profile_erasure_guard();
    REVOKE UPDATE (display_first_name, display_last_name, display_email) ON public.shop_founder_identity FROM sf_app;
    ALTER TABLE public.shop_founder_identity DROP COLUMN display_first_name, DROP COLUMN display_last_name, DROP COLUMN display_email;
  `);
}
