// apps/backend/src/api/wms/shipping.controller.ts
//
// SF-SHIP-S3-LABEL-INTELLIGENCE-001 — merchant shipping-label rules (S3-2), actual parcel measurements (S3-3)
// and stored label document retrieval for printing / reprinting (S3-6). None of these routes buys a label.
import type { Request, Response } from 'express';
import { withTenant } from '@lasyncro/backend-core/db.js';
import { getErrorMessage } from '@lasyncro/backend-core';
import { isValidTransitStallHours } from '../../services/wms/shipmentMonitoringPolicy.js';
import { parseShippingRules } from '../../services/shipping/labelServiceSelection.js';
import { resolvePurchasingAuthority, shopifyShippingAvailability } from '../../services/shipping/providerAuthority.js';
import { SHOPIFY_SHIPPING_API_VERSION, shopifyShippingCarrierService } from '../../services/wms/carriers/shopifyShipping.carrier.service.js';
import { SHOPIFY_OPTIONAL_SCOPES, buildOptionalScopeRequestUrl } from '../../services/shopify/shopifyScopes.js';
import { associateExternalParcelLabel } from '../../services/wms/carrierLabel.service.js';
import { ParcelMeasurementError, recordParcelMeasurement } from '../../services/shipping/parcelMeasurement.service.js';

const param = (req: Request, name: string) => {
  const v = (req.params as Record<string, string | string[] | undefined>)[name];
  return Array.isArray(v) ? v[0] : v;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// GET /api/v1/wms/shipping-rules — rules plus the delivery services customers actually chose (to map once).
export const httpGetShippingRules = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const out = await withTenant(shopId, async (trx) => {
      const row = await trx('shop_shipping_rules').where({ shop_id: shopId }).first();
      const observed = await trx('order_delivery_commitments')
        .where({ shop_id: shopId, commitment_kind: 'shipping' })
        .groupBy('service_code', 'service_title', 'service_source')
        .select('service_code', 'service_title', 'service_source', trx.raw('count(*)::int AS orders'),
          trx.raw('max(source_updated_at) AS last_seen_at'))
        .orderBy('orders', 'desc').limit(100);
      const carriers = await trx('shop_carrier_settings').where({ shop_id: shopId, is_active: true }).select('carrier_code');
      return { row, observed, carriers };
    });
    return res.status(200).json({
      configured: !!out.row,
      rules: out.row
        ? { allow_provider_rules: out.row.allow_provider_rules, unmapped_action: out.row.unmapped_action,
            optimize: out.row.optimize, mappings: out.row.mappings, preferred_provider: out.row.preferred_provider ?? null,
            transit_stall_hours: out.row.transit_stall_hours ?? null,
            collection_overdue_hours: out.row.collection_overdue_hours ?? null,
            initial_movement_hours: out.row.initial_movement_hours ?? null,
            shopify_shipping_confirmed: out.row.shopify_shipping_confirmed_at != null, updated_at: out.row.updated_at }
        : { allow_provider_rules: false, unmapped_action: 'refuse', optimize: 'cheapest', mappings: [], preferred_provider: null, transit_stall_hours: null, collection_overdue_hours: null, initial_movement_hours: null, updated_at: null },
      observed_services: out.observed,
      active_carriers: out.carriers.map((c: any) => c.carrier_code),
      // S4: the Carrier Settings authority (used whenever Shopify Shipping is not used for a shipment).
      purchasing_authority: resolvePurchasingAuthority({ activeCarriers: out.carriers.map((c: any) => c.carrier_code),
        preference: out.row?.preferred_provider === 'shopify_shipping' ? null : out.row?.preferred_provider ?? null,
        shopifyShipping: shopifyShippingAvailability(SHOPIFY_SHIPPING_API_VERSION) }),
      // S4/5: Shopify Shipping is decided per shipment at purchase time (confirmation, granted scope, single parcel,
      // mapped rate, one fulfillment order). Nothing here claims eligibility.
      shopify_shipping: { api_version: SHOPIFY_SHIPPING_API_VERSION, confirmed: out.row?.shopify_shipping_confirmed_at != null,
        confirmed_at: out.row?.shopify_shipping_confirmed_at ?? null,
        status: out.row?.shopify_shipping_confirmed_at != null ? 'decided_per_shipment' : 'unavailable' },
    });
  } catch (err) {
    return res.status(500).json({ error: `Failed to read shipping rules: ${getErrorMessage(err)}` });
  }
};

// PUT /api/v1/wms/shipping-rules — owner/admin (same locked action as carrier settings), audited.
export const httpPutShippingRules = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const monitoringValues: Record<string, number | null> = {};
  for (const key of [
    'transit_stall_hours',
    'collection_overdue_hours',
    'initial_movement_hours',
  ]) {
    if (!Object.prototype.hasOwnProperty.call(req.body ?? {}, key)) continue;
    const value = req.body[key];
    if (!isValidTransitStallHours(value)) {
      return res.status(400).json({
        error: 'SHIPPING_RULES_INVALID',
        message: 'Monitoring thresholds require whole hours from 1 to 8760, or null to disable.',
      });
    }
    monitoringValues[key] = value as number | null;
  }
  const parsed = parseShippingRules(req.body);
  if (!parsed.ok) return res.status(400).json({ error: 'SHIPPING_RULES_INVALID', message: parsed.error });
  const r = parsed.rules;
  try {
    await withTenant(shopId, async (trx) => {
      const values = { ...monitoringValues, allow_provider_rules: r.allow_provider_rules, unmapped_action: r.unmapped_action, optimize: r.optimize,
        mappings: JSON.stringify(r.mappings), preferred_provider: r.preferred_provider ?? null,
        ...(r.shopify_shipping_confirmed === true ? { shopify_shipping_confirmed_by: Number(userId), shopify_shipping_confirmed_at: trx.fn.now() } : {}),
        ...(r.shopify_shipping_confirmed === false ? { shopify_shipping_confirmed_by: null, shopify_shipping_confirmed_at: null } : {}),
        updated_by: Number(userId), updated_at: trx.fn.now() };
      const existing = await trx('shop_shipping_rules').where({ shop_id: shopId }).forUpdate().first('shop_id');
      if (existing) await trx('shop_shipping_rules').where({ shop_id: shopId }).update(values);
      else await trx('shop_shipping_rules').insert({ shop_id: shopId, ...values });
      await trx('operator_audit_log').insert({
        shop_id: shopId, operator_id: Number(userId), action_type: 'shipping_rules_update', entity_type: 'shop_shipping_rules',
        entity_id: String(shopId), metadata: JSON.stringify({ ...r, ...monitoringValues }), occurred_at: trx.fn.now(),
      });
    });
    return res.status(200).json({ rules: { ...r, ...monitoringValues } });
  } catch (err) {
    return res.status(500).json({ error: `Failed to save shipping rules: ${getErrorMessage(err)}` });
  }
};

// POST /api/v1/wms/orders/:orderId/parcels/:parcelId/measurement — actual weight (g) and/or size (mm). Append-only.
export const httpRecordParcelMeasurement = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const orderId = param(req, 'orderId');
  const parcelId = param(req, 'parcelId');
  if (!orderId || !parcelId || !UUID.test(orderId) || !UUID.test(parcelId)) return res.status(404).json({ error: 'Parcel not found' });
  const b = req.body ?? {};
  try {
    const out = await withTenant(shopId, (trx) => recordParcelMeasurement(trx, {
      shopId, userId: Number(userId), orderId, parcelId,
      weight_g: b.weight_g, length_mm: b.length_mm, width_mm: b.width_mm, height_mm: b.height_mm,
    }));
    return res.status(201).json(out);
  } catch (err) {
    if (err instanceof ParcelMeasurementError) {
      const status = err.code === 'PARCEL_NOT_FOUND' ? 404 : err.code === 'PARCEL_NOT_MEASURABLE' ? 409 : 400;
      return res.status(status).json({ error: err.code, message: err.message });
    }
    return res.status(500).json({ error: `Failed to record measurement: ${getErrorMessage(err)}` });
  }
};

/**
 * Fetch a label document from its provider URL. A READ of an already purchased label (no purchase, no charge).
 * Replaced in tests. Only https URLs are followed.
 */
export let fetchLabelDocument = async (url: string): Promise<Buffer> => {
  if (!/^https:\/\//i.test(url)) throw new Error('LABEL_DOCUMENT_URL_UNSUPPORTED');
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`LABEL_DOCUMENT_HTTP_${r.status}`);
  const type = r.headers.get('content-type') ?? '';
  const bytes = Buffer.from(await r.arrayBuffer());
  if (!/pdf/i.test(type) && bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('LABEL_DOCUMENT_NOT_PDF');
  return bytes;
};
export const setFetchLabelDocumentForTests = (f: typeof fetchLabelDocument) => { fetchLabelDocument = f; };

// GET /api/v1/wms/orders/:orderId/labels/:shipmentTrackingId/document — the stored label PDF (print / reprint).
// The first retrieval of a provider-hosted label stores its bytes, so later reprints never depend on the provider.
export const httpGetLabelDocument = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  const orderId = param(req, 'orderId');
  const trackingId = param(req, 'shipmentTrackingId');
  if (!orderId || !trackingId || !UUID.test(orderId) || !UUID.test(trackingId)) return res.status(404).json({ error: 'Label not found' });
  try {
    const row = await withTenant(shopId, (trx) => trx('order_shipment_tracking')
      .where({ id: trackingId, shop_id: shopId, lasyncro_order_id: orderId })
      .first('id', 'label_pdf', 'label_url', 'carrier_code'));
    if (!row) return res.status(404).json({ error: 'Label not found' });
    // S4: a merchant-entered link is never fetched server-side (no SSRF); the client opens it directly.
    if (!row.label_pdf && row.carrier_code === 'external') {
      return res.status(409).json({ error: 'LABEL_DOCUMENT_EXTERNAL', label_url: row.label_url ?? null,
        message: row.label_url ? 'This label was bought elsewhere. Open it from its own link.' : 'This label was bought elsewhere and no link was recorded.' });
    }
    let pdf: Buffer | null = row.label_pdf ?? null;
    if (!pdf) {
      if (!row.label_url) return res.status(409).json({ error: 'LABEL_DOCUMENT_UNAVAILABLE', message: 'No printable document was recorded for this label.' });
      try {
        pdf = await fetchLabelDocument(row.label_url);
      } catch (err) {
        return res.status(502).json({ error: 'LABEL_DOCUMENT_UNAVAILABLE', label_url: row.label_url,
          message: `The label document could not be retrieved (${getErrorMessage(err)}). Open it from the carrier link instead.` });
      }
      await withTenant(shopId, (trx) => trx('order_shipment_tracking')
        .where({ id: trackingId, shop_id: shopId }).whereNull('label_pdf').update({ label_pdf: pdf }));
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="label-${trackingId}.pdf"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).send(pdf);
  } catch (err) {
    return res.status(500).json({ error: `Failed to read label document: ${getErrorMessage(err)}` });
  }
};

// POST /api/v1/wms/orders/:orderId/parcels/:parcelId/external-label — S4: attach a label made outside SynchroFlow
// (Shopify Shipping, carrier portal) to one closed package. Owner/admin. Never buys; the package is then never bought.
export const httpAssociateExternalLabel = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
  const orderId = param(req, 'orderId');
  const parcelId = param(req, 'parcelId');
  if (!orderId || !parcelId || !UUID.test(orderId) || !UUID.test(parcelId)) return res.status(404).json({ error: 'Parcel not found' });
  const b = req.body ?? {};
  try {
    const out = await associateExternalParcelLabel({ shopId, orderId, parcelId, userId: Number(userId),
      trackingNumber: String(b.tracking_number ?? ''), carrier: String(b.carrier ?? ''), trackingUrl: b.tracking_url ?? null,
      labelUrl: b.label_url ?? null, reason: String(b.reason ?? '') });
    return res.status(out.httpStatus).json(out.body);
  } catch (err) {
    return res.status(500).json({ error: `Failed to attach the external label: ${getErrorMessage(err)}` });
  }
};

/**
 * SF-SHIP-S4: Shopify Shipping permission (optional write_orders). Read-only: reports the live grant and Shopify's
 * optional-scope consent URL. `granted: null` = could not be determined (treated as not granted at purchase time).
 */
export const httpGetShopifyShippingPermission = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const inst = await withTenant(shopId, (trx) => trx('shopify_app_installations').where({ shop_id: shopId })
      .orderBy('id', 'desc').first('shop_domain'));
    if (!inst?.shop_domain) return res.json({ connected: false, scope: SHOPIFY_OPTIONAL_SCOPES[0], granted: null, request_url: null });
    let granted: boolean | null = null;
    try { granted = (await shopifyShippingCarrierService.grantedScopes(shopId)).includes('write_orders'); } catch { granted = null; }
    const clientId = process.env.SHOPIFY_API_KEY;
    return res.json({ connected: true, scope: SHOPIFY_OPTIONAL_SCOPES[0], granted,
      request_url: clientId && granted !== true ? buildOptionalScopeRequestUrl(inst.shop_domain, clientId, SHOPIFY_OPTIONAL_SCOPES) : null });
  } catch (error) {
    return res.status(500).json({ error: getErrorMessage(error) });
  }
};
