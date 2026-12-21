import type { Knex } from 'knex';

/**
 * SF-L2-CONNECTION-PRIVACY-UX-001 C2.2 — repeated shop erasure.
 *
 * Shopify's shop/redact body is only { shop_id, shop_domain }, so every genuine request for a
 * shop has the same signed digest, and 0266 held each later one as ambiguous for ever. A repeated
 * digest is now accepted for shop/redact only, and only on authority the request itself cannot
 * supply: an uninstall marker of the CURRENT period (written only by the verified uninstall fence),
 * already recorded when the request arrived, and 48 hours old, which is when Shopify issues
 * shop/redact. A replay can therefore never act earlier than the request Shopify itself sends.
 * Every other 0266 condition is unchanged, customers/redact keeps the unconditional replay
 * refusal, and the executor still requires fenced credentials. CREATE OR REPLACE keeps the
 * function's owner, ACL, volatility, security mode and search path.
 */
export const config = { transaction: true };

const gate = (repeated: string) => `
    CREATE OR REPLACE FUNCTION public.privacy_request_in_current_epoch(r public.shopify_privacy_requests) RETURNS boolean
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
            OR o.created_at <= started))${repeated};
    END $gate$;`;

export async function up(knex: Knex): Promise<void> {
  await knex.raw(gate(`
        OR (r.topic = 'shop/redact' AND EXISTS (
          SELECT 1 FROM public.shopify_privacy_installation_markers m
          WHERE m.shop_id = r.shop_id AND m.installation_id = r.installation_id
            AND m.uninstalled_at > started AND m.uninstalled_at < r.created_at
            AND m.uninstalled_at <= now() - interval '48 hours'))`));
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(gate(''));
}
