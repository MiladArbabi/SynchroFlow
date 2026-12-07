import type { Knex } from 'knex';

/** Forward-only. Installs validation, never repairs tenant data automatically.
 * Existing populated orphans use the separately authorized repair service.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE FUNCTION public.lock_location_hierarchy_write_0251() RETURNS trigger
    LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
    DECLARE tenant text := current_setting('app.current_tenant', true);
    BEGIN
      IF tenant IS NULL OR tenant !~ '^[1-9][0-9]*$' THEN
        RAISE EXCEPTION 'LOCATION_TENANT_CONTEXT_INVALID' USING ERRCODE='23514';
      END IF;
      IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'LOCATION_ISOLATION_UNSUPPORTED' USING ERRCODE='23514';
      END IF;
      -- Statement scope precedes tuple locks, including direct SQL writers.
      PERFORM pg_advisory_xact_lock(1305, tenant::integer);
      RETURN NULL;
    END $$;

    CREATE FUNCTION public.resolve_location_parent_0251(
      tenant integer, owner_warehouse uuid, code text, kind text,
      requested_parent text, default_root boolean
    ) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY INVOKER
    SET search_path = pg_catalog, public AS $$
    DECLARE root_code text; cursor_code text; node record;
      visited text[] := ARRAY[code]; resolved_parent text;
    BEGIN
      IF current_setting('app.current_tenant', true) IS DISTINCT FROM tenant::text THEN
        RAISE EXCEPTION 'LOCATION_TENANT_CONTEXT_INVALID' USING ERRCODE='23514';
      END IF;
      IF current_setting('transaction_isolation') <> 'read committed' THEN
        RAISE EXCEPTION 'LOCATION_ISOLATION_UNSUPPORTED' USING ERRCODE='23514';
      END IF;
      PERFORM pg_advisory_xact_lock(1305, tenant);
      SELECT w.root_location_code::text INTO root_code FROM public.warehouses w
        WHERE w.shop_id=tenant AND w.warehouse_id=owner_warehouse AND w.active IS TRUE FOR SHARE;
      IF NOT FOUND OR root_code IS NULL OR root_code='' THEN
        RAISE EXCEPTION 'LOCATION_WAREHOUSE_INVALID' USING ERRCODE='23514';
      END IF;
      IF code=root_code THEN
        IF kind<>'warehouse' OR requested_parent IS NOT NULL THEN
          RAISE EXCEPTION 'LOCATION_ROOT_INVALID' USING ERRCODE='23514';
        END IF;
        RETURN NULL;
      END IF;
      IF kind='warehouse' THEN
        RAISE EXCEPTION 'LOCATION_ROOT_INVALID' USING ERRCODE='23514';
      END IF;
      IF requested_parent IS NULL AND NOT default_root THEN
        RAISE EXCEPTION 'LOCATION_ROOT_REQUIRED' USING ERRCODE='23514';
      END IF;
      resolved_parent := COALESCE(requested_parent,root_code);
      cursor_code := resolved_parent;
      LOOP
        IF cursor_code=ANY(visited) THEN
          RAISE EXCEPTION 'LOCATION_HIERARCHY_CYCLE' USING ERRCODE='23514';
        END IF;
        SELECT l.location_code::text,l.parent_location_code::text,l.type::text,l.active
          INTO node FROM public.warehouse_locations l
          WHERE l.shop_id=tenant AND l.warehouse_id=owner_warehouse AND l.location_code=cursor_code FOR SHARE;
        IF NOT FOUND OR node.active IS NOT TRUE THEN
          RAISE EXCEPTION 'LOCATION_PARENT_INVALID' USING ERRCODE='23514';
        END IF;
        visited := array_append(visited,cursor_code);
        IF node.location_code=root_code THEN
          IF node.type<>'warehouse' OR node.parent_location_code IS NOT NULL THEN
            RAISE EXCEPTION 'LOCATION_ROOT_INVALID' USING ERRCODE='23514';
          END IF;
          EXIT;
        END IF;
        IF node.type='warehouse' OR node.parent_location_code IS NULL THEN
          RAISE EXCEPTION 'LOCATION_ROOT_REQUIRED' USING ERRCODE='23514';
        END IF;
        cursor_code := node.parent_location_code;
      END LOOP;
      RETURN resolved_parent;
    END $$;

    CREATE FUNCTION public.guard_rooted_location_0251() RETURNS trigger
    LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
    BEGIN
      IF TG_OP='DELETE' THEN
        IF EXISTS(SELECT 1 FROM public.warehouses w WHERE w.shop_id=OLD.shop_id
          AND w.warehouse_id=OLD.warehouse_id AND w.root_location_code=OLD.location_code) THEN
          RAISE EXCEPTION 'LOCATION_ROOT_IMMUTABLE' USING ERRCODE='23514';
        END IF;
        RETURN OLD;
      END IF;
      NEW.parent_location_code := public.resolve_location_parent_0251(
        NEW.shop_id,NEW.warehouse_id,NEW.location_code,NEW.type::text,
        NEW.parent_location_code,TG_OP='INSERT');
      IF NEW.active IS FALSE AND EXISTS(SELECT 1 FROM public.warehouse_locations c
        WHERE c.shop_id=NEW.shop_id AND c.parent_location_code=NEW.location_code AND c.active IS TRUE) THEN
        RAISE EXCEPTION 'LOCATION_PARENT_IN_USE' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE FUNCTION public.guard_warehouse_root_0251() RETURNS trigger
    LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
    BEGIN
      IF (NEW.shop_id,NEW.warehouse_id,NEW.root_location_code) IS DISTINCT FROM
         (OLD.shop_id,OLD.warehouse_id,OLD.root_location_code) AND EXISTS(
           SELECT 1 FROM public.warehouse_locations l WHERE l.shop_id=OLD.shop_id AND l.warehouse_id=OLD.warehouse_id
         ) THEN
        RAISE EXCEPTION 'LOCATION_ROOT_IMMUTABLE' USING ERRCODE='23514';
      END IF;
      IF NEW.active IS FALSE AND EXISTS(SELECT 1 FROM public.warehouse_locations l
        WHERE l.shop_id=OLD.shop_id AND l.warehouse_id=OLD.warehouse_id AND l.active IS TRUE) THEN
        RAISE EXCEPTION 'LOCATION_PARENT_IN_USE' USING ERRCODE='23514';
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER warehouse_locations_write_lock_0251 BEFORE INSERT OR UPDATE OR DELETE
      ON public.warehouse_locations FOR EACH STATEMENT EXECUTE FUNCTION public.lock_location_hierarchy_write_0251();
    CREATE TRIGGER warehouse_locations_rooted_0251 BEFORE INSERT OR UPDATE OF
      shop_id,warehouse_id,location_code,parent_location_code,type,active,barcode
      ON public.warehouse_locations FOR EACH ROW EXECUTE FUNCTION public.guard_rooted_location_0251();
    CREATE TRIGGER warehouse_locations_root_delete_0251 BEFORE DELETE
      ON public.warehouse_locations FOR EACH ROW EXECUTE FUNCTION public.guard_rooted_location_0251();
    CREATE TRIGGER warehouses_write_lock_0251 BEFORE UPDATE OR DELETE ON public.warehouses
      FOR EACH STATEMENT EXECUTE FUNCTION public.lock_location_hierarchy_write_0251();
    CREATE TRIGGER warehouses_root_0251 BEFORE UPDATE OF shop_id,warehouse_id,root_location_code,active
      ON public.warehouses FOR EACH ROW EXECUTE FUNCTION public.guard_warehouse_root_0251();
  `);
}

export async function down(): Promise<void> {
  throw new Error('0251 is forward-only: rooted operational ancestry must not be weakened');
}
