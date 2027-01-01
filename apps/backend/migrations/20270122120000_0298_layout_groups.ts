import type { Knex } from 'knex';

/**
 * MAP-05 Package 2, slice 3 — spatial grouping, separate from operational identity.
 *
 * Additive only. warehouse_locations.layout_group_code says what a rack or station moves with on the floor plan:
 *  - NULL: inherited. It moves with its operational aisle, if it has one. Every existing row stays so; nothing is backfilled.
 *  - the code of an aisle: it moves with that aisle, whatever its operational parent is.
 *  - its own code: it stands on its own, also inside an operational aisle.
 *
 * location_code is the stable identifier of a location: part of its key and immutable for every writer (0229).
 * Addresses, barcodes, stock, reservations and work never read this column.
 *
 * Rules, enforced for every writer:
 *  - only a rack or station can be grouped, only with an aisle of the same shop and warehouse (LOCATION_LAYOUT_GROUP_INVALID);
 *  - a grouped aisle keeps its type (LOCATION_LAYOUT_GROUP_IN_USE);
 *  - when an aisle is deleted, its explicit members stand on their own. They do not fall back to another aisle. The release runs
 *    after the statement, because an aisle and its racks can be deleted by one, and before the foreign key is checked:
 *    PostgreSQL fires triggers for the same event in name order, and "LAYOUT_…" sorts before its own "RI_ConstraintTrigger_…".
 *    The key is not deferred: open checks would stop a later migration that writes locations and then alters the table;
 *  - a location that becomes a shelf position follows its rack, so its own group is cleared.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE public.warehouse_locations ADD COLUMN layout_group_code varchar(255) NULL;
    ALTER TABLE public.warehouse_locations ADD CONSTRAINT warehouse_locations_layout_group_fk_0298
      FOREIGN KEY (shop_id, warehouse_id, layout_group_code)
      REFERENCES public.warehouse_locations (shop_id, warehouse_id, location_code);
    CREATE INDEX warehouse_locations_layout_group_0298
      ON public.warehouse_locations (shop_id, warehouse_id, layout_group_code) WHERE layout_group_code IS NOT NULL;

    CREATE FUNCTION public.guard_layout_group_0298() RETURNS trigger
    LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
    BEGIN
      -- No column list on the trigger: it would tie rack_level to it and block the rollback of 0268.
      IF TG_OP = 'UPDATE' AND NEW.layout_group_code IS NOT DISTINCT FROM OLD.layout_group_code AND NEW.type = OLD.type
         AND NEW.rack_level IS NOT DISTINCT FROM OLD.rack_level AND NEW.warehouse_id IS NOT DISTINCT FROM OLD.warehouse_id THEN
        RETURN NEW;
      END IF;
      IF TG_OP = 'UPDATE' AND NEW.rack_level IS NOT NULL AND OLD.rack_level IS NULL
         AND NEW.layout_group_code IS NOT DISTINCT FROM OLD.layout_group_code THEN
        NEW.layout_group_code := NULL;
      END IF;
      IF NEW.layout_group_code IS NOT NULL THEN
        IF NEW.type::text NOT IN ('bin', 'shelf') OR NEW.rack_level IS NOT NULL THEN
          RAISE EXCEPTION 'LOCATION_LAYOUT_GROUP_INVALID' USING ERRCODE = '23514';
        END IF;
        IF NEW.layout_group_code <> NEW.location_code THEN
          PERFORM 1 FROM public.warehouse_locations a WHERE a.shop_id = NEW.shop_id AND a.warehouse_id = NEW.warehouse_id
            AND a.location_code = NEW.layout_group_code AND a.type::text = 'lane' FOR SHARE;
          IF NOT FOUND THEN RAISE EXCEPTION 'LOCATION_LAYOUT_GROUP_INVALID' USING ERRCODE = '23514'; END IF;
        END IF;
      END IF;
      IF TG_OP = 'UPDATE' AND OLD.type::text = 'lane' AND NEW.type::text <> 'lane' AND EXISTS (
        SELECT 1 FROM public.warehouse_locations m WHERE m.shop_id = OLD.shop_id AND m.warehouse_id = OLD.warehouse_id
          AND m.layout_group_code = OLD.location_code) THEN
        RAISE EXCEPTION 'LOCATION_LAYOUT_GROUP_IN_USE' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER warehouse_locations_layout_group_0298 BEFORE INSERT OR UPDATE
      ON public.warehouse_locations FOR EACH ROW EXECUTE FUNCTION public.guard_layout_group_0298();

    CREATE FUNCTION public.release_layout_group_0298() RETURNS trigger
    LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
    BEGIN
      UPDATE public.warehouse_locations SET layout_group_code = location_code
        WHERE shop_id = OLD.shop_id AND warehouse_id = OLD.warehouse_id AND layout_group_code = OLD.location_code;
      RETURN NULL;
    END $$;
    CREATE TRIGGER "LAYOUT_GROUP_RELEASE_0298" AFTER DELETE ON public.warehouse_locations
      FOR EACH ROW WHEN (OLD.type = 'lane') EXECUTE FUNCTION public.release_layout_group_0298();
  `);
}

export async function down(knex: Knex): Promise<void> {
  // Never discard groups that a merchant made. The lock comes first: it waits for groups that are being saved and holds back new
  // ones until the column is gone, so the answer stays true. Row security off: a role that cannot see every shop gets an error, not "none".
  await knex.raw('LOCK TABLE public.warehouse_locations IN ACCESS EXCLUSIVE MODE');
  await knex.raw('SET LOCAL row_security = off');
  const used = await knex.raw('SELECT 1 FROM public.warehouse_locations WHERE layout_group_code IS NOT NULL LIMIT 1');
  if (used.rows.length > 0) throw new Error('0298 down refused: layout groups are in use');
  await knex.raw(`
    DROP TRIGGER IF EXISTS "LAYOUT_GROUP_RELEASE_0298" ON public.warehouse_locations;
    DROP TRIGGER IF EXISTS warehouse_locations_layout_group_0298 ON public.warehouse_locations;
    DROP FUNCTION IF EXISTS public.release_layout_group_0298();
    DROP FUNCTION IF EXISTS public.guard_layout_group_0298();
    DROP INDEX IF EXISTS public.warehouse_locations_layout_group_0298;
    ALTER TABLE public.warehouse_locations DROP CONSTRAINT IF EXISTS warehouse_locations_layout_group_fk_0298;
    ALTER TABLE public.warehouse_locations DROP COLUMN IF EXISTS layout_group_code;
  `);
}
