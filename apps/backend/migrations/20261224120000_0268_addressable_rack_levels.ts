import type { Knex } from 'knex';

/**
 * SF-UX-ISOMETRIC-MAP-INTEGRITY-001 Package 4 (A1) — optional addressable rack levels.
 *
 * Additive only. warehouse_locations.rack_level is a nullable vertical position: a
 * child bin claims one level of its parent rack (parent.rack_levels). NULL everywhere
 * by default, so every existing decorative rack and flat configuration is unchanged.
 * Nothing is backfilled, renamed, created or moved.
 *
 * Rules (enforced for every writer, including direct SQL):
 *  - a level location is a bin whose same-tenant parent is a bin/shelf with
 *    rack_levels >= rack_level (LOCATION_RACK_LEVEL_INVALID);
 *  - one location per (shop, parent, level) (unique index);
 *  - a parent's rack_levels cannot drop below a claimed level, nor its type
 *    change away from a rack (LOCATION_RACK_LEVEL_IN_USE);
 *  - a level holding any non-zero inventory quantity (on hand, reserved, committed,
 *    available) cannot change level or parent (LOCATION_RACK_LEVEL_STOCKED); the API
 *    additionally applies the location lifecycle authority (open work) — stock is
 *    never moved implicitly.
 */
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE public.warehouse_locations ADD COLUMN rack_level smallint NULL;
    ALTER TABLE public.warehouse_locations ADD CONSTRAINT warehouse_locations_rack_level_positive_0268
      CHECK (rack_level IS NULL OR rack_level >= 1);
    CREATE UNIQUE INDEX warehouse_locations_rack_level_unique_0268
      ON public.warehouse_locations (shop_id, parent_location_code, rack_level)
      WHERE rack_level IS NOT NULL;

    CREATE FUNCTION public.guard_rack_level_0268() RETURNS trigger
    LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
    DECLARE parent record; claimed integer;
    BEGIN
      -- Level position of this row.
      IF NEW.rack_level IS NOT NULL THEN
        SELECT p.type::text AS type, p.rack_levels INTO parent FROM public.warehouse_locations p
          WHERE p.shop_id = NEW.shop_id AND p.location_code = NEW.parent_location_code;
        IF NEW.type::text <> 'bin' OR NOT FOUND OR parent.type NOT IN ('bin', 'shelf')
           OR parent.rack_levels IS NULL OR NEW.rack_level > parent.rack_levels THEN
          RAISE EXCEPTION 'LOCATION_RACK_LEVEL_INVALID' USING ERRCODE = '23514';
        END IF;
      END IF;
      IF TG_OP = 'UPDATE' AND OLD.rack_level IS NOT NULL
         AND (NEW.rack_level IS DISTINCT FROM OLD.rack_level
              OR NEW.parent_location_code IS DISTINCT FROM OLD.parent_location_code)
         AND EXISTS (SELECT 1 FROM public.inventory_truth t WHERE t.shop_id = OLD.shop_id
              AND t.location_code = OLD.location_code AND (t.on_hand_quantity <> 0 OR t.reserved_quantity <> 0
              OR t.committed_quantity <> 0 OR t.available_quantity <> 0)) THEN
        RAISE EXCEPTION 'LOCATION_RACK_LEVEL_STOCKED' USING ERRCODE = '23514';
      END IF;
      -- Geometry of this row as a parent rack.
      IF TG_OP = 'UPDATE' AND (NEW.rack_levels IS DISTINCT FROM OLD.rack_levels OR NEW.type IS DISTINCT FROM OLD.type) THEN
        SELECT max(c.rack_level) INTO claimed FROM public.warehouse_locations c
          WHERE c.shop_id = NEW.shop_id AND c.parent_location_code = NEW.location_code AND c.rack_level IS NOT NULL;
        IF claimed IS NOT NULL AND (NEW.rack_levels IS NULL OR NEW.rack_levels < claimed
             OR NEW.type::text NOT IN ('bin', 'shelf')) THEN
          RAISE EXCEPTION 'LOCATION_RACK_LEVEL_IN_USE' USING ERRCODE = '23514';
        END IF;
      END IF;
      RETURN NEW;
    END $$;

    CREATE TRIGGER warehouse_locations_rack_level_0268 BEFORE INSERT OR UPDATE OF
      rack_level, rack_levels, parent_location_code, type
      ON public.warehouse_locations FOR EACH ROW EXECUTE FUNCTION public.guard_rack_level_0268();
  `);
}

export async function down(knex: Knex): Promise<void> {
  // Never discard merchant-assigned level positions.
  const used = await knex.raw('SELECT 1 FROM public.warehouse_locations WHERE rack_level IS NOT NULL LIMIT 1');
  if (used.rows.length > 0) throw new Error('0268 down refused: addressable rack levels are in use');
  await knex.raw(`
    DROP TRIGGER IF EXISTS warehouse_locations_rack_level_0268 ON public.warehouse_locations;
    DROP FUNCTION IF EXISTS public.guard_rack_level_0268();
    DROP INDEX IF EXISTS public.warehouse_locations_rack_level_unique_0268;
    ALTER TABLE public.warehouse_locations DROP CONSTRAINT IF EXISTS warehouse_locations_rack_level_positive_0268;
    ALTER TABLE public.warehouse_locations DROP COLUMN IF EXISTS rack_level;
  `);
}
