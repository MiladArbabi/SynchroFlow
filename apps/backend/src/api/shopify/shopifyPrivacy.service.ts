import crypto from 'crypto';
import type { Request, Response } from 'express';
import db, { systemQuery, withTenant } from '@lasyncro/backend-core/db.js';
import { ShopifyWebhookAdapter } from '../webhooks/adapters/shopify.adapter.js';
import { createNotificationOccurrenceInTransaction } from '../../services/notifications/notificationOccurrence.service.js';
import { createNotificationDeliveryTransport } from '../../services/notifications/notificationDeliveryTransport.service.js';
import { lockShopifyAdminCredentialRotation } from '../../services/shopify/shopifyAdminCredential.repository.js';
import {
  lockShopifyUninstallHoldGuard, rearmExhaustedShopifyUninstallVerification,
} from '../../services/shopify/shopifyUninstallVerification.repository.js';
import type { DeliveryTransport } from '../../services/notifications/notificationDeliveryExecution.service.js';

const TOPICS = new Set(['customers/data_request', 'customers/redact', 'shop/redact']);
const TABLE = 'shopify_privacy_requests';
const MAX_ATTEMPTS = 5;
/** Shopify allows 30 days. A data request still open at day 21 is the founder's exception; it never expires. */
const FOUNDER_ESCALATION_MS = 21 * 24 * 60 * 60_000;

function numericCustomerId(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const customer = (payload as { customer?: unknown }).customer;
  if (!customer || typeof customer !== 'object') return null;
  const value = (customer as { id?: unknown }).id;
  const raw = typeof value === 'string' ? value : typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : '';
  const match = /^(?:gid:\/\/shopify\/Customer\/)?([1-9][0-9]*)$/.exec(raw);
  return match?.[1] ?? null;
}

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const customerHashOf = (shopId: number, numericId: string) => sha256(`${shopId}:${numericId}`);
const externalId = (value: unknown): string | null =>
  /^(?:gid:\/\/shopify\/[A-Za-z]+\/)?([1-9][0-9]*)$/.exec(String(value ?? ''))?.[1] ?? null;

type RequestIdentity = { customerId: string | null; email: string | null; orderIds: string[]; dataRequestId: string | null };

/** Who Shopify's signed request names. The e-mail is used in memory; only a shop-scoped digest is stored. */
function requestIdentity(payload: unknown): RequestIdentity {
  const body = (payload && typeof payload === 'object' ? payload : {}) as {
    customer?: { id?: unknown; email?: unknown } | null; orders_requested?: unknown; orders_to_redact?: unknown;
    data_request?: { id?: unknown } | null };
  // A data request and an erasure name the customer's orders under different keys.
  const orders = body.orders_requested ?? body.orders_to_redact;
  const customerId = numericCustomerId(payload);
  const email = typeof body.customer?.email === 'string' ? body.customer.email.trim().toLowerCase() : '';
  return {
    customerId,
    // A present but unreadable id is not replaced by a guess from the e-mail.
    email: (customerId || body.customer?.id == null) && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null,
    orderIds: Array.isArray(orders)
      ? [...new Set(orders.map(externalId).filter((id): id is string => !!id))] : [],
    dataRequestId: externalId(body.data_request?.id),
  };
}

function triggeredAt(req: Request): Date | null {
  const raw = req.headers['x-shopify-triggered-at'];
  const value = typeof raw === 'string' ? new Date(raw) : null;
  return value && Number.isFinite(value.getTime()) ? value : null;
}

function signedBodyDigest(req: Request): string | null {
  const raw = (req as unknown as { rawBody?: unknown }).rawBody;
  return Buffer.isBuffer(raw) ? crypto.createHash('sha256').update(raw).digest('hex') : null;
}

// Review exports contain only customer/order personal fields. In particular,
// internal costs, credentials and arbitrary operational JSON keys never cross
// the owner download boundary even when stored on a matched order event.
const keys = (list: string) => new Set(list.trim().split(/\s+/));

/** Customer data, and the containers that carry it, in Shopify and carrier payloads. */
const EXPORT_JSON_KEYS = keys(`
  id customer customer_id hashedId email contact_email first_name last_name name recipient phone telephone
  shipping_address billing_address shippingAddress billingAddress default_address addresses destination origin_address
  address address1 address2 address_1 address_2 address_divided street house_number street1 street2 street_no
  company company_name city zip postal_code province province_code provinceCode state country country_code countryCode
  country_name iso_2 iso_3 latitude longitude
  shipping_lines shippingLines title tracking_number tracking_numbers trackingInfo tracking_info number location
  order order_id order_number data parcel address_from address_to tracking_status tracking_history status status_date
  fulfillment fulfillments line_items lineItems edges node refunds refund_line_items line_item quantity sku variant_title
  tax_exempt payment_gateway_names browser_ip client_details user_agent accept_language customer_locale
  buyer_accepts_marketing accepts_marketing accepts_marketing_updated_at marketing_opt_in_level verified_email
  email_marketing_consent sms_marketing_consent opt_in_level consent_updated_at
  created_at updated_at processed_at cancelled_at cancel_reason closed_at createdAt updatedAt processedAt cancelledAt`);

/** Free text can name anyone, so the merchant file only says that it exists. */
const NOTE_JSON_KEYS = keys(`note notes note_attributes properties customAttributes return_notes customer_note tags status_details`);

/** What describes the person at an address. Kept only where that person is the purchaser. */
const PLACE_JSON_KEYS = keys(`address address1 address2 address_1 address_2 address_divided street house_number street1 street2
  street_no company company_name city zip postal_code province province_code provinceCode latitude longitude`);
const PERSON_JSON_KEYS = new Set([...PLACE_JSON_KEYS, ...keys(`name first_name last_name email phone telephone
  state country country_code countryCode country_name iso_2 iso_3`)]);
const CONTACT_JSON_KEYS = keys('email phone telephone first_name last_name');

/** Known to hold no customer data, or an access capability. Withheld by rule, so not reported as unknown. */
const WITHHELD_JSON_KEYS = keys(`
  admin_graphql_api_id app_id checkout_id checkout_token cart_token token confirmation_number order_status_url
  access_token refresh_token api_key authorization password secret label_url tracking_url tracking_urls label label_pdf
  location_id user_id device_id merchant_of_record_app_id company_location_id product_id variant_id product variant
  currency presentment_currency currencyCode current_subtotal_price current_total_price current_total_discounts
  current_total_tax subtotal_price total_price total_tax total_discounts total_line_items_price total_outstanding
  total_tip_received total_weight total_shipping_price price total_discount pre_tax_price amount taxes_included
  tax_lines duties_included estimated_taxes discount_allocations discountAllocations
  financial_status fulfillment_status displayFinancialStatus displayFulfillmentStatus fulfillment_service fulfillable_quantity
  current_quantity gift_card grams vendor product_exists requires_shipping taxable variant_inventory_management
  confirmed test source_name sourceName source_identifier source_url name_prefix service shipment_status receipt
  code source carrier_identifier carrierIdentifier delivery_category deliveryCategory is_removed isRemoved
  pageInfo hasNextPage endCursor processing_method
  event carrier message substatus object_id object_created object_updated eta original_eta servicelevel messages
  action timestamp shipment weight contract date_created date_updated date_announced insured_value total_insured_value
  shipment_uuid external_order_id external_shipment_id is_return
  expectedRemaining externalOrderId observedAt mode cycle_id pick_batch_id order_operation_id operation_id
  type verified stage`);
const MONEY_SET_KEY = /(?:_set|Set)$/;

const fullName = (first: unknown, last: unknown): string => (first && last ? `${first} ${last}` : '');
const nameKey = (value: unknown): string => String(value ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

type WithheldItem = { source: string; value: unknown };
type Ownership = 'record' | 'address' | null;

/**
 * One export's view of free JSON and text. Known customer fields pass. Another person's details, or details
 * nobody has shown to be the purchaser's, are withheld with all free text and kept for restricted review.
 * A recipient counts as the purchaser only when the full name is the purchaser's own.
 */
class ExportReview {
  readonly unclassifiedFields = new Set<string>();
  /** Read again by the founder command; the merchant file carries only the sources and counts. */
  readonly withheld: WithheldItem[] = [];
  readonly unknown: WithheldItem[] = [];
  private readonly names = new Set<string>();

  constructor(private readonly customerId: string, private readonly customerHash: string,
    customers: Array<{ first_name?: unknown; last_name?: unknown }>, payloads: unknown[]) {
    const own = payloads.map(payload => (payload as { customer?: Record<string, unknown> } | null)?.customer)
      .filter((customer): customer is Record<string, unknown> => this.isCustomer(customer));
    for (const { first_name, last_name } of [...customers, ...own]) {
      const name = nameKey(fullName(first_name, last_name));
      if (name) this.names.add(name);
    }
  }

  private isCustomer(value: unknown): boolean {
    const record = value && typeof value === 'object' ? value as { id?: unknown; hashedId?: unknown } : {};
    return externalId(record.id) === this.customerId || record.hashedId === this.customerHash;
  }

  isPurchaser(...names: unknown[]): boolean {
    const given = names.map(nameKey).filter(Boolean);
    return given.length > 0 && given.every(name => this.names.has(name));
  }

  withhold(source: string, value: unknown): void {
    this.withheld.push({ source, value });
  }

  /**
   * `record`: the purchaser's record or Shopify's order itself, whose contact fields are the purchaser's.
   * `address`: an entry in the purchaser's own address book, which may name somebody else.
   */
  private describesSomeoneElse(value: Record<string, unknown>, own: Ownership): boolean {
    const present = (set: Set<string>) => Object.keys(value).some(key => set.has(key) && value[key] != null && value[key] !== '');
    const names = [value.name, fullName(value.first_name, value.last_name) || value.first_name || value.last_name];
    if (!present(PLACE_JSON_KEYS) && (own === 'record' || !present(CONTACT_JSON_KEYS))) return false;
    if (own === 'address' && !names.some(Boolean)) return false;
    return !this.isPurchaser(...names);
  }

  json(value: unknown, path: string, own: Ownership = null): unknown {
    if (Array.isArray(value)) return value.map(item => this.json(item, path, own));
    if (!value || typeof value !== 'object') return value;
    const kept: Array<[string, unknown]> = [];
    const hidden = this.describesSomeoneElse(value as Record<string, unknown>, own);
    for (const [key, item] of Object.entries(value)) {
      if (item == null || item === '' || (typeof item === 'object' && !Object.keys(item).length)) continue;
      const at = `${path}.${key}`;
      if (NOTE_JSON_KEYS.has(key) || (hidden && PERSON_JSON_KEYS.has(key))
        || (key === 'recipient' && typeof item !== 'object' && !this.isPurchaser(item))
        || (key === 'location' && typeof item !== 'object')) this.withhold(at, item);
      else if (EXPORT_JSON_KEYS.has(key)) kept.push([key, this.json(item, at,
        key === 'customer' ? (this.isCustomer(item) ? 'record' : null)
          : own === 'record' && ['default_address', 'addresses'].includes(key) ? 'address' : null)]);
      else if (!WITHHELD_JSON_KEYS.has(key) && !MONEY_SET_KEY.test(key)) {
        // A key can itself carry data (for example an e-mail address).
        const field = `${path}.${/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key) ? key : '[unnamed]'}`;
        this.unclassifiedFields.add(field);
        this.unknown.push({ source: field, value: { [key]: item } });
      }
    }
    return Object.fromEntries(kept);
  }
}

/**
 * The one customer of this shop a request is about, or the reason nobody can be named. Every stored
 * trace must agree: a second customer, or a trace without a customer (guest order), discloses and erases nothing.
 */
async function resolveRequestCustomer(trx: Trx, shopId: number, identity: RequestIdentity):
  Promise<{ customerId: string } | { error: 'CUSTOMER_ID_UNRESOLVED' | 'CUSTOMER_ID_AMBIGUOUS' }> {
  const { customerId, email, orderIds } = identity;
  const orders = orderIds.length ? await trx('external_order_identity_map as map')
    .join('orders as o', function joinOrder() {
      this.on('o.lasyncro_order_id', '=', 'map.lasyncro_order_id').andOn('o.shop_id', '=', 'map.shop_id');
    })
    .where({ 'map.shop_id': shopId, 'map.platform': 'shopify' }).whereIn('map.external_order_id', orderIds)
    .select('o.customer_hashed_id') : [];
  const hashes = new Set(orders.map(row => row.customer_hashed_id as string | null).filter(Boolean));
  if (customerId) {
    // Shopify named the customer; an order of somebody else contradicts it.
    return [...hashes].some(hash => hash !== customerHashOf(shopId, customerId))
      ? { error: 'CUSTOMER_ID_AMBIGUOUS' } : { customerId };
  }
  if (!email) return { error: 'CUSTOMER_ID_UNRESOLVED' };
  const orderForms = orderIds.flatMap(id => [id, `gid://shopify/Order/${id}`]);
  const traces: Array<{ customer_id: string | null; customer_email: string | null; by_email: boolean }> = [];
  for (const [table, column] of [['integration_webhook_events', 'payload'], ['domain_events', 'event_payload']]) {
    const query = trx(table).where({ shop_id: shopId }).whereRaw(`(
        lower(btrim(${column} #>> '{customer,email}')) = ? OR lower(btrim(${column}->>'email')) = ?
        OR lower(btrim(${column}->>'contact_email')) = ? OR ${column}->>'order_id' = ANY(?::text[])
        OR ((event_type LIKE 'orders/%' OR event_type LIKE 'orders.%') AND ${column}->>'id' = ANY(?::text[])))`,
    [email, email, email, orderForms, orderForms]);
    if (table === 'integration_webhook_events') query.where({ integration: 'shopify' });
    traces.push(...await query.distinct(trx.raw(`COALESCE(${column} #>> '{customer,id}', ${column}->>'customer_id',
        CASE WHEN event_type LIKE 'customers/%' THEN ${column}->>'id' END) AS customer_id`),
      trx.raw(`lower(btrim(${column} #>> '{customer,email}')) AS customer_email`),
      trx.raw(`COALESCE(lower(btrim(${column} #>> '{customer,email}')) = ? OR lower(btrim(${column}->>'email')) = ?
        OR lower(btrim(${column}->>'contact_email')) = ?, false) AS by_email`, [email, email, email])));
  }
  const byEmail = traces.filter(trace => trace.by_email);
  const ids = new Set(traces.map(trace => externalId(trace.customer_id)).filter((id): id is string => !!id));
  ids.forEach(id => hashes.add(customerHashOf(shopId, id)));
  if (!byEmail.length && !hashes.size) return { error: 'CUSTOMER_ID_UNRESOLVED' };
  const unclear = byEmail.some(trace => !externalId(trace.customer_id)
      || (trace.customer_email && trace.customer_email !== email))
    || orders.some(row => !row.customer_hashed_id) || hashes.size > 1;
  if (unclear) return { error: 'CUSTOMER_ID_AMBIGUOUS' };
  // An order alone, without the e-mail on any record, does not show that it is this person's.
  return byEmail.length && ids.size === 1 ? { customerId: [...ids][0] } : { error: 'CUSTOMER_ID_UNRESOLVED' };
}

/** Called only behind shopify.verify.middleware's raw-body HMAC check. */
export async function shopifyPrivacyWebhookHandler(req: Request, res: Response): Promise<Response> {
  let envelope;
  try { envelope = ShopifyWebhookAdapter.toEnvelope(req); }
  catch { return res.status(400).json({ error: 'INVALID_PRIVACY_WEBHOOK' }); }
  if (!TOPICS.has(envelope.eventType) || !envelope.shopDomain) {
    return res.status(400).json({ error: 'INVALID_PRIVACY_WEBHOOK' });
  }
  try {
    const lookup = await systemQuery(db.raw('SELECT shop_id FROM public.resolve_shopify_reinstall_shop(?)', [envelope.shopDomain]));
    const shopId = Number(lookup.rows?.[0]?.shop_id);
    if (!Number.isSafeInteger(shopId) || shopId <= 0) throw new Error('PRIVACY_SHOP_UNRESOLVED');
    const dataRequest = envelope.eventType === 'customers/data_request';
    const identity = requestIdentity(envelope.rawPayload);
    const { receiptId, customerId } = await withTenant(shopId, async trx => {
      const installation = await trx('shopify_app_installations as i')
        .leftJoin('shopify_admin_credentials as c', function joinCredential() {
          this.on('c.installation_id', '=', 'i.id').andOn('c.shop_id', '=', 'i.shop_id');
        })
        .where('i.shop_id', shopId).andWhere('i.shop_domain', envelope.shopDomain)
        .first('i.id', 'c.credential_generation');
      if (!installation) throw new Error('PRIVACY_INSTALLATION_UNRESOLVED');
      // An erasure that names the customer by id is Shopify's instruction; only an e-mail has to be resolved.
      const resolved = dataRequest || !identity.customerId ? await resolveRequestCustomer(trx, shopId, identity)
        : { customerId: identity.customerId };
      const customerId = 'customerId' in resolved ? resolved.customerId : null;
      // Kept only where the customer id is not enough: on an unresolved request, for the founder to verify against,
      // and on the erasure that clears it.
      const unresolved = envelope.eventType !== 'shop/redact' && !customerId;
      const keepIdentity = unresolved || envelope.eventType === 'customers/redact';
      await trx(TABLE).insert({
        shop_id: shopId, shop_domain: envelope.shopDomain,
        shopify_data_request_id: dataRequest ? identity.dataRequestId : null,
        customer_email_digest: keepIdentity && identity.email ? sha256(`${shopId}:${identity.email}`) : null,
        requested_order_ids: unresolved && identity.orderIds.length ? identity.orderIds : null,
        event_id: envelope.eventId, topic: envelope.eventType,
        customer_numeric_id: customerId,
        installation_id: installation.id,
        credential_generation: installation.credential_generation ?? null,
        // D05: period snapshot at ingress plus Shopify's own trigger time; a request
        // without either is never allowed to erase (privacy_request_in_current_epoch).
        installation_epoch: trx.raw('public.privacy_installation_epoch(?, ?)', [shopId, installation.id]),
        shopify_triggered_at: triggeredAt(req),
        // Signed anchor: the raw body verified by shopify.verify.middleware's HMAC check.
        payload_sha256: signedBodyDigest(req),
        // shop/redact proceeds to the M3 executor gates; a customer topic without a
        // resolvable customer id can never authorize work.
        status: envelope.eventType === 'shop/redact' || customerId ? 'PENDING' : 'ESCALATED',
        error_code: envelope.eventType !== 'shop/redact' && 'error' in resolved ? resolved.error : null,
      // Shopify may repeat one data request under a new event: same event or same request number, one obligation.
      }).onConflict().ignore();
      const receipt = await trx(TABLE).where({ shop_id: shopId, topic: envelope.eventType })
        .where(q => {
          q.where({ event_id: envelope.eventId });
          if (dataRequest && identity.dataRequestId) q.orWhere({ shopify_data_request_id: identity.dataRequestId });
        }).first('id');
      if (!receipt) throw new Error('PRIVACY_RECEIPT_MISSING');
      return { receiptId: String(receipt.id), customerId };
    });
    if (envelope.eventType === 'customers/data_request' && customerId) {
      await prepareCustomerReviewExport(shopId, receiptId);
    } else if (envelope.eventType === 'customers/redact' && customerId) {
      await executeCustomerRedaction(shopId, receiptId);
    } else if (envelope.eventType === 'shop/redact') {
      await executeShopRedaction(shopId, receiptId);
    }
    // Receipt is durable. No privacy outcome is reported as complete here.
    return res.status(200).json({ status: 'received' });
  } catch (error) {
    console.error('[SHOPIFY_PRIVACY_RECEIPT_FAILED]', { kind: 'PERSISTENCE_OR_PROCESSING_FAILURE' });
    return res.status(500).json({ status: 'retry' });
  }
}

/** A later state needs its own founder notice, even after an overdue reminder. */
const FRESH_NOTICE = { escalation_notified_at: null, escalation_notice_attempts: 0,
  escalation_notice_next_at: null, escalation_notice_lease_until: null, escalation_notice_error: null };

type Trx = Parameters<Parameters<typeof withTenant>[1]>[0];

/** One in-app notice per owner and occasion; the occurrence key makes a repeat harmless. */
async function notifyOwners(trx: Trx, shopId: number, receiptId: string, reminder: boolean): Promise<void> {
  const owners = await trx('shop_memberships')
    .where({ shop_id: shopId, role: 'owner' }).whereNull('revoked_at').select('user_id');
  for (const owner of owners) {
    const notice = await createNotificationOccurrenceInTransaction(trx, {
      shopId, userId: Number(owner.user_id), conditionKey: 'privacy_review_required',
      sourceType: 'shopify_privacy_request', sourceId: receiptId,
      occurrenceKey: `${reminder ? 'privacy-reminder' : 'privacy-review'}:${receiptId}`,
      sourceFingerprint: receiptId,
      title: reminder ? 'Privacy request still open' : 'Privacy request needs review',
      message: reminder ? 'Download the customer data in Settings, then confirm receipt.'
        : 'A Shopify customer data request needs your review in Settings.',
      context: { requestId: receiptId },
      actionOverride: {
        route: `/settings/connections?connection=shopify&tab=privacy&request=${encodeURIComponent(receiptId)}`,
        label: 'Review privacy request',
      },
    });
    if (notice.status === 'created') {
      const deliveredAt = new Date();
      await trx('notification_deliveries').insert({
        notification_event_id: notice.notification.id, channel: 'in_app',
        status: 'delivered', attempt_count: 0, next_attempt_at: null,
        sent_at: deliveredAt, delivered_at: deliveredAt,
        created_at: deliveredAt, updated_at: deliveredAt,
      });
    }
  }
}

/** True once a shop erasure covering this request's installation period has run. */
async function shopDataErased(trx: Trx, shopId: number,
  row: { installation_id: number | null; installation_epoch: number | null }): Promise<boolean> {
  return !!await trx(TABLE)
    .where({ shop_id: shopId, topic: 'shop/redact', installation_id: row.installation_id })
    .where('installation_epoch', '>=', row.installation_epoch ?? 0)
    .whereNotNull('db_redacted_at').first('id');
}

/** True once this customer was erased in this request's installation period or a later one. */
async function customerDataErased(trx: Trx, shopId: number, row: { customer_numeric_id: string | null;
  installation_id: number | null; installation_epoch: number | null }): Promise<boolean> {
  if (!row.customer_numeric_id) return false;
  return !!await trx('shopify_redacted_customers')
    .where({ shop_id: shopId, installation_id: row.installation_id,
      customer_hash: crypto.createHash('sha256').update(`${shopId}:${row.customer_numeric_id}`).digest('hex') })
    .where('installation_epoch', '>=', row.installation_epoch ?? 0).first('request_id');
}

async function requestDataErased(trx: Trx, shopId: number, row: { customer_numeric_id: string | null;
  installation_id: number | null; installation_epoch: number | null }): Promise<boolean> {
  return await shopDataErased(trx, shopId, row) || await customerDataErased(trx, shopId, row);
}

/** Lease one due request of `topic`; escalates at its retry (or erasure deadline) boundary. */
async function claimRequest(shopId: number, receiptId: string, topic: string): Promise<number | false> {
  return withTenant(shopId, async trx => {
    const row = await trx(TABLE).where({ id: receiptId, shop_id: shopId,
      topic }).forUpdate().first();
    if (!row || row.status === 'COMPLETED' || row.status === 'ESCALATED') return false;
    // A data request has no time expiry: it stays actionable until completed. Its
    // deadline is kept for the founder reminder. Erasure topics keep their deadline.
    const dataRequest = topic === 'customers/data_request';
    if (dataRequest && await requestDataErased(trx, shopId, row)) {
      await trx(TABLE).where({ id: receiptId, shop_id: shopId }).update({
        status: 'ESCALATED', lease_expires_at: null, error_code: 'PRIVACY_DATA_ERASED',
        ...FRESH_NOTICE, updated_at: new Date(),
      });
      return false;
    }
    if (row.status === 'REVIEW_REQUIRED') {
      // Still the owner's step until receipt is confirmed. 48 hours brings one reminder, nothing else.
      if (dataRequest && new Date(row.deadline_at).getTime() <= Date.now()) await notifyOwners(trx, shopId, receiptId, true);
      return false;
    }
    const overdue = !dataRequest && new Date(row.deadline_at).getTime() <= Date.now();
    if (overdue || Number(row.attempt_count) >= MAX_ATTEMPTS) {
      await trx(TABLE).where({ id: receiptId, shop_id: shopId }).update({
        status: 'ESCALATED', lease_expires_at: null,
        error_code: overdue ? 'PRIVACY_DEADLINE_EXCEEDED' : 'PRIVACY_RETRY_EXHAUSTED', updated_at: new Date(),
      });
      return false;
    }
    if (row.status === 'PROCESSING' && row.lease_expires_at && new Date(row.lease_expires_at).getTime() > Date.now()) return false;
    if (row.status === 'FAILED' && new Date(row.next_attempt_at).getTime() > Date.now()) return false;
    await trx(TABLE).where({ id: receiptId, shop_id: shopId }).update({
      status: 'PROCESSING', attempt_count: Number(row.attempt_count) + 1,
      lease_expires_at: new Date(Date.now() + 5 * 60_000), error_code: null,
      updated_at: new Date(),
    });
    return Number(row.attempt_count) + 1;
  });
}

/** Retryable tenant-scoped preparation; successful preparation remains review-required. */
export async function prepareCustomerReviewExport(shopId: number, receiptId: string): Promise<void> {
  const claimed = await claimRequest(shopId, receiptId, 'customers/data_request');
  if (!claimed) return;
  try {
    await withTenant(shopId, async trx => {
      const row = await trx(TABLE).where({ id: receiptId, shop_id: shopId,
        topic: 'customers/data_request', status: 'PROCESSING', attempt_count: claimed }).forUpdate().first();
      if (!row || !row.customer_numeric_id) throw new Error('PRIVACY_CUSTOMER_ID_UNRESOLVED');
      const customerHash = crypto.createHash('sha256')
        .update(`${shopId}:${row.customer_numeric_id}`).digest('hex');
      // Prove the relational subset is readable as the restricted role. The
      // request remains REVIEW_REQUIRED until the complete data inventory is certified.
      await trx('customers').where({ shop_id: shopId, external_customer_id: customerHash }).count('* as count').first();
      await trx('orders').where({ shop_id: shopId, customer_hashed_id: customerHash }).count('* as count').first();
      await trx(TABLE).where({ id: receiptId, shop_id: shopId, status: 'PROCESSING', attempt_count: claimed }).update({
        status: 'REVIEW_REQUIRED', lease_expires_at: null,
        review_available_until: null, updated_at: new Date(),
      });
      await notifyOwners(trx, shopId, receiptId, false);
    });
  } catch (error) {
    await withTenant(shopId, async trx => {
      await trx(TABLE).where({ id: receiptId, shop_id: shopId, status: 'PROCESSING', attempt_count: claimed }).update({
        status: claimed >= MAX_ATTEMPTS ? 'ESCALATED' : 'FAILED', lease_expires_at: null,
        next_attempt_at: new Date(Date.now() + Math.min(5 * 60_000 * 2 ** (claimed - 1), 60 * 60_000)),
        error_code: claimed >= MAX_ATTEMPTS ? 'PRIVACY_RETRY_EXHAUSTED' : 'EXPORT_PREPARATION_FAILED',
        updated_at: new Date(),
      });
    });
    throw error;
  }
}

async function recordAttemptFailure(shopId: number, receiptId: string, claimed: number, code: string): Promise<void> {
  await withTenant(shopId, async trx => {
    await trx(TABLE).where({ id: receiptId, shop_id: shopId, status: 'PROCESSING', attempt_count: claimed }).update({
      status: claimed >= MAX_ATTEMPTS ? 'ESCALATED' : 'FAILED', lease_expires_at: null,
      next_attempt_at: new Date(Date.now() + Math.min(5 * 60_000 * 2 ** (claimed - 1), 60 * 60_000)),
      error_code: claimed >= MAX_ATTEMPTS ? 'PRIVACY_RETRY_EXHAUSTED' : code,
      updated_at: new Date(),
    });
  });
}

/**
 * D03 customer redaction. Scope is derived inside the bounded executor
 * function from this durable receipt only; sf_app holds no direct authority.
 */
export async function executeCustomerRedaction(shopId: number, receiptId: string): Promise<void> {
  const claimed = await claimRequest(shopId, receiptId, 'customers/redact');
  if (!claimed) return;
  try {
    await withTenant(shopId, trx => trx.raw(
      'SELECT public.execute_shopify_customer_redaction(?::uuid) AS outcome', [receiptId]));
  } catch (error) {
    await recordAttemptFailure(shopId, receiptId, claimed, 'REDACTION_FAILED');
    throw error;
  }
}

/**
 * C2.2: an identical shop/redact from an earlier period needs a 48-hour-old verified uninstall
 * (migration 0281). Local settlement trails Shopify by minutes, so a genuine request can arrive
 * just before that; wait for it. An earlier copy is not deferred: the gate escalates it.
 */
async function deferRepeatedShopRedaction(shopId: number, receiptId: string): Promise<boolean> {
  return withTenant(shopId, async trx => {
    const result = await trx.raw(`
      UPDATE shopify_privacy_requests r
      SET status = 'PENDING', error_code = 'PRIVACY_REDACTION_WINDOW_PENDING',
          next_attempt_at = ending.uninstalled_at + interval '48 hours', updated_at = now()
      FROM (SELECT installation_id, max(uninstalled_at) AS uninstalled_at
            FROM shopify_privacy_installation_markers WHERE shop_id = :shopId GROUP BY installation_id) ending
      WHERE r.id = :receiptId AND r.shop_id = :shopId AND r.topic = 'shop/redact'
        AND r.status IN ('PENDING', 'FAILED') AND ending.installation_id = r.installation_id
        AND r.installation_epoch = public.privacy_installation_epoch(r.shop_id, r.installation_id)
        AND EXISTS (SELECT 1 FROM shopify_app_installations i
          WHERE i.id = r.installation_id AND i.shop_id = r.shop_id AND i.uninstalled_at IS NOT NULL)
        AND ending.uninstalled_at < r.created_at
        AND ending.uninstalled_at > now() - interval '48 hours'
        AND ending.uninstalled_at <= now() - interval '47 hours'
        AND EXISTS (SELECT 1 FROM shopify_privacy_requests o
          WHERE o.shop_id = r.shop_id AND o.topic = r.topic AND o.payload_sha256 = r.payload_sha256
            AND o.installation_epoch < r.installation_epoch)
      RETURNING r.id`, { shopId, receiptId });
    return result.rows.length > 0;
  });
}

const ERASURE_LOCK_ATTEMPTS = 5;

/**
 * Serialize an erasure with every installation transition before the executor re-reads
 * authority: T2, then the tenant row (the canonical order), then the exclusive erasure lock.
 * lock_timeout stays below PostgreSQL's 1s deadlock_timeout, so this transaction always yields,
 * holding nothing, to a writer that is already inside the tenant.
 */
async function eraseShopSerialized(shopId: number, receiptId: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await withTenant(shopId, async trx => {
        await trx.raw("SET LOCAL lock_timeout = '750ms'");
        await lockShopifyAdminCredentialRotation(trx, shopId);
        await lockShopifyUninstallHoldGuard(trx, shopId);
        await trx.raw("SELECT pg_advisory_xact_lock(hashtextextended('privacy_shop_erasure:' || ?::text, 1076))", [shopId]);
        await trx.raw('SET LOCAL lock_timeout = DEFAULT');
        const result = await trx.raw('SELECT public.execute_shopify_shop_redaction(?::uuid) AS outcome', [receiptId]);
        // Customer erasures still waiting for an identity keep nothing about a person once the shop is erased.
        await trx(TABLE).where({ shop_id: shopId, topic: 'customers/redact' })
          .whereExists(trx(TABLE).where({ id: receiptId, shop_id: shopId }).whereNotNull('db_redacted_at').select(trx.raw('1')))
          .where(q => q.whereNotNull('customer_email_digest').orWhereNotNull('requested_order_ids'))
          .update({ customer_email_digest: null, requested_order_ids: null });
        if (result.rows?.[0]?.outcome === 'ESCALATED_NOT_FENCED') {
          await rearmExhaustedShopifyUninstallVerification(trx, shopId);
        }
      });
      return;
    } catch (error) {
      if ((error as { code?: string })?.code !== '55P03' || attempt >= ERASURE_LOCK_ATTEMPTS) throw error;
    }
  }
}

/**
 * D04 shop erasure. The bounded executor checks shop identity, the request's installation
 * period and fenced authority before any deletion; success stays non-final (ESCALATED /
 * EXTERNAL_ERASURE_OUTSTANDING) while external obligations remain.
 */
export async function executeShopRedaction(shopId: number, receiptId: string): Promise<void> {
  if (await deferRepeatedShopRedaction(shopId, receiptId)) return;
  const claimed = await claimRequest(shopId, receiptId, 'shop/redact');
  if (!claimed) return;
  try {
    await eraseShopSerialized(shopId, receiptId);
  } catch (error) {
    await recordAttemptFailure(shopId, receiptId, claimed, 'SHOP_ERASURE_FAILED');
    throw error;
  }
}

/** Durable operator notice, independent of merchant users erased by shop/redact.
 * Resend receives only a request UUID, topic and non-identifying status code.
 * Its delivery ID, stable per request and outcome, is also its provider idempotency key on retry.
 */
export function isPrivacyEscalationRecipient(recipient: string | undefined): recipient is string {
  return !!recipient && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(recipient);
}

export async function sendPrivacyEscalation(shopId: number, receiptId: string,
  transport: DeliveryTransport = createNotificationDeliveryTransport(),
  recipient: string | undefined = process.env.PRIVACY_ESCALATION_EMAIL): Promise<'sent' | 'failed' | 'skipped'> {
  const claim = await withTenant(shopId, async trx => {
    const row = await trx(TABLE).where({ id: receiptId, shop_id: shopId }).forUpdate().first();
    const now = Date.now();
    const overdue = !!row && row.topic === 'customers/data_request'
      && !['ESCALATED', 'COMPLETED'].includes(row.status) && new Date(row.created_at).getTime() + FOUNDER_ESCALATION_MS <= now;
    if (!row || (row.status !== 'ESCALATED' && !overdue) || row.escalation_notified_at
      || (row.escalation_notice_next_at && new Date(row.escalation_notice_next_at).getTime() > now)
      || (row.escalation_notice_lease_until && new Date(row.escalation_notice_lease_until).getTime() > now)) return null;
    const attempt = Number(row.escalation_notice_attempts) + 1;
    await trx(TABLE).where({ id: receiptId, shop_id: shopId }).update({
      escalation_notice_attempts: attempt,
      escalation_notice_lease_until: new Date(now + 60_000),
      escalation_notice_error: null,
    });
    const rawCode = String(overdue ? 'PRIVACY_REQUEST_OVERDUE' : row.exception_reason ?? row.error_code ?? 'PRIVACY_ESCALATED');
    // A finished database erasure is not an escalation; only its follow-up is due.
    const erased = (row.error_code === 'EXTERNAL_ERASURE_OUTSTANDING' && !!row.db_redacted_at)
      || row.error_code === 'ERASURE_ALREADY_RECORDED';
    return { attempt, erased, overdue, status: String(row.status), topic: String(row.topic),
      code: /^[A-Z][A-Z0-9_]{0,80}$/.test(rawCode) ? rawCode : 'PRIVACY_ESCALATED' };
  });
  if (!claim) return 'skipped';
  let outcome: Awaited<ReturnType<DeliveryTransport>>;
  if (!isPrivacyEscalationRecipient(recipient)) {
    outcome = { kind: 'terminal_failure', error: 'PRIVACY_ESCALATION_RECIPIENT_MISSING', terminalReason: 'configuration' };
  } else {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      outcome = await transport({ deliveryId: `${receiptId}:${claim.code}`, notificationEventId: receiptId,
        shopId, userId: 0, channel: 'email', recipient,
        title: claim.erased ? 'LaSyncro privacy erasure completed'
          : claim.overdue ? 'LaSyncro privacy request overdue' : 'LaSyncro privacy request escalated',
        body: `Privacy request ${receiptId}; topic ${claim.topic}; code ${claim.code}. ${!claim.erased
          ? 'Review the restricted privacy case record.'
          : claim.code === 'ERASURE_ALREADY_RECORDED'
            ? 'This period was already erased. No action is needed; it closes with the original request.'
            : 'The database erasure succeeded. Complete the follow-up checks in the restricted case record.'}`,
        action: null }, { signal: controller.signal, deadlineAt: Date.now() + 20_000 });
    } catch {
      outcome = { kind: 'retryable_failure', error: 'PRIVACY_ESCALATION_TRANSPORT_FAILED' };
    } finally { clearTimeout(timeout); }
  }
  await withTenant(shopId, trx => trx(TABLE)
    .where({ id: receiptId, shop_id: shopId, status: claim.status, escalation_notice_attempts: claim.attempt })
    .update(outcome.kind === 'accepted'
      ? { escalation_notified_at: new Date(), escalation_notice_lease_until: null,
        escalation_notice_next_at: null, escalation_notice_error: null }
      : { escalation_notice_lease_until: null,
        escalation_notice_next_at: new Date(Date.now() + Math.min(5 * 60_000 * 2 ** Math.min(claim.attempt - 1, 4), 60 * 60_000)),
        escalation_notice_error: outcome.error }));
  if (outcome.kind !== 'accepted') {
    console.error('[SHOPIFY_PRIVACY_ESCALATION_NOTICE_FAILED]', { requestId: receiptId, code: outcome.error });
    return 'failed';
  }
  return 'sent';
}

/** Durable sweep: only tenant identifiers cross the privileged discovery boundary. */
export async function runShopifyPrivacyRecoveryCycle(): Promise<{ examined: number; failed: number }> {
  const result = await systemQuery(db.raw('SELECT shop_id FROM public.list_due_shopify_privacy_tenants()'));
  let examined = 0;
  let failed = 0;
  for (const tenant of result.rows as Array<{ shop_id: number }>) {
    const shopId = Number(tenant.shop_id);
    try {
      const ids = await withTenant(shopId, trx => trx(TABLE)
        .where({ shop_id: shopId })
        .whereIn('topic', ['customers/data_request', 'customers/redact', 'shop/redact'])
        .whereIn('status', ['PENDING', 'FAILED', 'PROCESSING', 'REVIEW_REQUIRED'])
        .where(q => q.where('deadline_at', '<=', new Date())
          .orWhere(q2 => q2.whereIn('status', ['PENDING', 'FAILED']).where('next_attempt_at', '<=', new Date()))
          .orWhere(q2 => q2.where('status', 'PROCESSING').where('lease_expires_at', '<=', new Date()))
          .orWhere(q2 => q2.where('status', 'REVIEW_REQUIRED').where('review_available_until', '<=', new Date())))
        .orderBy('created_at').limit(100).select('id', 'topic'));
      for (const row of ids) {
        examined++;
        try {
          if (row.topic === 'customers/redact') await executeCustomerRedaction(shopId, String(row.id));
          else if (row.topic === 'shop/redact') await executeShopRedaction(shopId, String(row.id));
          else await prepareCustomerReviewExport(shopId, String(row.id));
        }
        catch { failed++; }
      }
      const escalations = await withTenant(shopId, trx => trx(TABLE)
        .where({ shop_id: shopId }).whereNull('escalation_notified_at')
        .where(q => q.where('status', 'ESCALATED').orWhere(q2 => q2.where('topic', 'customers/data_request')
          .whereNot('status', 'COMPLETED').where('created_at', '<=', new Date(Date.now() - FOUNDER_ESCALATION_MS))))
        .where(q => q.whereNull('escalation_notice_next_at').orWhere('escalation_notice_next_at', '<=', new Date()))
        .where(q => q.whereNull('escalation_notice_lease_until').orWhere('escalation_notice_lease_until', '<=', new Date()))
        .orderBy('created_at').limit(100).select('id'));
      for (const row of escalations) {
        examined++;
        try { if (await sendPrivacyEscalation(shopId, String(row.id)) === 'failed') failed++; }
        catch { failed++; console.error('[SHOPIFY_PRIVACY_ESCALATION_NOTICE_FAILED]', { requestId: String(row.id), code: 'PERSISTENCE_FAILURE' }); }
      }
    } catch (error) {
      failed++;
      console.error('[SHOPIFY_PRIVACY_RECOVERY_TENANT_FAILED]', { shopId });
    }
  }
  return { examined, failed };
}

function owner(req: Request): boolean {
  return req.user?.actorType === 'shop_user' && !!req.user.shopId
    && Array.isArray(req.user.roles) && req.user.roles.includes('owner');
}

export async function retryPrivacyRequest(req: Request, res: Response): Promise<Response> {
  if (!owner(req)) return res.status(403).json({ error: 'OWNER_REQUIRED' });
  const shopId = req.user!.shopId!;
  const requestId = typeof req.params.id === 'string' ? req.params.id : '';
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) return res.status(400).json({ error: 'INVALID_REQUEST_ID' });
  try {
    await prepareCustomerReviewExport(shopId, requestId);
    const row = await withTenant(shopId, trx => trx(TABLE)
      .where({ id: requestId, shop_id: shopId }).first('status', 'error_code'));
    return row ? res.status(202).json({ status: row.status, errorCode: row.error_code })
      : res.status(404).json({ error: 'NOT_FOUND' });
  } catch {
    return res.status(503).json({ error: 'RETRY_PENDING' });
  }
}

export async function listPrivacyRequests(req: Request, res: Response): Promise<Response> {
  if (!owner(req)) return res.status(403).json({ error: 'OWNER_REQUIRED' });
  const rows = await withTenant(req.user!.shopId!, trx => trx(TABLE)
    .where({ shop_id: req.user!.shopId! })
    .orderBy('created_at', 'desc')
    .select('id', 'topic', 'status', 'attempt_count', 'error_code',
      'review_available_until', 'review_downloaded_at', 'export_sha256', 'receipt_confirmed_at', 'created_at', 'updated_at'));
  return res.json({ requests: rows });
}

// Event and operational JSON can carry signed provider links or credentials.
// These are access capabilities, not customer export data.
const SENSITIVE_KEY = /^(?:label_?url|tracking_?url|api_?key|access_?token|refresh_?token|authorization|password|secret)$/i;

/** Same content, same text: row and key order do not change an export's identity. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).sort().join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

type PrivacyExport = { body: Record<string, unknown>; exportSha256: string; reviewRequired: boolean; withheld: WithheldItem[] };

/** Owner-only review export of tenant-scoped customer and linked order stores.
 * It is deliberately not a completed Shopify data-request response while
 * application logs and provider-hosted labels remain unverified.
 */
async function readPrivacyExport(trx: Trx, shopId: number, requestId: string):
  Promise<PrivacyExport | { unavailable: true } | null> {
    const receipt = await trx(TABLE).where({ id: requestId, shop_id: shopId, topic: 'customers/data_request' })
      .first('id', 'status', 'error_code', 'customer_numeric_id', 'installation_id', 'installation_epoch');
    const closed = receipt?.status === 'COMPLETED' || receipt?.error_code === 'PRIVACY_DATA_ERASED';
    if (!receipt || (!receipt.customer_numeric_id && !closed)) return null;
    // Generated on demand, never stored: open while the request is outstanding.
    const outstanding = receipt.status === 'REVIEW_REQUIRED'
      || (receipt.status === 'ESCALATED' && receipt.error_code === 'EXTERNAL_ERASURE_OUTSTANDING');
    if (!outstanding) return { unavailable: true as const };
    // An erased customer has nothing left to export: refuse rather than deliver an empty file.
    const refuseErased = async () => {
      await trx(TABLE).where({ id: requestId, shop_id: shopId, status: 'REVIEW_REQUIRED' }).update({
        status: 'ESCALATED', error_code: 'PRIVACY_DATA_ERASED', ...FRESH_NOTICE, updated_at: new Date() });
      return { unavailable: true as const };
    };
    if (await requestDataErased(trx, shopId, receipt)) return refuseErased();
    const customerHash = crypto.createHash('sha256')
      .update(`${shopId}:${receipt.customer_numeric_id}`).digest('hex');
    const customers = await trx('customers').where({ shop_id: shopId, external_customer_id: customerHash })
      .select('email', 'first_name', 'last_name', 'created_at', 'updated_at');
    const orders = await trx('orders').where({ shop_id: shopId, customer_hashed_id: customerHash })
      .select('lasyncro_order_id', 'currency', 'total_price', 'payment_state',
        'shipping_name', 'shipping_address1', 'shipping_address2', 'shipping_city',
        'shipping_zip', 'shipping_phone', 'shipping_province', 'shipping_country_code',
        'order_created_at', 'order_updated_at',
        // Shopify's present figures for the same order (AMD-2).
        'shopify_financial_status', 'current_total_price', 'current_subtotal_price', 'current_total_tax',
        'total_received', 'total_refunded', 'total_outstanding', 'financials_source_at');
    const orderIds = orders.map(row => String(row.lasyncro_order_id));
    const lineItems = orderIds.length ? await trx('order_line_items')
      .whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'title', 'quantity', 'unit_price', 'line_total') : [];
    const refunds = orderIds.length ? await trx('refund_executions')
      .whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'total_refund_amount', 'returned_amount', 'pending_amount', 'executed_at') : [];
    const orderIdentities = orderIds.length ? await trx('external_order_identity_map')
      .where({ shop_id: shopId, platform: 'shopify' }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'external_order_id', 'external_order_name') : [];
    const externalOrderForms = orderIdentities.flatMap(row => {
      const id = String(row.external_order_id);
      return [id, `gid://shopify/Order/${id}`];
    });
    const customerIds = [receipt.customer_numeric_id, `gid://shopify/Customer/${receipt.customer_numeric_id}`];
    // Every JSON predicate is bound to this customer or to an order already
    // selected by orders.customer_hashed_id under the same tenant RLS context.
    const webhookPayloads = await trx('integration_webhook_events')
      .where({ shop_id: shopId, integration: 'shopify' })
      .whereRaw(`(
        payload #>> '{customer,id}' = ANY(?::text[])
        OR payload->>'customer_id' = ANY(?::text[])
        OR payload #>> '{customer,hashedId}' = ?
        OR payload->>'order_id' = ANY(?::text[])
        OR payload #>> '{order,id}' = ANY(?::text[])
        OR (event_type LIKE 'orders/%' AND payload->>'id' = ANY(?::text[]))
      )`, [customerIds, customerIds, customerHash, externalOrderForms, externalOrderForms, externalOrderForms])
      .select('event_type', 'payload');
    const domainEventPayloads = await trx('domain_events')
      .where({ shop_id: shopId })
      .whereRaw(`(
        event_payload #>> '{customer,id}' = ANY(?::text[])
        OR event_payload->>'customer_id' = ANY(?::text[])
        OR event_payload #>> '{customer,hashedId}' = ?
        OR event_payload->>'order_id' = ANY(?::text[])
        OR event_payload #>> '{order,id}' = ANY(?::text[])
        OR ((event_type LIKE 'orders/%' OR event_type LIKE 'orders.%')
          AND event_payload->>'id' = ANY(?::text[]))
      )`, [customerIds, customerIds, customerHash, externalOrderForms, externalOrderForms, externalOrderForms])
      .select('event_type', 'event_time', 'event_payload');
    const shipmentTracking = orderIds.length ? await trx('order_shipment_tracking')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'carrier_code', 'tracking_number', 'tracking_url', 'label_url', 'label_pdf') : [];
    const shipmentTrackingExport = () => shipmentTracking.map(row => ({
      ...row,
      label_url: row.label_url ? '[provider URL withheld]' : null,
      tracking_url: row.tracking_url ? '[provider URL withheld]' : null,
      ...labelOf(row),
    }));
    const carrierTrackingPayloads = orderIds.length ? await trx('parcel_tracking_events')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'event_type', 'event_timestamp', 'location', 'raw_payload') : [];
    const labelPurchaseAttempts = orderIds.length ? await trx('carrier_label_purchase_attempts')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'provider_api', 'outcome_detail', 'resolution_evidence', 'void_evidence',
        'resolution_reason', 'void_reason') : [];
    const deliveryCommitments = orderIds.length ? await trx('order_delivery_commitments')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'presented_name', 'shipping_lines') : [];
    const reconciliationIntents = orderIds.length ? await trx('order_reconciliation_intents')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'observed') : [];
    const fulfillmentWritebacks = orderIds.length ? await trx('shopify_fulfillment_writebacks')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'request', 'outcome_detail') : [];
    const packResolutionEvents = orderIds.length ? await trx('pack_order_resolution_events')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('operation_id', 'lasyncro_order_id', 'outcome', 'request', 'result', 'recorded_at') : [];
    // Carrier webhooks name a parcel, not an order. A number also used by another customer's order proves nothing.
    const trackingNumbers = [...new Set(shipmentTracking.map(row => row.tracking_number).filter(Boolean).map(String))];
    const sharedNumbers = new Set(trackingNumbers.length ? (await trx('order_shipment_tracking')
      .where({ shop_id: shopId }).whereIn('tracking_number', trackingNumbers).whereNotIn('lasyncro_order_id', orderIds)
      .distinct('tracking_number')).map(row => String(row.tracking_number)) : []);
    const ownNumbers = trackingNumbers.filter(number => !sharedNumbers.has(number));
    const carrierWebhookPayloads = ownNumbers.length ? await trx('integration_webhook_events')
      .where({ shop_id: shopId }).whereIn('integration', ['shippo', 'sendcloud'])
      .whereRaw(`COALESCE(payload #>> '{data,tracking_number}', payload #>> '{parcel,tracking_number}') = ANY(?::text[])`,
        [ownNumbers])
      .select('integration', 'event_type', 'received_at', 'payload') : [];
    // Operator text on this customer's returns, refunds and Pack decisions.
    const refundNotes = orderIds.length ? await trx('refund_executions').whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'return_notes') : [];
    const refundLineNotes = orderIds.length ? await trx('refund_execution_line_items as line')
      .join('order_revenue_units as unit', 'unit.lasyncro_revenue_unit_id', 'line.lasyncro_revenue_unit_id')
      .whereIn('unit.lasyncro_order_id', orderIds)
      .select('unit.lasyncro_order_id', 'line.condition_notes', 'line.decision_notes') : [];
    const returnNotes = orderIds.length ? await trx('return_jobs')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'notes', 'return_notes', 'decision_notes') : [];
    const packNotes = orderIds.length ? await trx('pack_decision_requests')
      .where({ shop_id: shopId }).whereIn('lasyncro_order_id', orderIds)
      .select('lasyncro_order_id', 'note') : [];
    // An erasure that committed while these reads ran may have emptied some of them.
    if (await requestDataErased(trx, shopId, receipt)) return refuseErased();
    const review = new ExportReview(String(receipt.customer_numeric_id), customerHash, customers,
      [...webhookPayloads.map(row => row.payload), ...domainEventPayloads.map(row => row.event_payload)]);
    // The recipient of an order can be anyone. Without the purchaser's own full name, delivery details are withheld.
    const ownDelivery = new Set(orders.filter(row => review.isPurchaser(row.shipping_name)).map(row => String(row.lasyncro_order_id)));
    const withheldUnlessOwn = <T extends Record<string, unknown>>(table: string, row: T, columns: string[]): T => {
      if (ownDelivery.has(String(row.lasyncro_order_id))) return row;
      const present = columns.filter(column => row[column] != null && row[column] !== '');
      present.forEach(column => review.withhold(`${table}.${column}`, row[column]));
      return { ...row, ...Object.fromEntries(present.map(column => [column, null])) };
    };
    const labelOf = (row: { lasyncro_order_id: string; label_pdf: Buffer | null }) => {
      const { label_pdf } = withheldUnlessOwn('order_shipment_tracking', { lasyncro_order_id: row.lasyncro_order_id,
        label_pdf: row.label_pdf ? Buffer.from(row.label_pdf).toString('base64') : null }, ['label_pdf']);
      return { label_pdf, label_pdf_encoding: label_pdf ? 'base64' : null };
    };
    const labelReasons = labelPurchaseAttempts.map(({ lasyncro_order_id, resolution_reason, void_reason }) =>
      ({ lasyncro_order_id, resolution_reason, void_reason }));
    const notes = ([['refund_executions', refundNotes], ['refund_execution_line_items', refundLineNotes],
      ['return_jobs', returnNotes], ['pack_decision_requests', packNotes],
      ['carrier_label_purchase_attempts', labelReasons]] as Array<[string, Array<Record<string, unknown>>]>)
      .flatMap(([table, rows]) => rows.flatMap(({ lasyncro_order_id, ...texts }) => Object.entries(texts)
        .filter(([, text]) => typeof text === 'string' && text.trim())
        .map(([column, text]) => {
          review.withhold(`${table}.${column}`, text);
          return { lasyncro_order_id, source: `${table}.${column}` };
        })));
    const exported = { receiptId: receipt.id, requestStatus: receipt.status,
      databaseComplete: false, externalComplete: false, complete: false,
      customerId: receipt.customer_numeric_id,
      coverage: [
        'customers', 'orders', 'order_line_items', 'refund_executions', 'external_order_identity_map',
        'integration_webhook_events', 'domain_events', 'order_shipment_tracking',
        'parcel_tracking_events', 'carrier_label_purchase_attempts', 'order_delivery_commitments',
        'order_reconciliation_intents', 'shopify_fulfillment_writebacks', 'pack_order_resolution_events',
        'refund_execution_line_items', 'return_jobs', 'pack_decision_requests',
      ],
      coverageGaps: [
        'founder-assisted review of remaining customer/order-linked free text and JSON is required before database coverage can be certified',
        'application logs from malformed order ingestion are not available through tenant-scoped storage',
        'provider-hosted label files referenced by label_url are not stored in this database',
      ],
      customers, orders: orders.map(row => withheldUnlessOwn('orders', row, ['shipping_name', 'shipping_address1', 'shipping_address2',
        'shipping_city', 'shipping_zip', 'shipping_phone', 'shipping_province', 'shipping_country_code'])),
      lineItems, refunds, orderIdentities, notes,
      webhookPayloads: webhookPayloads.map(row => ({ ...row,
        payload: review.json(row.payload, 'integration_webhook_events.payload', 'record') })),
      carrierWebhookPayloads: carrierWebhookPayloads.map(row => ({ ...row,
        payload: review.json(row.payload, 'integration_webhook_events.payload') })),
      domainEventPayloads: domainEventPayloads.map(row => ({ ...row,
        event_payload: review.json(row.event_payload, 'domain_events.event_payload', 'record') })),
      shipmentTracking: shipmentTrackingExport(),
      carrierTrackingPayloads: carrierTrackingPayloads.map(row => ({ ...withheldUnlessOwn('parcel_tracking_events', row, ['location']),
        raw_payload: review.json(row.raw_payload, 'parcel_tracking_events.raw_payload') })),
      labelPurchaseAttempts: labelPurchaseAttempts.map(({ resolution_reason: _resolution, void_reason: _void, ...row }) => ({ ...row,
        outcome_detail: review.json(row.outcome_detail, 'carrier_label_purchase_attempts.outcome_detail'),
        resolution_evidence: review.json(row.resolution_evidence, 'carrier_label_purchase_attempts.resolution_evidence'),
        void_evidence: review.json(row.void_evidence, 'carrier_label_purchase_attempts.void_evidence') })),
      deliveryCommitments: deliveryCommitments.map(row => ({ ...row,
        shipping_lines: review.json(row.shipping_lines, 'order_delivery_commitments.shipping_lines') })),
      reconciliationIntents: reconciliationIntents.map(row => ({ ...row,
        observed: review.json(row.observed, 'order_reconciliation_intents.observed') })),
      fulfillmentWritebacks: fulfillmentWritebacks.map(row => ({ ...row,
        request: review.json(row.request, 'shopify_fulfillment_writebacks.request'),
        outcome_detail: review.json(row.outcome_detail, 'shopify_fulfillment_writebacks.outcome_detail') })),
      packResolutionEvents: packResolutionEvents.map(row => ({ ...row,
        request: review.json(row.request, 'pack_order_resolution_events.request'),
        result: review.json(row.result, 'pack_order_resolution_events.result') })) };
    // What a person must still look at. Sources and counts only; nothing withheld is exposed or dropped unseen.
    const withheldCounts: Record<string, number> = {};
    for (const { source } of review.withheld) withheldCounts[source] = (withheldCounts[source] ?? 0) + 1;
    const reviewRequired = review.unclassifiedFields.size + review.withheld.length + sharedNumbers.size > 0;
    const { requestStatus, ...content } = JSON.parse(JSON.stringify({ ...exported, review: {
      required: reviewRequired, unclassifiedFields: [...review.unclassifiedFields].sort(),
      notesToCheck: notes.length, withheld: withheldCounts, sharedTrackingNumbers: sharedNumbers.size } },
    (key, value) => SENSITIVE_KEY.test(key) && value != null ? '[withheld]' : value)) as Record<string, unknown>;
    const exportSha256 = sha256(canonical(content));
    return { body: { exportSha256, requestStatus, ...content }, exportSha256, reviewRequired,
      withheld: [...review.withheld, ...review.unknown] };
}

/**
 * What the merchant file left out, read from the live records and stored nowhere. Only the founder command
 * (scripts/privacy/complete-shopify-privacy.cjs) calls this; no route does.
 */
export async function readWithheldPrivacyContent(shopId: number, requestId: string):
  Promise<{ requestId: string; exportSha256: string; withheld: WithheldItem[] } | null> {
  const read = await withTenant(shopId, trx => readPrivacyExport(trx, shopId, requestId));
  if (!read || !('body' in read)) return null;
  const withheld = JSON.parse(JSON.stringify(read.withheld,
    (key, value) => SENSITIVE_KEY.test(key) && value != null ? '[withheld]' : value)) as WithheldItem[];
  return { requestId, exportSha256: read.exportSha256, withheld };
}

/** Generates the file. That it was generated does not show it was received, so the request stays with the owner. */
export async function downloadPrivacyReviewExport(req: Request, res: Response): Promise<Response> {
  if (!owner(req)) return res.status(403).json({ error: 'OWNER_REQUIRED' });
  const shopId = req.user!.shopId!;
  const requestId = typeof req.params.id === 'string' ? req.params.id : '';
  if (!/^[0-9a-f-]{36}$/i.test(requestId)) return res.status(400).json({ error: 'INVALID_REQUEST_ID' });
  const result = await withTenant(shopId, async trx => {
    const read = await readPrivacyExport(trx, shopId, requestId);
    // A confirmed file stays the confirmed one, also when support downloads are repeated.
    if (read && 'body' in read) await trx(TABLE).where({ id: requestId, shop_id: shopId }).whereNull('receipt_confirmed_at')
      .update({ review_downloaded_at: new Date(), export_sha256: read.exportSha256, export_review_required: read.reviewRequired });
    return read;
  });
  if (!result) return res.status(404).json({ error: 'NOT_FOUND' });
  if ('unavailable' in result) return res.status(410).json({ error: 'REVIEW_EXPORT_UNAVAILABLE' });
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="privacy-review-${requestId}.json"`);
  return res.status(200).send(JSON.stringify(result.body));
}

const CONFIRMATION_ERRORS: Record<string, [number, string]> = {
  PRIVACY_CONFIRMATION_FORBIDDEN: [403, 'OWNER_REQUIRED'],
  PRIVACY_CONFIRMATION_SCOPE: [404, 'NOT_FOUND'],
  PRIVACY_CONFIRMATION_EXPORT: [409, 'EXPORT_MISMATCH'],
  PRIVACY_CONFIRMATION_NOT_ELIGIBLE: [409, 'NOT_READY'],
  PRIVACY_CONFIRMATION_ERASED: [410, 'REVIEW_EXPORT_UNAVAILABLE'],
};

/**
 * The owner has this exact export. It is generated again here, so data that changed since the download needs
 * a new one. The database function re-checks everything and alone decides: completed, or an exception.
 */
export async function confirmPrivacyExportReceipt(req: Request, res: Response): Promise<Response> {
  const userId = Number(req.user?.userId);
  if (!owner(req) || !Number.isSafeInteger(userId)) return res.status(403).json({ error: 'OWNER_REQUIRED' });
  const shopId = req.user!.shopId!;
  const requestId = typeof req.params.id === 'string' ? req.params.id : '';
  const exportSha256 = (req.body as { exportSha256?: unknown } | undefined)?.exportSha256;
  if (!/^[0-9a-f-]{36}$/i.test(requestId) || typeof exportSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(exportSha256)) {
    return res.status(400).json({ error: 'INVALID_CONFIRMATION' });
  }
  try {
    const [status, body] = await withTenant(shopId, async (trx): Promise<[number, object]> => {
      const row = await trx(TABLE).where({ id: requestId, shop_id: shopId, topic: 'customers/data_request' }).forUpdate()
        .first('status', 'export_sha256', 'export_review_required', 'receipt_confirmed_at');
      if (!row) return [404, { error: 'NOT_FOUND' }];
      if (!row.receipt_confirmed_at && row.status === 'REVIEW_REQUIRED' && row.export_sha256 === exportSha256) {
        const fresh = await readPrivacyExport(trx, shopId, requestId);
        if (!fresh) return [404, { error: 'NOT_FOUND' }];
        if ('unavailable' in fresh) return [410, { error: 'REVIEW_EXPORT_UNAVAILABLE' }];
        if (fresh.exportSha256 !== row.export_sha256 || fresh.reviewRequired !== row.export_review_required) {
          await trx(TABLE).where({ id: requestId, shop_id: shopId })
            .update({ export_sha256: null, export_review_required: null, review_downloaded_at: null });
          return [409, { error: 'EXPORT_CHANGED' }];
        }
      }
      const result = await trx.raw('SELECT public.confirm_shopify_privacy_export(?, ?::uuid, ?, ?) AS outcome',
        [shopId, requestId, userId, exportSha256]);
      return [200, { status: result.rows[0].outcome }];
    });
    return res.status(status).json(body);
  } catch (error) {
    const known = Object.entries(CONFIRMATION_ERRORS).find(([code]) => String((error as Error)?.message).includes(code));
    if (known) return res.status(known[1][0]).json({ error: known[1][1] });
    console.error('[SHOPIFY_PRIVACY_CONFIRMATION_FAILED]', { requestId });
    return res.status(503).json({ error: 'CONFIRMATION_FAILED' });
  }
}
