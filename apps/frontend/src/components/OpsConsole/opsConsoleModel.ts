// apps/frontend/src/components/OpsConsole/opsConsoleModel.ts
//
// OPS-CONSOLE-01 — pure row model for the Ops Console rail.
//
// GOVERNING INVARIANT
//   A click or a navigation is NEVER evidence of completion.
//
// Every row's status is derived here from a persisted authoritative field and
// nothing else:
//   verified  <- onboarding readiness / activation-event completion, OR
//                OPS-CONSOLE-HISTORY-01: a backend-classified HISTORY V1 item
//                (outcome === 'verified_resolved', canonical
//                order_constraints.resolved_at — see buildHistoryRows)
//   closed    <- neutral non-verified lifecycle status; HISTORY V1 never emits it.
//   waiting   <- a durable intervention/verification record
//   attention <- live alert severity
// There is deliberately no code path from "the merchant opened this route" to
// 'waiting' or 'verified'. The console holds no local completion state, so a
// row cannot be promoted by interacting with it.
//
// Kept free of React and of transport concerns so the rules above are provable
// without rendering or mocking a network.

import type { Alert } from '../../pages/alerts/useAlerts';
import { shippingProblemKind } from '../../pages/alerts/alertDeepLink';
import type { ChecklistItem } from '../../hooks/useActivationChecklist';
import type { WaitingItem } from '../../pages/operations/useWaiting';
import type { HistoryItem } from '../../pages/operations/useHistory';

/** Ratified status semantics — glyph column of the console. */
export type OpsRowStatus =
  | 'available'   // ○ available / setup required
  | 'attention'   // ! attention required
  | 'actionable'  // → actionable navigation
  | 'waiting'     // … intervention recorded / awaiting canonical verification
  | 'verified'    // ✓ canonically verified completion
  | 'failed'      // × failed
  | 'dismissed'   // – dismissed / expired
  | 'closed';     // · alert lifecycle closed — NOT a verified outcome

export const OPS_STATUS_GLYPH: Record<OpsRowStatus, string> = {
  available:  '○',
  attention:  '!',
  actionable: '→',
  waiting:    '…',
  verified:   '✓',
  failed:     '×',
  dismissed:  '–',
  closed:     '·',
};

// OPS-CONSOLE-02: 'RECENT' removed. Closed alerts were rendered in OPEN *and*
// in the HISTORY tab; OPEN is now actionable work only and alert lifecycle
// history lives in exactly one place.
export type OpsSectionKey = 'NOW' | 'WAITING' | 'SETUP' | 'HISTORY';

/**
 * HISTORY-ORDER-ENTITY-01 — a row's CTA is one of two destination kinds.
 * `navigate` is the pre-existing (and only) shape through OPS-CONSOLE-WAITING-01
 * / #1114; `order_entity` is new and, today, produced only by buildHistoryRows.
 */
export type OpsRowAction =
  | { kind: 'navigate'; label: string; route: string }
  | { kind: 'order_entity'; label: string; lasyncroOrderId: string }
  | { kind: 'command'; label: string; command: OpsCommand };

/**
 * GH-1156 — console-owned commands. A row names its command; the console
 * surface alone owns execution (transport, in-flight guard, refresh), so no
 * callback is ever stored on a row. SETUP's Opening Inventory start is the
 * only command.
 */
export type OpsCommand = 'opening_inventory_start';

export interface OpsRow {
  id: string;
  section: OpsSectionKey;
  status: OpsRowStatus;
  label: string;
  /**
   * Secondary context line, rendered under the label when present. Introduced
   * for #1114 canonical Decision Feed rows (backend `presentation.subtitle`)
   * — existing alert/setup/history rows never set this, so their rendering is
   * unchanged.
   */
  subtitle?: string;
  /** Short right-aligned qualifier (age, severity, acknowledgement). */
  meta?: string;
  /**
   * One primary action per row. Discriminated by `kind`:
   *   navigate      <- a route (NOW/WAITING/SETUP/#1114 Decision Feed — the
   *                     existing V1 destination, unchanged)
   *   order_entity  <- HISTORY-ORDER-ENTITY-01: opens the canonical Order
   *                     Entity Modal for `lasyncroOrderId` inside the
   *                     console, never a page navigation. HISTORY is the
   *                     only current producer.
   *   command       <- GH-1156: runs a console-owned OpsCommand in place,
   *                     never a navigation. SETUP Opening Inventory is the
   *                     only producer.
   */
  action?: OpsRowAction;
  /** D4-C — the Problem Center record behind an alert row. */
  problemRef?: string;
  /** D4 — NOW rows sharing a key are equivalent and shown as one group. */
  groupKey?: string;
  /** Severity tone, so 'attention' can pick --critical-ink vs --warning-ink. */
  tone?: 'critical' | 'warning' | 'info';
  /**
   * Severity/context stated for assistive tech only. Severity is deliberately
   * NOT visible text on a NOW row — it consumed width and truncated the
   * subject — but it must stay reachable, so it is rendered into a
   * visually-hidden node. It is NOT put in a `title` attribute: that produced a
   * native tooltip which made "warning severity" visible copy on hover.
   */
  a11yLabel?: string;
}

/** A row is "open attention" only while it is neither completed nor retired. */
export function isOpenRow(row: OpsRow): boolean {
  if (row.section === 'HISTORY') return false;
  return row.status !== 'verified'
    && row.status !== 'dismissed'
    && row.status !== 'closed';
}

/**
 * Badge count — open attention only.
 * Completed setup, resolved outcomes and history are excluded by construction.
 */
export function openAttentionCount(rows: OpsRow[]): number {
  return rows.filter(isOpenRow).length;
}

// ─── CHRONOLOGY ───────────────────────────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
                'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Compact relative age for a history row: 'just now' / '28m' / '2h' / 'Sep 08'.
 *
 * Built from explicit parts rather than toLocaleDateString so the label is
 * deterministic across runtimes. Returns null for a missing/unparseable
 * timestamp so the caller omits the column instead of printing a placeholder.
 */
export function relativeAgeLabel(iso: string | null, now: number = Date.now()): string | null {
  if (!iso) return null;
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return null;

  const mins = Math.floor((now - then) / 60_000);
  if (mins < 0) return 'just now';
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins}m`;

  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;

  const d = new Date(then);
  return `${MONTHS[d.getMonth()]} ${String(d.getDate()).padStart(2, '0')}`;
}

// ─── NOW ──────────────────────────────────────────────────────────────────────

/**
 * NOW is backed by the canonical live alert inbox owned by the topnav. The
 * alerts are already ranked by the backend (severity → revenue); that order is
 * preserved rather than re-sorted here.
 *
 * ACTIONABLE-ONLY (OPS-CONSOLE-02): an alert earns a NOW row only when it is
 * BOTH classified actionable by NOW_ACTIONABLE_ALERT_TYPES and resolvable to a
 * real operational destination by deepLink(). A row the merchant cannot
 * act on is not "work now" — it is noise in a queue that answers "what needs my
 * action now?". Such alerts are NOT lost: they remain authoritative in the
 * alerts subsystem and are managed at /alerts. Deliberately no generic
 * "View" / "Manage alert" fallback CTA is synthesised to keep them in the
 * queue — that would restore the noise while pretending it was actionable.
 *
 * acknowledged_at is explicitly NOT treated as resolution: an acknowledged
 * alert stays an open NOW row and only carries an 'acked' qualifier.
 */
/** D4-C — obligations resolved on the order itself; the console opens that order. */
const ORDER_ALERT_TYPES: ReadonlySet<string> = new Set([
  'shopify_order_change_after_cutoff',
  'shopify_order_update_unresolved',
  'fulfillment_line_unmapped',
  'fulfillment_line_identity_missing',
  'fulfillment_backfill_partial',
  'fulfillment_zero_after_cancellation',
  'fulfillment_status_unsupported',
]);

/** D4-C — retried by the system: something to wait for, not to do. */
const RETRY_ALERT_TYPES: ReadonlySet<string> = new Set(['shopify_commercial_record_pending']);

function orderAction(alert: Alert): OpsRowAction | null {
  return alert.entity_type === 'order' && alert.entity_id
    ? { kind: 'order_entity', label: 'Review order', lasyncroOrderId: alert.entity_id }
    : null;
}

export function buildRetryRows(alerts: Alert[]): OpsRow[] {
  return alerts.flatMap((alert) => {
    if (!RETRY_ALERT_TYPES.has(alert.alert_type)) return [];
    return [{
      id: `waiting:alert:${alert.id}`,
      section: 'WAITING' as const,
      status: 'waiting' as const,
      label: alert.title,
      subtitle: 'Retrying automatically',
      action: orderAction(alert) ?? undefined,
    }];
  });
}

/** D4-C — distinct outstanding Problem Center cases, from its own queue. */
export interface ProblemCases {
  count: number;
  /** A source failed or was truncated: the count is a minimum. */
  incomplete: boolean;
  /** The source records of the outstanding cases (see caseReferences). */
  references: ReadonlySet<string>;
}

/**
 * One notification for Problem Center, at the rank of its first alert. With the
 * cases unknown, or none listed, the alerts stay as they are: nothing is hidden.
 */
export function withProblemCenterSummary(rows: OpsRow[], cases: ProblemCases | null): OpsRow[] {
  if (!cases || cases.count === 0) return rows;
  // Only an alert whose own case is listed is folded; any other stays visible.
  const belongs = (row: OpsRow) => !!row.problemRef && cases.references.has(row.problemRef);
  const covered = rows.filter(belongs);
  // One case behind one alert keeps that alert's selected entry.
  const only = cases.count === 1 && !cases.incomplete && covered.length === 1 ? covered[0].action : undefined;
  const tone = covered.some((row) => row.tone === 'critical') ? 'critical' as const : 'warning' as const;
  const noun = cases.count === 1 ? 'problem' : 'problems';
  const summary: OpsRow = {
    id: 'problem-center',
    section: 'NOW',
    status: 'attention',
    label: `${cases.incomplete ? 'At least ' : ''}${cases.count} ${noun} to resolve`,
    groupKey: 'problem-center',
    tone,
    a11yLabel: `${tone} severity`,
    action: {
      kind: 'navigate',
      label: 'Resolve',
      route: only?.kind === 'navigate' ? only.route : '/warehouse/problem-center',
    },
  };
  const at = rows.findIndex(belongs);
  const rest = rows.filter((row) => !belongs(row));
  rest.splice(at < 0 ? rest.length : at, 0, summary);
  return rest;
}

/**
 * NOW ELIGIBILITY POLICY — NOW V1 ratified allowlist
 * ----------------------
 * An allow-list by alert_type, deliberately NOT "anything with a route".
 *
 * Having a destination proves an alert can be navigated to; it does not prove
 * the merchant has a decision to make. A new alert type must be classified here
 * on purpose before it can consume a NOW slot — the default for anything
 * unrecognised is exclusion, so the queue cannot silently fill with whatever
 * the backend starts emitting next.
 *
 * Severity is NOT the criterion by itself, but it is not sufficient either:
 * the WMS work-queue states (stow_pending, receive_arrived,
 * batch_ready_to_pack, batch_ready_to_ship) are normal workflow progression —
 * the same class of event as wms_batch_released — and are ratified OUT of NOW
 * V1 for that reason, despite each having a perfectly valid route.
 *
 * Excluded types are not lost: they stay authoritative in the alerts subsystem
 * and are managed at /alerts.
 */
export const NOW_ACTIONABLE_ALERT_TYPES: ReadonlySet<string> = new Set([
  // Order signals
  'sla_breach',
  'inventory',
  'customer',
  // Demand signals
  'stockout_risk',
  'low_stock_reorder',
  // STOCK-PROTECT-03 Slice 3B: canonical Stock Protection. Actionability is
  // still gated by deepLink() resolving non-null — a complete_setup row or
  // a commercially-denied/resolved row has action=null (backend-derived,
  // never re-inferred here) and is correctly excluded from NOW by the
  // existing rule below, exactly like any other unresolvable alert.
  'stock_protection',
  // WMS exceptions
  'wms_pick_exception',
  'wms_pack_exception',
  'wms_stow_exception',
  'wms_receive_exception',
  // S8.3: live shipping exceptions require a merchant investigation or a
  // canonical Problem Center decision. Normal shipment progress is excluded.
  'shopify_writeback_uncertain',
  'shopify_writeback_skipped',
  'shopify_writeback_skipped_incomplete',
  'physical_shipment_commercial_mismatch',
  'carrier_handoff_ambiguous',
  'overdue_collection',
  'label_without_movement',
  'delivery_commitment_missed',
  'carrier_stalled',
  'carrier_unknown_status',
  'carrier_return',
  // D6: a counted correction the merchant must compare with Shopify
  'shopify_stock_check',
  // D4-C (B4): order, inventory and authorization obligations
  'inventory_reconciliation_conflict',
  'shopify_writeback_resend_authorization',
  'shopify_order_change_after_cutoff',
  'shopify_order_update_unresolved',
  'fulfillment_line_unmapped',
  'fulfillment_line_identity_missing',
  'fulfillment_zero_after_cancellation',
  'fulfillment_status_unsupported',
  // DELIBERATELY ABSENT (NOW V1): 'operational', 'revenue_at_risk',
  // 'missing_cogs', 'reorder_warning' — duplicate/summary signals, not a new
  // decision. 'wms_stow_pending', 'wms_receive_arrived',
  // 'wms_batch_ready_to_pack', 'wms_batch_ready_to_ship',
  // 'wms_batch_released' — normal workflow progression, not an intervention.
]);

/** True only for an alert_type explicitly classified as operationally actionable. */
export function isNowActionable(alert: Alert): boolean {
  return NOW_ACTIONABLE_ALERT_TYPES.has(alert.alert_type);
}

/** D4 — a destination name is not an action. Presentation only; routes are unchanged. */
const ACTION_VERBS: Record<string, string> = {
  'Problem Center': 'Resolve',
  Warehouse: 'Open task',
  Orders: 'Check orders',
  Overview: 'Review',
};

/** D4 — plural, merchant wording for a group of equivalent rows. */
const GROUP_NOUNS: Record<string, string> = {
  sla_breach: 'late order alerts',
  inventory: 'stockout alerts',
  customer: 'address alerts',
  stockout_risk: 'items at risk of running out',
  low_stock_reorder: 'items low on stock',
  stock_protection: 'items to protect from running out',
  wms_pick_exception: 'picking problems',
  wms_pack_exception: 'packing problems',
  wms_stow_exception: 'stowing problems',
  wms_receive_exception: 'receiving problems',
  shopify_writeback_uncertain: 'Shopify updates to confirm',
  shopify_writeback_skipped: 'orders not updated in Shopify',
  shopify_writeback_skipped_incomplete: 'orders not fully updated in Shopify',
  physical_shipment_commercial_mismatch: 'shipments that differ from the order',
  carrier_handoff_ambiguous: 'carrier handovers to check',
  overdue_collection: 'parcels not collected',
  label_without_movement: 'labelled parcels not moving',
  delivery_commitment_missed: 'late deliveries',
  carrier_stalled: 'stalled parcels',
  carrier_unknown_status: 'parcels with unknown status',
  carrier_return: 'parcels coming back',
  shopify_stock_check: 'Shopify quantities to check',
  'count-review': 'counts to review',
  inventory_reconciliation_conflict: 'stock conflicts to resolve',
  shopify_writeback_resend_authorization: 'Shopify resends to authorize',
  shopify_order_change_after_cutoff: 'orders changed after packing began',
  shopify_order_update_unresolved: 'order changes not yet applied',
  fulfillment_line_unmapped: 'Shopify fulfillment alerts to review',
  fulfillment_line_identity_missing: 'Shopify fulfillment alerts to review',
  fulfillment_backfill_partial: 'Shopify fulfillment alerts to review',
  fulfillment_zero_after_cancellation: 'Shopify fulfillment alerts to review',
  fulfillment_status_unsupported: 'Shopify fulfillment alerts to review',
};

export interface OpsRowGroup {
  key: string;
  /** Set for two or more rows; a single row renders as itself. */
  label: string;
  rows: OpsRow[];
}

/** D4 — groups keep the rank of their first row, so severity order is preserved. */
export function groupNowRows(rows: OpsRow[], capped = false): OpsRowGroup[] {
  const groups = new Map<string, OpsRow[]>();
  for (const row of rows) {
    const key = row.groupKey ?? row.id;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups].map(([key, members]) => {
    // A capped read proves a minimum, never "more than".
    const count = capped ? `At least ${members.length}` : `${members.length}`;
    const noun = GROUP_NOUNS[key.split(':')[0]];
    return {
      key,
      label: members.length === 1 ? members[0].label : noun ? `${count} ${noun}` : `${count} × ${members[0].label}`,
      rows: members,
    };
  });
}

/** The record an alert names, in the same form as a queue case. */
function problemReference(alert: Alert): string | undefined {
  const id = alert.entity_id;
  if (!id) return undefined;
  if (alert.alert_type === 'wms_pick_exception' || alert.alert_type === 'wms_pack_exception') return `batch:${id}`;
  if (alert.alert_type === 'wms_stow_exception' || alert.alert_type === 'inventory_reconciliation_conflict') return `task:${id}`;
  if (alert.alert_type === 'wms_receive_exception') return `receive:${id}:${alert.alert_key.split(':')[4]}`;
  const kind = alert.alert_type === 'shopify_writeback_resend_authorization'
    ? 'writeback_uncertain' : shippingProblemKind(alert.alert_type);
  return kind ? `order:${id}:${kind}` : undefined;
}

/** D4-C — one compact History row, counted from Problem Center's own resolved records. */
export function buildResolvedSummaryRows(count: number): OpsRow[] {
  if (count === 0) return [];
  return [{
    id: 'history:problem-center',
    section: 'HISTORY',
    status: 'verified',
    label: `${count} ${count === 1 ? 'problem' : 'problems'} resolved in the last 7 days`,
    action: { kind: 'navigate', label: 'View', route: '/warehouse/problem-center?status=resolved' },
    a11yLabel: 'resolved in Problem Center',
  }];
}

export function buildNowRows(
  alerts: Alert[],
  deepLink: (alert: Alert) => { route: string; label: string } | null,
): OpsRow[] {
  return alerts.flatMap((alert) => {
    if (!isNowActionable(alert)) return [];
    let action: OpsRowAction;
    if (ORDER_ALERT_TYPES.has(alert.alert_type)) {
      const order = orderAction(alert);
      if (!order) return [];
      action = order;
    } else {
      const link = deepLink(alert);
      if (!link) return [];
      action = { kind: 'navigate', label: ACTION_VERBS[link.label] ?? link.label, route: link.route };
    }
    const acked = alert.acknowledged_at !== null;
    return [{
      id: `alert:${alert.id}`,
      section: 'NOW' as const,
      status: alert.severity === 'info' ? ('actionable' as const) : ('attention' as const),
      label: alert.title,
      // Severity is NOT visible text: it crowded out the subject. It stays in
      // a11yLabel and in the glyph colour, so the semantic is intact.
      meta: acked ? 'Seen' : undefined,
      groupKey: `${alert.alert_type}:${alert.severity}`,
      action,
      problemRef: problemReference(alert),
      tone: alert.severity,
      a11yLabel: acked
        ? `${alert.severity} severity, acknowledged`
        : `${alert.severity} severity`,
    }];
  });
}

/** Default number of NOW rows rendered before the "Show N more" control. */
export const NOW_VISIBLE_LIMIT = 5;

// ─── WAITING ──────────────────────────────────────────────────────────────────

/**
 * OPS-CONSOLE-WAITING-01 — V1 backend-classified WAITING rows.
 *
 * The backend (`GET /api/v1/operations/waiting`) already classifies every
 * item as canonically pending_verification, already supplies
 * presentation/routing, and already scopes to the V1 treatment allowlist.
 * This builder performs ZERO lifecycle inference of its own: no reading of
 * is_active/resolved_at/latency/episode metadata, no local outcome
 * re-derivation, no treatment-keyed copy table. It maps the feed verbatim
 * and preserves backend order, exactly like buildDecisionNowRows does for
 * the canonical Decision Feed.
 *
 * The V1 treatment allowlist filter here is defence in depth only — the
 * backend contract should never emit anything outside it.
 */
const WAITING_V1_TREATMENTS: ReadonlySet<string> = new Set([
  'address_correction',
  'inventory_reorder_intent',
]);

export function buildWaitingRows(items: WaitingItem[]): OpsRow[] {
  return items
    .filter((item) => WAITING_V1_TREATMENTS.has(item.treatment))
    .map((item) => ({
      id: `waiting:${item.interventionId}`,
      section: 'WAITING' as const,
      status: 'waiting' as const,
      label: item.presentation.title,
      subtitle: item.presentation.subtitle,
      action: { kind: 'navigate', label: item.presentation.actionLabel, route: item.routing.route },
    }));
}

// ─── SETUP ────────────────────────────────────────────────────────────────────

/**
 * SETUP reuses the existing onboarding assembler unchanged, so completion stays
 * owned by /api/v1/onboarding/readiness and /api/v1/user-state/activation-events
 * (and, for Opening Inventory, the canonical opening progress view).
 * `complete` is the only input to 'verified'.
 *
 * GH-1156 — an item's explicit `action` (navigate or command) replaces the
 * generic "Open" CTA, and its canonical `lifecycle` (attention / waiting /
 * failed) replaces 'actionable'. Items without them map exactly as before.
 */
export function buildSetupRows(items: ChecklistItem[]): OpsRow[] {
  return items.map((item) => {
    // Satisfied basics never removes the merchant's ability to keep mapping.
    const action: OpsRowAction | undefined = item.complete && item.key !== 'first-entry-map'
      ? undefined
      : item.action
        ?? (item.actionRoute ? { kind: 'navigate', label: 'Open', route: item.actionRoute } : undefined);
    const status: OpsRowStatus = item.complete
      ? 'verified'
      : item.lifecycle
        ?? (action ? 'actionable' : 'available');
    return {
      id: `setup:${item.key}`,
      section: 'SETUP' as const,
      status,
      label: item.label,
      ...(!item.complete && item.subtitle ? { subtitle: item.subtitle } : {}),
      ...(!item.complete && item.meta ? { meta: item.meta } : {}),
      ...(item.lifecycle === 'attention' && !item.complete ? { tone: 'warning' as const } : {}),
      action,
    };
  });
}

// ─── HISTORY V1 — BACKEND-CLASSIFIED VERIFIED-RESOLVED EPISODES ─────────────

/**
 * OPS-CONSOLE-HISTORY-01 — V1 backend-classified HISTORY rows.
 *
 * The backend (`GET /api/v1/operations/history`) already classifies every
 * item as canonically verified_resolved (order_constraints.resolved_at,
 * via interventionOutcome.service.ts — never decisions.status, never
 * execution success, never a resolved alert), already collapses repeated
 * interventions against one resolved episode to its single winner, already
 * supplies presentation/routing, and already scopes to the V1
 * treatment/constraint pairing allowlist with 30-day retention and
 * newest-resolvedAt-first ordering. This builder performs ZERO lifecycle
 * inference of its own — no reading of is_active/resolved_at/latency/episode
 * metadata, no local outcome re-derivation, no treatment-keyed copy table.
 * It maps the feed verbatim and preserves backend order, exactly like
 * buildWaitingRows does for the WAITING feed.
 *
 * Replaces the retired resolved-alert HISTORY source. Resolved alerts remain
 * owned by Alerts and are not evidence of a canonically verified operational
 * outcome.
 *
 * Status is 'verified' (not 'closed'): unlike an alert's own lifecycle
 * closing, a HISTORY V1 row's resolvedAt IS a canonically verified Decision
 * Engine outcome by construction — the backend only ever emits
 * outcome === 'verified_resolved'.
 *
 * The V1 treatment allowlist filter here is defence in depth only — the
 * backend contract should never emit anything outside it.
 *
 * HISTORY-ORDER-ENTITY-01 — the row's action is `kind: 'order_entity'`,
 * mapping backend `routing.lasyncroOrderId` verbatim. HISTORY's episode
 * already resolved, so its CTA opens the canonical Order Entity Modal
 * (OrderDetailModalBody) inside the console rather than navigating anywhere
 * — the same "no local derivation" rule applies to the DESTINATION KIND,
 * not just the copy: this builder never invents a route for HISTORY.
 */
export function buildHistoryRows(items: HistoryItem[]): OpsRow[] {
  return items
    .filter((item) => WAITING_V1_TREATMENTS.has(item.treatment))
    .map((item) => ({
      id: `history:${item.interventionId}`,
      section: 'HISTORY' as const,
      status: 'verified' as const,
      label: item.presentation.title,
      subtitle: item.presentation.subtitle,
      meta: relativeAgeLabel(item.resolvedAt) ?? undefined,
      action: {
        kind: 'order_entity',
        label: item.presentation.actionLabel,
        lasyncroOrderId: item.routing.lasyncroOrderId,
      },
      a11yLabel: 'canonically verified',
    }));
}
