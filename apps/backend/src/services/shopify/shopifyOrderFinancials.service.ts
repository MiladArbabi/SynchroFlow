/**
 * AMD-2 (GH-1388) — the one writer of Shopify's present financial figures for an order.
 *
 * Shopify states them; nothing here is calculated. They live beside the creation totals and the operational
 * payment_state, which this never touches. It writes no line, stock, batch, fulfilment or amendment state.
 *
 * Fence: a figure older than the stored one is ignored. At the same time, a webhook payload (which carries no
 * collected or refunded money) never replaces an Admin API snapshot.
 */
import type { Knex } from 'knex';

const STATUSES = new Set([
  'authorized', 'expired', 'paid', 'partially_paid', 'partially_refunded', 'pending', 'refunded', 'voided',
]);
/** No payment is held in these states: an authorization is not a payment until it is captured. */
const NOTHING_HELD = new Set(['authorized', 'expired', 'voided']);

type Value = { total: string; subtotal: string; tax: string };
type Payments = { received: string; refunded: string; outstanding: string };

type OrderFinancials = {
  status: string;
  currency: string | null;
  /** Null when the source does not state it. */
  value: Value | null;
  payments: Payments | null;
};

export type FinancialsOutcome = 'recorded' | 'unchanged' | 'stale' | 'refused' | 'skipped';

class InconsistentFinancials extends Error {}
const refuse = (reason: string): never => { throw new InconsistentFinancials(reason); };

function amount(raw: unknown, name: string, signed = false): string {
  const text = String(raw);
  if (!(signed ? /^-?\d+(\.\d+)?$/ : /^\d+(\.\d+)?$/).test(text)) refuse(`${name}_INVALID`);
  return text;
}

/** Exact comparison; provider amounts have at most a few decimals. */
const units = (value: string) => {
  const [whole, fraction = ''] = value.replace('-', '').split('.');
  const n = BigInt(whole + fraction.slice(0, 6).padEnd(6, '0'));
  return value.startsWith('-') ? -n : n;
};

/** Admin API order (single snapshot or synced order). Null when it states no financial status. */
function fromAdminApi(node: any): OrderFinancials | null {
  if (!node?.displayFinancialStatus) return null;
  const currency: string | null = node.currencyCode ?? null;
  const read = (field: string, name: string, signed = false) => {
    const money = node[field]?.shopMoney;
    if (money?.amount == null) refuse(`${name}_MISSING`);
    if (money.currencyCode !== currency) refuse(`${name}_CURRENCY`);
    return amount(money.amount, name, signed);
  };

  const value = node.currentTotalPriceSet == null ? null : {
    total: read('currentTotalPriceSet', 'TOTAL'),
    subtotal: read('currentSubtotalPriceSet', 'SUBTOTAL'),
    tax: read('currentTotalTaxSet', 'TAX'),
  };
  const payments = node.totalReceivedSet == null ? null : {
    received: read('totalReceivedSet', 'RECEIVED'),
    refunded: read('totalRefundedSet', 'REFUNDED'),
    outstanding: read('totalOutstandingSet', 'OUTSTANDING', true),
  };
  const status = String(node.displayFinancialStatus).toLowerCase();

  if (payments) {
    const net = units(payments.received) - units(payments.refunded);
    if (net < 0n) refuse('REFUNDED_EXCEEDS_RECEIVED');
    if (units(read('netPaymentSet', 'NET_PAYMENT', true)) !== net) refuse('NET_PAYMENT_MISMATCH');
    if (NOTHING_HELD.has(status) && net !== 0n) refuse('UNCAPTURED_REPORTED_AS_RECEIVED');
  }
  return { status, currency, value, payments };
}

/** orders/create and orders/paid payload. It states no collected or refunded money. */
function fromWebhook(payload: any): OrderFinancials | null {
  if (!payload?.financial_status) return null;
  const shop = (field: string) => payload[`${field}_set`]?.shop_money?.amount ?? payload[field];
  const [total, subtotal, tax] = ['current_total_price', 'current_subtotal_price', 'current_total_tax'].map(shop);
  return {
    status: String(payload.financial_status).toLowerCase(),
    currency: payload.currency ?? null,
    value: total == null || subtotal == null || tax == null ? null
      : { total: amount(total, 'TOTAL'), subtotal: amount(subtotal, 'SUBTOTAL'), tax: amount(tax, 'TAX') },
    payments: null,
  };
}

const COLUMNS = ['shopify_financial_status', 'current_total_price', 'current_subtotal_price', 'current_total_tax',
  'total_received', 'total_refunded', 'total_outstanding'] as const;
export const FINANCIAL_COLUMNS = ['currency', ...COLUMNS, 'financials_source_at'] as const;

type Comparison =
  | { outcome: 'skipped' | 'stale' }
  | { outcome: 'refused'; reason: string }
  | { outcome: 'recorded' | 'unchanged'; at: Date; next: Record<string, string | null>; refunded: string | null };

/** What `source` would change on a stored order. Writes nothing; recovery uses it for its dry run. */
export function compareOrderFinancials(order: Record<string, any>, source: any, sourceUpdatedAt: unknown): Comparison {
  try {
    const figures = source?.displayFinancialStatus ? fromAdminApi(source) : fromWebhook(source);
    if (!figures) return { outcome: 'skipped' };
    if (!STATUSES.has(figures.status)) refuse('STATUS_UNKNOWN');
    const at = new Date(sourceUpdatedAt as string);
    if (!sourceUpdatedAt || !Number.isFinite(at.getTime())) refuse('SOURCE_TIME_INVALID');
    if (figures.currency && figures.currency !== order.currency) refuse('CURRENCY_MISMATCH');

    // Shopify states whole seconds or milliseconds, so this comparison is exact.
    const stored = order.financials_source_at ? new Date(order.financials_source_at).getTime() : null;
    if (stored !== null && (at.getTime() < stored
      || (at.getTime() === stored && !figures.payments && order.total_received != null))) return { outcome: 'stale' };

    // A newer source that states no collected money leaves it unknown rather than out of step with the status.
    const next: Record<string, string | null> = {
      shopify_financial_status: figures.status,
      ...(figures.value ? {
        current_total_price: figures.value.total,
        current_subtotal_price: figures.value.subtotal,
        current_total_tax: figures.value.tax,
      } : {}),
      total_received: figures.payments?.received ?? null,
      total_refunded: figures.payments?.refunded ?? null,
      total_outstanding: figures.payments?.outstanding ?? null,
    };
    const same = Object.entries(next).every(([column, value]) => {
      const before = order[column] ?? null;
      return before === null || value === null || column === 'shopify_financial_status'
        ? before === value : Number(before) === Number(Number(value).toFixed(2));
    });
    return { outcome: same ? 'unchanged' : 'recorded', at, next, refunded: figures.payments?.refunded ?? null };
  } catch (cause) {
    if (cause instanceof InconsistentFinancials) return { outcome: 'refused', reason: cause.message };
    throw cause;
  }
}

export async function recordOrderFinancials(
  trx: Knex.Transaction,
  { shopId, orderId, source, sourceUpdatedAt }: {
    shopId: number; orderId: string;
    /** The Admin API order or the webhook payload, as Shopify sent it. */
    source: any;
    sourceUpdatedAt: unknown;
  }
): Promise<FinancialsOutcome> {
  const order = await trx('orders').where({ shop_id: shopId, lasyncro_order_id: orderId }).forUpdate()
    .first(...FINANCIAL_COLUMNS);
  if (!order) return 'skipped';

  const result = compareOrderFinancials(order, source, sourceUpdatedAt);
  if (result.outcome === 'refused') {
    // Identifiers and the reason only: no customer data and no amounts.
    console.warn('[SHOPIFY_ORDER_FINANCIALS_REFUSED]', { shopId, orderId, reason: result.reason });
  }
  if (!('next' in result)) return result.outcome;

  await trx('orders').where({ shop_id: shopId, lasyncro_order_id: orderId })
    .update({ ...result.next, financials_source_at: result.at });
  if (result.refunded !== null) await settlePendingRefunds(trx, orderId, result.refunded);
  return result.outcome;
}

/**
 * Shopify sends nothing more for a refund whose transaction succeeds later. Its order total then includes it, so
 * the pending refunds are confirmed once everything recorded adds up to exactly what Shopify says was refunded.
 */
export async function settlePendingRefunds(trx: Knex.Transaction, orderId: string, refunded: string): Promise<void> {
  const sum = await trx('refund_executions').where({ lasyncro_order_id: orderId, platform: 'shopify' })
    .first(
      trx.raw('COALESCE(SUM(pending_amount), 0) AS pending'),
      trx.raw('COALESCE(SUM(pending_amount), 0) + COALESCE(SUM(total_refund_amount), 0) = ?::numeric AS settles', [refunded]),
    ) as any;
  if (!(Number(sum?.pending) > 0) || !sum.settles) return;

  await trx('refund_executions').where({ lasyncro_order_id: orderId, platform: 'shopify' }).where('pending_amount', '>', 0)
    .update({
      returned_amount: trx.raw('COALESCE(returned_amount, 0) + pending_amount'),
      total_refund_amount: trx.raw('COALESCE(returned_amount, 0) + pending_amount'),
      pending_amount: 0,
    });
}

/** Orders shown to a merchant: Shopify's present figures, or the creation values until they are known. */
export const presentTotal = (o = 'o') => `COALESCE(${o}.current_total_price, ${o}.total_price)`;
export const presentPaymentStatus = (o = 'o') => `COALESCE(${o}.shopify_financial_status, ${o}.payment_state)`;

/**
 * Whether an order's net merchandise revenue counts as paid revenue, from its payment status alone. Collected money
 * is a separate figure and neither decides nor limits that revenue. A partly paid order counts if it was once paid.
 */
export const hasPaidRevenue = (o = 'o') => `(CASE
  WHEN ${o}.shopify_financial_status IN ('paid', 'partially_refunded') THEN true
  WHEN ${o}.shopify_financial_status IS NULL OR ${o}.shopify_financial_status = 'partially_paid'
    THEN ${o}.payment_state = 'paid'
  ELSE false END)`;

/** What the customer still owes. Nothing is owed on a voided, refunded or cancelled order. */
export const outstandingPayment = (o = 'o') => `(CASE
  WHEN ${presentPaymentStatus(o)} IN ('paid', 'refunded', 'voided') THEN 0
  WHEN ${o}.total_outstanding IS NOT NULL THEN GREATEST(${o}.total_outstanding, 0)
  WHEN ${presentPaymentStatus(o)} = 'partially_refunded' THEN 0
  ELSE ${presentTotal(o)} END)`;
