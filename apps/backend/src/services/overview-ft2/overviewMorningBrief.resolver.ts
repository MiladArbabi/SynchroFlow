// apps/backend/src/services/overview-ft2/overviewMorningBrief.resolver.ts
//
// Morning Brief Resolver (OVR-01)
// --------------------------------
// Computes a ranked signal list for the owner/admin morning brief.
// Reads from the `alerts` table — the canonical signal surface.
//
// Signal ranking:
//   P1 — critical severity, highest revenue impact
//   P2 — critical severity, lower revenue impact
//   P3 — warning severity, highest revenue impact
//   P4 — warning severity, lower revenue impact
//   P5 — info severity
//
// Max 5 signals. Min 0 (quiet day).
//
// Trust gated — returns null if trust not eligible.
// Called by:
//   - GET /api/v1/modules/overview/morning-brief (on-demand, cache-first)
//   - Nightly brief job at 5am per shop timezone (OVR-02)
//   - Push notification dispatcher (OVR-03)
//
// CHANGE POLICY:
//   Signal sources are the alerts aggregator (AL-01).
//   Never query raw tables here — always read from `alerts`.
//   Deep links must stay in sync with frontend routes.

import { lowStockAlertAction } from '../alerts/lowStockAlertAction.js';
import db from '@lasyncro/backend-core/db.js';
import { getTrustFt2Snapshot } from '../trust-ft2/trustFt2.resolver.js';
import { resolveTierForShop } from '@lasyncro/backend-core/services/shop-resolution.service.js';
import { isValidTier, standardContextForTier, type Tier } from '@lasyncro/commercial-policy';
import { resolveCommercialActionContext } from '../alerts/resolveCommercialActionContext.js';
import {
  getActionableStockProtectionTreatments,
  resolveAlertAction,
} from '../alerts/alertActionResolver.js';

/**
 * Computes a personalized greeting based on shop timezone and owner's first name.
 * Falls back gracefully if timezone or name is missing.
 */
function computeGreeting(firstName: string | null, timezone: string): string {
  let hour = new Date().getHours(); // fallback: server local time
  try {
    const localTime = new Intl.DateTimeFormat('en-US', {
      hour: 'numeric',
      hour12: false,
      timeZone: timezone,
    }).format(new Date());
    hour = parseInt(localTime, 10);
  } catch {
    // Invalid timezone — use server time
  }

  const timeOfDay = hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening';
  const name = firstName?.trim();
  return name
    ? `Good ${timeOfDay}, ${name}`
    : `Good ${timeOfDay}`;
}

/**
 * Computes a one-sentence business context summary for the brief header.
 */
function computeSummaryLine(
  signalCount: number,
  hasUrgentIssues: boolean
): string {
  if (signalCount === 0) return 'All clear — operations are on track today.';
  if (hasUrgentIssues) {
    return `${signalCount} issue${signalCount > 1 ? 's' : ''} need${signalCount === 1 ? 's' : ''} your attention today.`;
  }
  return `${signalCount} item${signalCount > 1 ? 's' : ''} to review when you have a moment.`;
}

// --- Types ---

export interface MorningBriefSignal {
  /** Deterministic signal ID — matches alert_key */
  id: string;
  /** Original alert_type — used by mobile for tab routing */
  alertType: string;
  /** 1 = most urgent, 5 = least urgent */
  priority: 1 | 2 | 3 | 4 | 5;
  /** Short operator-vocabulary title */
  title: string;
  /** One-sentence explanation */
  detail: string;
  /** Module the operator should navigate to */
  module: string;
  /** Frontend route — deep link with pre-applied filters */
  deepLink: string;
  /** Revenue impact in dollars, null if not applicable */
  revenueImpact: number | null;
}

export interface MorningBriefSnapshot {
  signals: MorningBriefSignal[];
  hasUrgentIssues: boolean;
  /** ISO timestamp of when this brief was computed */
  generatedAt: string;
  /** True if trust state degraded after brief was cached */
  trustWarning: boolean;
  /** Personalized greeting — "Good morning, Milad" */
  greeting: string;
  /** One-sentence business context — "3 issues need your attention" */
  summaryLine: string;
}

// Action label map — communicates the job-to-be-done, not just the destination.
// Keyed by alert_type. Omit an entry to fall back to the frontend module default.
const ACTION_LABEL_MAP: Record<string, string> = {
  sla_breach:            'Fulfil orders',
  revenue_at_risk:       'Unblock orders',
  inventory:             'Review stock',
  customer:              'Fix addresses',
  operational:           'Inspect orders',
  stockout_risk:         'Reorder now',
  low_stock_reorder:     'See low stock',
  missing_cogs:          'Add costs',
};

// --- Deep link map ---
// Maps alert_type to frontend route with pre-applied filter.
// Must stay in sync with frontend router.
const DEEP_LINK_MAP: Record<string, { module: string; deepLink: string }> = {

// Order signals
  sla_breach:               { module: 'order-nexus',      deepLink: '/orders/flow?urgency=sla_breach' },
  operational:              { module: 'order-nexus',      deepLink: '/orders/flow?constraint=operational' },
  inventory:                { module: 'order-nexus',      deepLink: '/orders/flow?constraint=inventory' },
  // OPS-RESOLVE-01: the address signal now requests the Guided Resolution
  // Session on the Overview surface instead of dropping the merchant into the
  // generic Blocked Orders group. /overview is the canonical Overview route
  // (LifecycleRouteHost.tsx: <Route path="/overview/*" element={<OverviewFT2Page/>} />)
  // and ?resolution=address is the session intent OverviewFT2Page reads.
  //
  // Scoped to this ONE signal on purpose: 'inventory' and every other entry
  // below still deep-link into Order Flow, and no generalised action framework
  // is introduced for this pilot.
  customer:                 { module: 'overview',         deepLink: '/overview?resolution=address' },
  // Financial signals
  // revenue_at_risk: CashFlowModuleFT2 has no constrained-orders list to
  // filter into — the page's own UI already deep-links this exact signal
  // to /orders/flow (see its atRiskRevenue chip). Route there directly.
  // ?context=revenue_blocked triggers the intent banner in OrderFlowPage (ISS-RQ-02).
  revenue_at_risk:          { module: 'order-nexus',      deepLink: '/orders/flow?context=revenue_blocked' },
  // No missing-cost concept exists on ProductsCatalogPage today (confirmed
  // by reading the full file — phantom/zeroStock/noSku only). Matches the
  // existing precedent: FinancesIntelligencePage's own CTA for this same
  // signal already lands here with zero params. Don't invent a filter
  // value the destination has no way to honor.
  missing_cogs:             { module: 'inventory',        deepLink: '/inventory/catalog' },
  // WMS signals
  wms_receive_arrived:      { module: 'wms',              deepLink: '/wms?filter=receive_pending' },
  wms_receive_exception:    { module: 'wms',              deepLink: '/wms?filter=receive_exceptions' },
  wms_stow_pending:         { module: 'wms',              deepLink: '/wms?filter=stow_pending' },
  wms_pick_exception:       { module: 'wms',              deepLink: '/wms?filter=pick_exceptions' },
  wms_pack_exception:       { module: 'wms',              deepLink: '/wms?filter=pack_exceptions' },
  wms_batch_ready_to_pack:  { module: 'wms',              deepLink: '/wms?filter=ready_to_pack' },
  wms_batch_ready_to_ship:  { module: 'wms',              deepLink: '/wms?filter=ready_to_ship' },
  wms_batch_released:       { module: 'wms',              deepLink: '/wms?filter=outbound' },
  wms_stow_exception:       { module: 'wms',              deepLink: '/wms?filter=exceptions' },
  // ── Supplier signals
  wms_supplier_rating:      { module: 'suppliers-portal', deepLink: '/suppliers-portal' },
  // ── Demand signals
  stockout_risk:            { module: 'demand',           deepLink: '/inventory?view=reorder&filter=critical' },
  // FP-OV-10b: shop-level low-stock summary, distinct from stockout_risk
  // (per-variant, order-triggered). INV-03: without a saved destination it opens
  // Stock, which every plan has.
  low_stock_reorder:        { module: 'inventory',        deepLink: '/inventory?view=low' },
};

const SEVERITY_PRIORITY: Record<string, number> = {
  critical: 1,
  warning:  3,
  info:     5,
};

// --- Resolver ---

export async function computeMorningBrief(input: {
  shopId: number;
}): Promise<MorningBriefSnapshot | null> {
  const { shopId } = input;

  // --- Trust gate ---
  // Owner/admin brief requires trusted data.
  // Never surface intelligence signals from stale or partial sync.
  // DEV BYPASS: In development, skip trust gate so the brief renders with seed data.
  // Remove this bypass before deploying to production.
  const isDev = process.env.NODE_ENV === 'development';
  if (!isDev) {
    const trust = await getTrustFt2Snapshot({ shopId });
    if (trust.trustEligible !== true) {
      return null;
    }
  }

  // --- Fetch owner name + shop timezone for greeting ---
  // --- Fetch owner name + shop timezone for greeting ---
  // SRC-07: explicitly scoped, like the alerts read below. These were bare
  // global-db builders, which only worked because an HTTP request had already
  // populated AsyncLocalStorage. The morning-brief worker is started by
  // superviseWorker with no such context, so the tenant guard threw here and
  // the error escaped the cycle entirely — killing the worker rather than
  // failing one shop. No scheduled brief had ever been generated.
  const { timezone, firstName } = await db.transaction(async (trx) => {
    await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

    const shopRow = await trx('shops')
      .where({ id: shopId })
      .select('timezone')
      .first();

    const ownerRow = await trx('users as u')
      .join('shop_memberships as sm', 'sm.user_id', 'u.id')
      .where({ 'sm.shop_id': shopId, 'sm.role': 'owner' })
      .orderBy('sm.created_at', 'asc')
      .select('u.first_name')
      .first();

    return {
      timezone: shopRow?.timezone ?? 'UTC',
      firstName: ownerRow?.first_name ?? null,
    };
  });

  // STOCK-PROTECT-03 Slice 3A: shop's commercial tier, resolved ONCE here
  // (not per alert row) via the canonical resolveTierForShop — the same
  // helper token.service.ts/entitlements.controller.ts already use for
  // non-HTTP-JWT tier resolution. Fail closed: missing/unrecognized tier is
  // treated as 'starter', mirroring resolveTier()'s convention for the HTTP
  // path (require-entitlement.middleware.ts).
  const rawTier = await resolveTierForShop(shopId);
  const effectiveTier: Tier = isValidTier(rawTier) ? rawTier : 'starter';
  const commercialContext = resolveCommercialActionContext(standardContextForTier(effectiveTier));
  const actionableStockProtectionTreatments = getActionableStockProtectionTreatments(commercialContext);

  // --- Read active, non-dismissed alerts ---
  // Ranked by severity (critical first) then revenue impact (highest first).
  // Kept at LIMIT 5 — a Stock Protection row that cannot resolve to a real
  // merchant action (wrong entity identity, ineligible treatment, resolved,
  // or commercially denied) is excluded from the candidate set BEFORE this
  // LIMIT is applied, so it can never starve a valid legacy signal ranked
  // below it. Legacy alert types are entirely unaffected by this predicate.
  const alerts = await db.transaction(async (trx): Promise<any[]> => {
    await trx.raw(`SET LOCAL app.current_tenant = '${shopId}'`);
    const query = trx('alerts')
      .where({ shop_id: shopId, is_active: true })
      .whereNull('dismissed_at');

    if (actionableStockProtectionTreatments.length === 0) {
      // Explicit branch — never rely on whereIn([]) semantics either way.
      query.andWhere('alert_type', '<>', 'stock_protection');
    } else {
      query.andWhere((qb) => {
        qb.where('alert_type', '<>', 'stock_protection').orWhere((qb2) => {
          qb2
            .where('alert_type', 'stock_protection')
            .whereNull('resolved_at')
            .andWhere('entity_type', 'variant')
            .whereNotNull('entity_id')
            .whereIn('treatment', [...actionableStockProtectionTreatments]);
        });
      });
    }

    return query
      .orderByRaw(`
        CASE severity
          WHEN 'critical' THEN 1
          WHEN 'warning'  THEN 2
          WHEN 'info'     THEN 3
          ELSE 4
        END ASC,
        revenue_impact DESC NULLS LAST
      `)
      .limit(5)
      .select(
        'alert_key', 'alert_type', 'severity', 'title', 'message', 'revenue_impact',
        'treatment', 'entity_type', 'entity_id', 'is_active', 'resolved_at',
      );
  });

  // --- Map to signals ---
  // Defence in depth: every stock_protection row admitted by the SQL
  // prefilter above still passes through resolveAlertAction — the SAME
  // shared resolver GET /api/v1/alerts uses. If it unexpectedly returns
  // null, the row is omitted entirely — NEVER defaulted to the generic
  // /overview destination. Legacy alert types are unaffected: they keep
  // resolving through DEEP_LINK_MAP/ACTION_LABEL_MAP exactly as today.
  const signals: MorningBriefSignal[] = alerts
    .map((alert: any, index: number) => {
      let destination: { module: string; deepLink: string };
      let actionLabel: string | undefined;

      if (alert.alert_type === 'stock_protection') {
        const action = resolveAlertAction(alert, commercialContext);
        if (action === null) return null;
        destination = { module: action.module, deepLink: action.route };
        actionLabel = action.label;
      } else {
        destination = DEEP_LINK_MAP[alert.alert_type] ?? {
          module: 'overview',
          deepLink: '/overview',
        };
        actionLabel = ACTION_LABEL_MAP[alert.alert_type] ?? undefined;
        // INV-01: same plan-safe destination as the alert list.
        const lowStock = lowStockAlertAction(alert, commercialContext);
        if (lowStock) {
          destination = { module: 'inventory', deepLink: lowStock.route };
          actionLabel = lowStock.label;
        }
      }

      // Assign priority: first two criticals = P1/P2, first two warnings = P3/P4, rest = P5
      const basePriority = SEVERITY_PRIORITY[alert.severity] ?? 5;
      const priority = Math.min(5, basePriority + (index > 0 ? 1 : 0)) as 1 | 2 | 3 | 4 | 5;

      return {
        id: alert.alert_key,
        alertType: alert.alert_type,
        priority,
        title: alert.title,
        // Strip trailing revenue suffix injected by alerts aggregator (e.g. ".$42,952 at risk")
        // Revenue impact is surfaced separately via revenueImpact field — not in detail text.
        detail: alert.message.replace(/\.\$[\d,]+ at risk$/, '').trim(),
        module: destination.module,
        deepLink: destination.deepLink,
        revenueImpact: alert.revenue_impact != null ? Number(alert.revenue_impact) : null,
        // Differentiated CTA per alert type — consumed by OverviewModuleFT2 TriageRow.
        // Falls back to DEFAULT_ACTIONS[module] in the frontend when undefined.
        actionLabel,
      };
    })
    .filter((signal): signal is NonNullable<typeof signal> => signal !== null);

  const hasUrgentIssues = signals.some(s => s.priority <= 2);

  return {
    signals,
    hasUrgentIssues,
    generatedAt: new Date().toISOString(),
    trustWarning: false,
    greeting: computeGreeting(firstName, timezone),
    summaryLine: computeSummaryLine(signals.length, hasUrgentIssues),
  };
}

/**
 * Writes a computed brief to morning_brief_snapshots.
 * Upserts on shop_id — one active brief per shop.
 * Called by nightly job and on-demand refresh.
 */
export async function persistMorningBrief(
  shopId: number,
  brief: MorningBriefSnapshot | null,
  trx: typeof db
): Promise<void> {
  const now = new Date();
  // On-demand refresh cooldown: 15 minutes
  const nextRefresh = new Date(now.getTime() + 15 * 60 * 1000);

  await trx('morning_brief_snapshots')
    .insert({
      shop_id: shopId,
      signals: JSON.stringify(brief?.signals ?? []),
      has_urgent_issues: brief?.hasUrgentIssues ?? false,
      trust_eligible: brief !== null,
      trust_warning: brief?.trustWarning ?? false,
      greeting: brief?.greeting ?? null,
      summary_line: brief?.summaryLine ?? null,
      generated_at: now,
      next_refresh_at: nextRefresh,
      created_at: now,
      updated_at: now,
    })
    .onConflict('shop_id')
    .merge({
      signals: JSON.stringify(brief?.signals ?? []),
      has_urgent_issues: brief?.hasUrgentIssues ?? false,
      trust_eligible: brief !== null,
      trust_warning: brief?.trustWarning ?? false,
      greeting: brief?.greeting ?? null,
      summary_line: brief?.summaryLine ?? null,
      generated_at: now,
      next_refresh_at: nextRefresh,
      updated_at: now,
    });
}