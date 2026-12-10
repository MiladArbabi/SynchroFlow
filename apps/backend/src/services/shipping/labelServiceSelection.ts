/**
 * SF-SHIP-S3-LABEL-INTELLIGENCE-001 (S3-2 / S3-4) — merchant label rules and service selection.
 * ------------------------------------------------------------------------------------------
 * Pure decision, no I/O. Precedence (ship_operations_decision_contract.md D03B, owner ruling D2):
 *   customer-selected delivery commitment → merchant-authorized mapping / provider-side rules → provider
 *   eligibility. Cost or delivery-time optimization is applied by the provider adapter ONLY among rates of the
 *   selected service. An unknown, ambiguous or unmappable commitment is refused, never guessed; the operator is
 *   never asked to pick a service.
 */

import { PROVIDER_PREFERENCES } from './providerAuthority.js';

export type RuleAction = 'service' | 'provider_rules' | 'no_label';
export interface ShippingRuleMapping {
  match: { code?: string | null; title?: string | null; source?: string | null };
  action: RuleAction;
  /** Required for action 'service': the carrier the service code belongs to. */
  carrier_code?: string | null;
  /** Required for action 'service': the provider's service identifier (Shippo servicelevel token, Sendcloud shipping option code). */
  service_code?: string | null;
}
export interface ShippingRules {
  allow_provider_rules: boolean;
  unmapped_action: 'refuse' | 'provider_rules';
  optimize: 'cheapest' | 'fastest';
  mappings: ShippingRuleMapping[];
  /** S4: explicit merchant label provider; null = none (eligible Shopify Shipping, else the single configured carrier). */
  preferred_provider?: string | null;
  /** S4/5: an owner/admin confirmed Shopify Shipping is set up for the store (terms accepted). */
  shopify_shipping_confirmed?: boolean;
}
export interface ProviderCapabilities {
  carrierCode: string;
  /** The provider applies the merchant's own provider-side shipping rules (Sendcloud). */
  providerRules: boolean;
  /** The provider accepts an explicit service. */
  serviceSelection: boolean;
}
export interface CommitmentInput {
  commitment_kind: 'shipping' | 'non_shipping' | 'absent';
  method_type: string | null;
  service_code: string | null;
  service_title: string | null;
  service_source: string | null;
}

export type LabelServiceSelection =
  | { decision: 'purchase'; service: { kind: 'service'; code: string } | { kind: 'provider_rules' };
      optimize: 'cheapest' | 'fastest'; basis: 'mapping' | 'unmapped_provider_rules'; mapping_index: number | null }
  | { decision: 'no_label'; basis: 'delivery_method' | 'mapping'; mapping_index: number | null }
  | { decision: 'refuse'; code: SelectionRefusalCode; message: string };

export type SelectionRefusalCode =
  | 'DELIVERY_COMMITMENT_UNKNOWN' | 'DELIVERY_COMMITMENT_ABSENT' | 'DELIVERY_COMMITMENT_AMBIGUOUS'
  | 'SHIPPING_RULES_NOT_CONFIGURED' | 'DELIVERY_SERVICE_UNMAPPED' | 'SHIPPING_RULE_AMBIGUOUS'
  | 'SHIPPING_RULE_CARRIER_MISMATCH' | 'PROVIDER_RULES_NOT_AUTHORIZED' | 'PROVIDER_RULES_UNSUPPORTED'
  | 'SERVICE_SELECTION_UNSUPPORTED' | 'DELIVERY_PICKUP_POINT_UNSUPPORTED';

export const SELECTION_REFUSAL_CODES: readonly SelectionRefusalCode[] = [
  'DELIVERY_COMMITMENT_UNKNOWN', 'DELIVERY_COMMITMENT_ABSENT', 'DELIVERY_COMMITMENT_AMBIGUOUS',
  'SHIPPING_RULES_NOT_CONFIGURED', 'DELIVERY_SERVICE_UNMAPPED', 'SHIPPING_RULE_AMBIGUOUS',
  'SHIPPING_RULE_CARRIER_MISMATCH', 'PROVIDER_RULES_NOT_AUTHORIZED', 'PROVIDER_RULES_UNSUPPORTED',
  'SERVICE_SELECTION_UNSUPPORTED', 'DELIVERY_PICKUP_POINT_UNSUPPORTED',
];

const norm = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v.trim().toLowerCase() : null);

function matches(m: ShippingRuleMapping, c: CommitmentInput): boolean {
  const pairs: Array<[unknown, string | null]> = [
    [m.match?.code, c.service_code], [m.match?.title, c.service_title], [m.match?.source, c.service_source],
  ];
  const specified = pairs.filter(([want]) => norm(want) !== null);
  return specified.length > 0 && specified.every(([want, have]) => norm(want) === norm(have));
}

const describe = (c: CommitmentInput) =>
  [c.service_title, c.service_code && `code ${c.service_code}`].filter(Boolean).join(', ') || 'unnamed service';

export function selectLabelService(p: {
  commitment: CommitmentInput | null; rules: ShippingRules | null; provider: ProviderCapabilities;
}): LabelServiceSelection {
  const { commitment: c, rules, provider } = p;
  const refuse = (code: SelectionRefusalCode, message: string): LabelServiceSelection => ({ decision: 'refuse', code, message });
  if (!c) {
    return refuse('DELIVERY_COMMITMENT_UNKNOWN',
      'The customer’s chosen delivery method for this order is not known yet, so no label is bought. Buy it in the carrier’s own tool or try again after the order syncs from Shopify.');
  }
  if (c.method_type === 'MIXED') {
    return refuse('DELIVERY_COMMITMENT_AMBIGUOUS', 'This order has conflicting delivery methods in Shopify. No label is bought automatically.');
  }
  if (c.commitment_kind === 'non_shipping') return { decision: 'no_label', basis: 'delivery_method', mapping_index: null };
  // C01: a pickup-point delivery needs the chosen point passed to the carrier. No current adapter can carry it, so
  // the order is never bought as home delivery (no silent substitution).
  if (c.method_type === 'PICKUP_POINT') {
    return refuse('DELIVERY_PICKUP_POINT_UNSUPPORTED',
      'The customer chose a pickup point. Labels for pickup points are not bought automatically yet, so no label is bought. Create it in the carrier’s own tool.');
  }
  if (c.commitment_kind === 'absent') {
    return refuse('DELIVERY_COMMITMENT_ABSENT', 'Shopify has no shipping method on this order, so no label is bought automatically.');
  }
  if (!rules) {
    return refuse('SHIPPING_RULES_NOT_CONFIGURED', 'Shipping-label rules are not set up. An owner or admin sets them once in Settings → Carriers.');
  }

  const matched = rules.mappings.map((m, i) => ({ m, i })).filter(({ m }) => matches(m, c));
  // S4/5: one delivery option may carry a service mapping per provider (e.g. Shopify Shipping AND the fallback
  // carrier). When the active provider has its own service mapping, other providers' service mappings are ignored.
  const own = matched.some(({ m }) => m.action === 'service' && norm(m.carrier_code) === norm(provider.carrierCode));
  const hits = own ? matched.filter(({ m }) => m.action !== 'service' || norm(m.carrier_code) === norm(provider.carrierCode)) : matched;
  const outcomes = new Set(hits.map(({ m }) => `${m.action}|${norm(m.carrier_code) ?? ''}|${norm(m.service_code) ?? ''}`));
  if (outcomes.size > 1) {
    return refuse('SHIPPING_RULE_AMBIGUOUS', `More than one shipping rule matches “${describe(c)}” with different results. Fix the rules in Settings → Carriers.`);
  }
  const hit = hits[0] ?? null;
  if (hit) {
    const { m, i } = hit;
    if (m.action === 'no_label') return { decision: 'no_label', basis: 'mapping', mapping_index: i };
    if (m.action === 'service') {
      const code = typeof m.service_code === 'string' ? m.service_code.trim() : '';
      if (!code || norm(m.carrier_code) !== norm(provider.carrierCode)) {
        return refuse('SHIPPING_RULE_CARRIER_MISMATCH',
          `The rule for “${describe(c)}” names a service of another carrier than the active one (${provider.carrierCode}). Fix it in Settings → Carriers.`);
      }
      if (!provider.serviceSelection) {
        return refuse('SERVICE_SELECTION_UNSUPPORTED', `${provider.carrierCode} labels cannot be bought for a named service here.`);
      }
      return { decision: 'purchase', service: { kind: 'service', code }, optimize: rules.optimize, basis: 'mapping', mapping_index: i };
    }
    // provider_rules
    if (!rules.allow_provider_rules) {
      return refuse('PROVIDER_RULES_NOT_AUTHORIZED', `The rule for “${describe(c)}” uses the carrier’s own shipping rules, which are not authorized in Settings → Carriers.`);
    }
    if (!provider.providerRules) {
      return refuse('PROVIDER_RULES_UNSUPPORTED', `${provider.carrierCode} has no shipping rules of its own; map “${describe(c)}” to a service instead.`);
    }
    return { decision: 'purchase', service: { kind: 'provider_rules' }, optimize: rules.optimize, basis: 'mapping', mapping_index: i };
  }
  if (rules.unmapped_action === 'provider_rules' && rules.allow_provider_rules) {
    if (!provider.providerRules) {
      return refuse('PROVIDER_RULES_UNSUPPORTED', `${provider.carrierCode} has no shipping rules of its own; map “${describe(c)}” to a service in Settings → Carriers.`);
    }
    return { decision: 'purchase', service: { kind: 'provider_rules' }, optimize: rules.optimize, basis: 'unmapped_provider_rules', mapping_index: null };
  }
  return refuse('DELIVERY_SERVICE_UNMAPPED',
    `The customer chose “${describe(c)}”, which has no shipping rule yet. An owner or admin maps it once in Settings → Carriers; no label is bought until then.`);
}

/** Validate merchant input into ShippingRules. Returns an error message or the normalized rules. */
export function parseShippingRules(input: any): { ok: true; rules: ShippingRules } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'rules must be an object' };
  const allow = input.allow_provider_rules === true;
  const unmapped = input.unmapped_action ?? 'refuse';
  const optimize = input.optimize ?? 'cheapest';
  if (!['refuse', 'provider_rules'].includes(unmapped)) return { ok: false, error: 'unmapped_action must be refuse or provider_rules' };
  if (unmapped === 'provider_rules' && !allow) return { ok: false, error: 'unmapped_action provider_rules requires allow_provider_rules' };
  if (!['cheapest', 'fastest'].includes(optimize)) return { ok: false, error: 'optimize must be cheapest or fastest' };
  const raw = input.mappings ?? [];
  if (!Array.isArray(raw) || raw.length > 200) return { ok: false, error: 'mappings must be an array of at most 200 rules' };
  const mappings: ShippingRuleMapping[] = [];
  for (const [i, m] of raw.entries()) {
    const s = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() !== '' && v.trim().length <= max ? v.trim() : null);
    const match = { code: s(m?.match?.code), title: s(m?.match?.title), source: s(m?.match?.source) };
    if (!match.code && !match.title && !match.source) return { ok: false, error: `rule ${i + 1}: match needs a code, title or source` };
    const action = m?.action;
    if (!['service', 'provider_rules', 'no_label'].includes(action)) return { ok: false, error: `rule ${i + 1}: action must be service, provider_rules or no_label` };
    if (action === 'service' && (!s(m?.carrier_code, 32) || !s(m?.service_code))) {
      return { ok: false, error: `rule ${i + 1}: a service rule needs carrier_code and service_code` };
    }
    if (action === 'provider_rules' && !allow) return { ok: false, error: `rule ${i + 1}: provider_rules requires allow_provider_rules` };
    if (action === 'service' && s(m?.carrier_code, 32) === 'shopify_shipping' && !/^[^:\s]+:\S/.test(s(m?.service_code) ?? '')) {
      return { ok: false, error: `rule ${i + 1}: a Shopify Shipping service is written carrierCode:serviceCode (for example usps:usps_priority)` };
    }
    mappings.push({ match, action, carrier_code: action === 'service' ? s(m.carrier_code, 32) : null, service_code: action === 'service' ? s(m.service_code) : null });
  }
  const pref = input.preferred_provider ?? null;
  if (pref !== null && !(PROVIDER_PREFERENCES as readonly string[]).includes(pref)) {
    return { ok: false, error: `preferred_provider must be one of ${PROVIDER_PREFERENCES.join(', ')} or null` };
  }
  if (input.shopify_shipping_confirmed !== undefined && typeof input.shopify_shipping_confirmed !== 'boolean') {
    return { ok: false, error: 'shopify_shipping_confirmed must be true or false' };
  }
  return { ok: true, rules: { allow_provider_rules: allow, unmapped_action: unmapped, optimize, mappings, preferred_provider: pref,
    ...(input.shopify_shipping_confirmed !== undefined ? { shopify_shipping_confirmed: input.shopify_shipping_confirmed } : {}) } };
}
