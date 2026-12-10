import type { Knex } from 'knex';

// S6: merchant-controlled transit inactivity monitoring.
// Null means disabled. Carrier-reported exceptions remain independent.
export async function up(knex: Knex): Promise<void> {
  await knex.raw(`
    ALTER TABLE public.shop_shipping_rules
      ADD COLUMN transit_stall_hours integer NULL
      CHECK (transit_stall_hours BETWEEN 1 AND 8760),
      ADD COLUMN collection_overdue_hours integer NULL
        CHECK (collection_overdue_hours BETWEEN 1 AND 8760),
      ADD COLUMN initial_movement_hours integer NULL
        CHECK (initial_movement_hours BETWEEN 1 AND 8760);

    GRANT UPDATE (transit_stall_hours, collection_overdue_hours, initial_movement_hours)
      ON public.shop_shipping_rules TO sf_app;

    CREATE OR REPLACE FUNCTION public.list_stalled_shipment_tenants()
    RETURNS TABLE (id uuid, shop_id integer)
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, public
    AS $$
      WITH candidates AS (
        SELECT tracking.id, tracking.shop_id,
          tracking.is_stalled,
          tracking.latest_status,
          COALESCE(
            rules.transit_stall_hours IS NOT NULL
            AND tracking.latest_status IN ('in_transit', 'out_for_delivery')
            AND tracking.tracking_number IS NOT NULL
            AND tracking.test_label IS NOT TRUE
            AND tracking.latest_event_at <= pg_catalog.now()
              - make_interval(hours => rules.transit_stall_hours)
            AND tracking.carrier_code IN ('shippo', 'sendcloud')
            AND EXISTS (
              SELECT 1 FROM public.shop_carrier_settings AS carrier
              WHERE carrier.shop_id = tracking.shop_id
                AND carrier.carrier_code = tracking.carrier_code
                AND carrier.is_active = true
            ), false
          ) AS due
        FROM public.order_shipment_tracking AS tracking
        LEFT JOIN public.shop_shipping_rules AS rules
          ON rules.shop_id = tracking.shop_id
        WHERE tracking.latest_status IS DISTINCT FROM 'exception'
      )
      SELECT candidate.id, candidate.shop_id
      FROM candidates AS candidate
      WHERE (candidate.due AND candidate.is_stalled = false)
         OR (
           NOT candidate.due AND (
             candidate.is_stalled = true
             OR EXISTS (
               SELECT 1 FROM public.alerts AS alert
               WHERE alert.shop_id = candidate.shop_id
                 AND alert.alert_key = 'carrier_webhook:'
                   || candidate.id::text || ':carrier_stalled'
                 AND alert.is_active = true
             )
           )
         )
    $$;

    CREATE FUNCTION public.list_parcel_monitoring_tenants()
    RETURNS TABLE (shop_id integer)
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, public
    AS $$
      SELECT r.shop_id
      FROM public.shop_shipping_rules r
      WHERE r.collection_overdue_hours IS NOT NULL
         OR r.initial_movement_hours IS NOT NULL
      UNION
      SELECT dc.shop_id
      FROM public.order_delivery_commitments dc
      JOIN public.order_shipment_tracking t
        ON t.shop_id = dc.shop_id
        AND t.lasyncro_order_id = dc.lasyncro_order_id
      WHERE dc.commitment_kind = 'shipping'
        AND dc.max_delivery_at <= pg_catalog.now()
        AND t.latest_status IN (
          'announced', 'in_transit', 'out_for_delivery'
        )
        AND t.carrier_code IN ('shippo', 'sendcloud')
        AND t.test_label IS NOT TRUE
      UNION
      SELECT a.shop_id
      FROM public.alerts a
      WHERE a.is_active = true
        AND a.alert_key LIKE 'shipment_monitoring:%'
        AND a.alert_type IN (
          'overdue_collection',
          'label_without_movement',
          'delivery_commitment_missed'
        )
    $$;

    REVOKE ALL ON FUNCTION
      public.list_parcel_monitoring_tenants() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION
      public.list_parcel_monitoring_tenants() TO sf_app;

    REVOKE ALL ON FUNCTION
      public.list_stalled_shipment_tenants() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION
      public.list_stalled_shipment_tenants() TO sf_app;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    CREATE OR REPLACE FUNCTION public.list_stalled_shipment_tenants()
    RETURNS TABLE (id uuid, shop_id integer)
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = pg_catalog, public
    AS $$
      SELECT tracking.id, tracking.shop_id
      FROM public.order_shipment_tracking AS tracking
      WHERE tracking.is_stalled = false
        AND tracking.latest_status IN (
          'in_transit', 'out_for_delivery', 'announced'
        )
        AND tracking.latest_event_at <
          pg_catalog.now() - interval '72 hours'
    $$;

    DROP FUNCTION public.list_parcel_monitoring_tenants();

    REVOKE UPDATE (transit_stall_hours, collection_overdue_hours, initial_movement_hours)
      ON public.shop_shipping_rules FROM sf_app;

    ALTER TABLE public.shop_shipping_rules
      DROP COLUMN transit_stall_hours,
      DROP COLUMN collection_overdue_hours,
      DROP COLUMN initial_movement_hours;
  `);
}
