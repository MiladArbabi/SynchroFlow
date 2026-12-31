// modules/overview/src/ui/pages/OverviewModuleFT2.tsx
//
// OVERVIEW
//
// LAYOUT:
//   HEADER (date · greeting)
//   ────────────────────────────────────────────────────────────
//   BODY  [  Live map / mapContent (~75%)  |  OPERATIONS PULSE (~25%)  ]
//   (no mapContent → Operations Pulse is the primary body surface)
//
// RULES: No alpha(). No useTheme(). No fontFamily overrides. No 0.5px borders.
//        CSS vars for adaptive colors; direct hex only for severity tokens.
//        Severity palette: #E5484D critical · #D9A23B watch · #4CAF7A on-track.

import { type ReactNode } from 'react';
import { Box, Typography } from '@mui/material';
import { formatCurrencyCompact, ModuleErrorBoundary, OperationalContextShell, PulseActionRow, PulseGroup, PulsePanel, PulseRow, type Metric } from '@lasyncro/shared/ui';
import { PAGE_FRAME, PAGE_TITLE } from '@lasyncro/shared/ui/pageFrame';

// ─── TYPES ────────────────────────────────────────────────────

export interface OverviewModuleFT2DataProps {
  trust: {
    dataFreshness: 'fresh' | 'stale' | 'unknown' | null;
    syncCoverage: 'complete' | 'partial' | 'missing' | 'unknown' | null;
    crossSourceConsistency: 'consistent' | 'inconsistent' | 'unknown' | null;
    trustEligible: boolean | null;
  } | null;
  context: {
    ordersObserved: number | null;
    productsObserved: number | null;
    customersObserved: number | null;
  };
  snapshot: {
    orders: { revenueTotal: number | null; currency: string | null } | null;
    products: null;
    customers: null;
  };
  alignment: {
    demandReality?: 'aligned' | 'divergent' | 'unknown';
    operationalEconomic?: 'aligned' | 'divergent' | 'unknown';
    engagementRevenue?: 'aligned' | 'divergent' | 'unknown';
  } | null;
  pulse: {
    /** Today's gross revenue. */
    revenueToday: number | null;
    /** Delta vs yesterday's gross revenue. */
    revenueDeltaVsYesterday: number | null;
    /** Revenue exposed but not yet lost. */
    atRiskRevenue: number | null;
    /** Revenue blocked from shipping. */
    blockedRevenue: number | null;
    /** Dominant block domain: inventory | customer | operational | none. */
    topBlockingType: string | null;
  } | null;
  userName?: string | null;
  currency?: string;
  morningBrief?: {
    signals: {
      id: string;
      priority: 1 | 2 | 3 | 4 | 5;
      title: string;
      detail: string;
      module: string;
      deepLink: string;
      revenueImpact: number | null;
      /** Original alert_type from the alerts aggregator — e.g. "sla_breach", "revenue_at_risk". */
      alertType?: string;
      /** Short age/recency label — e.g. "14d oldest", "6 orders". Server-provided. */
      ageLabel?: string | null;
      /** Specific CTA label — e.g. "Review queue", "Reorder". Falls back to module default. */
      actionLabel?: string | null;
      /** Expandable sub-items (SKUs, orders, etc.) */
      tags?: string[];
    }[];
    hasUrgentIssues: boolean;
    generatedAt: string;
    trustWarning: boolean;
    greeting: string | null;
    summaryLine: string | null;
  } | null;
}

/**
 * What is known about a figure. `restricted`: the plan does not include it and it was not requested. `denied`: the server refused it, and
 * figures from before that stay hidden until it answers again. `stale`: the last
 * refresh failed and the figure is from before it. Only `ready` may show Clear.
 */
export type PulseAvailability = 'ready' | 'stale' | 'loading' | 'unavailable' | 'restricted' | 'denied';

export interface OverviewOperationsPulse {
  /** A source left out is ready. */
  availability?: {
    /** Blocked orders: the latest order snapshot. */
    snapshot?: PulseAvailability;
    /** Orders awaiting inventory, from the same snapshot; left out it follows `snapshot`. */
    inventory?: PulseAvailability;
    sla?: PulseAvailability;
    orderPool?: PulseAvailability;
    /** Batches and what is to pack or to hand over. */
    liveActivity?: PulseAvailability;
    /** Dock and stow, from the same answer; left out it follows `liveActivity`. */
    inbound?: PulseAvailability;
  };
  /** The plan that includes the restricted figures, by name. */
  requiredPlan?: string;
  /** The shop's one daily cutoff in words; left out without an answer. */
  carrierCutoff?: string;
  /** Configuration that is missing. `to` is left out for someone who may not change it. */
  setup?: { state: 'required' | 'optional'; label: string; to?: string }[];
  orders: {
    readyCount: number;
    blockedCount: number;
    blockedRevenue: number;
    pastSlaCount: number;
    pastSlaRevenue: number;
  };
  fulfillment: {
    activeBatchCount: number;
    pickingBatchCount: number;
    packingBatchCount: number;
    unitsToPack?: number;
    ordersAwaitingCarrier?: number;
  };
  inventory: {
    awaitingInventoryCount: number;
    awaitingInventoryRevenue: number;
  };
  inbound: {
    receiveAtDockUnits: number;
    awaitingStowUnits: number;
  };
}

export type OverviewModuleFT2Props = OverviewModuleFT2DataProps & {
  /**
   * Consolidated state for operational warnings rendered outside Morning Brief.
   * `unknown` prevents positive copy while those sources are loading or failed.
   */
  operationalWarningState: 'clear' | 'warning' | 'unknown';
  /**
   * UX-OWNERSHIP-01: Overview is status-only. Global Ops Console is the
   * external action owner, with the top nav as its sole entry point.
   * OVERVIEW-SCREEN-OPT-01: onNavigate is invoked only by Operations Pulse
   * domain groups, as contextual navigation (never remediation). When absent,
   * the pulse renders non-interactively.
   */
  onNavigate?: (deepLink: string) => void;
  onRefreshBrief?: () => void;
  isRefreshingBrief?: boolean;
  onResolveAll?: () => void;
  /**
   * Rendered in the ~75% map slot.
   * When absent, Operations Pulse is the primary body surface.
   * Tier gate and zone guard are resolved by the page layer — module is layout-only.
   */
  mapContent?: ReactNode;
  /**
   * OV-V1: structured Operations Pulse values, composed by the page from
   * canonical sources.
   */
  operationsPulse: OverviewOperationsPulse;
  /**
   * OVERVIEW-SCREEN-OPT-01: when true, Operations Pulse is not rendered at all
   * (the Ops Console is open and owns attention). The map grid keeps its
   * two-column track list; the empty second column is deliberate.
   */
  suppressOperationsPulse?: boolean;
  /** One temporary context, such as a selected location, shown in the place of Operations Pulse (UNIFIED-MAP-01). */
  contextPanel?: ReactNode;
};

// ─── HELPERS ──────────────────────────────────────────────────

function timeOfDay(): string {
  const h = new Date().getHours();
  if (h < 12) return 'morning';
  if (h < 17) return 'afternoon';
  return 'evening';
}

// ─── OV-V1: OPERATIONS PULSE COMPOSITION ──────────────────────
//
// Compact orientation header · map slot · Operations Pulse.
// Whole-operation situational awareness only. Reads ONLY operationsPulse —
// never Morning Brief (no signals, greeting, summary, freshness or refresh),
// never Business Pulse. When onNavigate is supplied, each whole domain group is
// one contextual navigation button (PULSE_CONTEXT_ROUTES) — never remediation,
// never per-metric actions. Without onNavigate the pulse is non-interactive.

// UX-C07: priority order — Needs action, Fulfillment, Inbound, Inventory
// integrity. Same permission-safe routes as before.
const PULSE_CONTEXT_ROUTES = {
  'Needs action': '/orders/flow',
  Fulfillment: '/warehouse/operations',
  Inbound: '/warehouse/operations',
  'Inventory integrity': '/orders/flow?constraint=inventory',
} as const;

type PulseDomain = keyof typeof PULSE_CONTEXT_ROUTES;

/** A group's title opens the work it counts. */
const groupLink = (label: PulseDomain, onNavigate?: (deepLink: string) => void) => onNavigate
  ? { onOpen: () => onNavigate(PULSE_CONTEXT_ROUTES[label]), openLabel: `Open ${label} operational context` }
  : {};

function OperationsPulse({
  pulse,
  currency,
  onNavigate,
}: {
  pulse: OverviewOperationsPulse;
  currency: string;
  onNavigate?: (deepLink: string) => void;
}) {
  const money = (v: number) => formatCurrencyCompact(v, currency);
  const withMoney = (count: number, value: number) => <>{count}{count > 0 && <Box component="span" sx={{ fontSize: 12, fontWeight: 500, color: 'var(--ink-3)' }}>{` · ${money(value)}`}</Box>}</>;
  const { orders, fulfillment, inventory, inbound } = pulse;
  const { snapshot = 'ready', sla = 'ready', orderPool = 'ready', liveActivity = 'ready' } = pulse.availability ?? {};
  const { inventory: inventoryState = snapshot, inbound: inboundState = liveActivity } = pulse.availability ?? {};
  const known = (state: PulseAvailability) => state === 'ready' || state === 'stale';
  /** The row for a group whose sources do not all have a current answer; nothing when they do. */
  const gapRow = (what: string, ...states: PulseAvailability[]): ReactNode[] => {
    const worst = (['restricted', 'denied', 'unavailable', 'loading', 'stale'] as const).find((state) => states.includes(state));
    if (!worst) return [];
    const partial = worst !== 'stale' && states.some(known);
    const text = worst === 'restricted' ? `Included from ${pulse.requiredPlan ?? 'a higher plan'}`
      : worst === 'stale' ? 'Last loaded, may be out of date'
      : worst === 'denied' ? `${partial ? `${what}: ` : ''}You don’t have access`
      : `${partial ? `${what}: ` : ''}${worst === 'loading' ? 'Loading…' : 'Not available'}`;
    return [<PulseRow key="gap" tone="muted" text={text} />];
  };

  // Blocked and past-SLA orders overlap: each is shown on its own row with
  // its own value — never summed into one total.
  // A figure stands only with an answer behind it, a zero included; what has no answer is one line, never a tile with 0.
  const clear = <PulseRow key="clear" tone="clear" text="Clear" />;
  const needsActionMetrics: Metric[] = [
    ...(known(snapshot) ? [{ label: 'Orders blocked', value: withMoney(orders.blockedCount, orders.blockedRevenue) }] : []),
    ...(known(sla) ? [{ label: 'Orders past SLA', value: withMoney(orders.pastSlaCount, orders.pastSlaRevenue) }] : []),
  ];
  const needsActionRows = gapRow(known(snapshot) ? 'Past SLA' : 'Blocked orders', snapshot, sla);
  const needsActionClear = needsActionRows.length === 0 && orders.blockedCount === 0 && orders.pastSlaCount === 0;

  const { unitsToPack, ordersAwaitingCarrier } = fulfillment;
  const fulfillmentMetrics: Metric[] = [
    ...(known(orderPool) ? [{ label: 'Orders ready to release', value: orders.readyCount }] : []),
    ...(known(liveActivity) ? [
      { label: fulfillment.activeBatchCount > 0 ? `Batches · ${fulfillment.pickingBatchCount} picking, ${fulfillment.packingBatchCount} packing` : 'Active batches', value: fulfillment.activeBatchCount },
      ...(unitsToPack != null ? [{ label: 'Units to pack', value: unitsToPack }] : []),
      ...(ordersAwaitingCarrier != null ? [{ label: 'Orders awaiting carrier', value: ordersAwaitingCarrier }] : []),
    ] : []),
  ];
  const fulfillmentRows = [...gapRow(known(orderPool) ? 'Batches' : 'Orders to release', orderPool, liveActivity),
    // An answer without these two figures: they are missing, whatever else it says.
    ...(known(liveActivity) && (unitsToPack == null || ordersAwaitingCarrier == null) ? [<PulseRow key="missing" tone="muted" text="Packing and carrier: Not available" />] : [])];

  const inventoryRows = gapRow('Orders', inventoryState);
  const inventoryClear = inventoryRows.length === 0 && inventory.awaitingInventoryCount === 0;
  const inventoryMetrics: Metric[] = known(inventoryState) && !inventoryClear ? [
    { label: 'Orders waiting for stock', value: inventory.awaitingInventoryCount },
    { label: 'Value of those orders', value: money(inventory.awaitingInventoryRevenue) },
  ] : [];

  const inboundRows = gapRow('Work', inboundState);
  const inboundClear = inboundRows.length === 0 && inbound.receiveAtDockUnits === 0 && inbound.awaitingStowUnits === 0;
  const inboundMetrics: Metric[] = known(inboundState) && !inboundClear ? [
    { label: 'Units at dock', value: inbound.receiveAtDockUnits },
    { label: 'Units awaiting stow', value: inbound.awaitingStowUnits },
  ] : [];

  return (
    <PulsePanel title="Operations" label="Operations pulse">
      {pulse.carrierCutoff && <Box sx={{ mb: 1 }}><PulseRow tone="muted" text={pulse.carrierCutoff} /></Box>}
      {!!pulse.setup?.length && (
        <Box sx={{ mb: 1 }}>
          {pulse.setup.map(({ state, label, to }) => (
            <PulseActionRow key={label} state={state} label={label} onClick={to && onNavigate ? () => onNavigate(to) : undefined} />
          ))}
        </Box>
      )}
      <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', minHeight: 0 }}>
        <PulseGroup label="Needs action" metrics={needsActionClear ? [] : needsActionMetrics} rows={needsActionClear ? [clear] : needsActionRows} {...groupLink('Needs action', onNavigate)} />
        <PulseGroup label="Fulfillment" metrics={fulfillmentMetrics} rows={fulfillmentRows} {...groupLink('Fulfillment', onNavigate)} />
        <PulseGroup label="Inbound" metrics={inboundMetrics} rows={inboundClear ? [clear] : inboundRows} {...groupLink('Inbound', onNavigate)} />
        <PulseGroup label="Inventory integrity" metrics={inventoryMetrics} rows={inventoryClear ? [clear] : inventoryRows} {...groupLink('Inventory integrity', onNavigate)} />
      </Box>
      {/* The map counts blocked orders live, so the two may differ. */}
      {known(snapshot) && <Typography sx={{ mt: 1, fontSize: 11, lineHeight: 1.4, color: 'var(--ink-3)' }}>Blocked orders and inventory: latest order snapshot</Typography>}
    </PulsePanel>
  );
}

function OverviewModuleV1({
  operationsPulse,
  mapContent,
  userName,
  currency = 'USD',
  suppressOperationsPulse = false,
  contextPanel,
  onNavigate,
}: OverviewModuleFT2Props) {
  const greetingText = userName ? `Good ${timeOfDay()}, ${userName}.` : `Good ${timeOfDay()}.`;

  return (
    <Box sx={{ ...PAGE_FRAME, display: 'flex', flexDirection: 'column', gap: '16px', bgcolor: 'var(--bg)', minHeight: '100%', minWidth: 0, boxSizing: 'border-box' }}>
      {/* ── COMPACT ORIENTATION HEADER — Live status belongs to the topnav ──
          Identity column + utility slot, same breakpoint wrap as the Orders
          and Inventory domain headers. */}
      <Box sx={{
        display: 'flex',
        flexDirection: { xs: 'column', sm: 'row' },
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: 1.5,
      }}>
        <Box sx={{ minWidth: 0 }}>
          <Typography sx={{ fontSize: 10.5, fontWeight: 500, color: '#1D9E75', textTransform: 'uppercase', letterSpacing: '0.12em', lineHeight: 2 }}>
            {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
          </Typography>
          <Typography component="h1" sx={PAGE_TITLE}>
            {greetingText}
          </Typography>
        </Box>
      </Box>

      {/* ── BODY — shared OperationalContextShell: map ~75% + Operations
          Pulse ~25%; single column below lg. Suppression withdraws only the
          rail content, so the map surface is never remounted. ── */}
      {mapContent ? (
        // VC21: beside each other, both fill the height the window has left; the grid keeps them equally high.
        <Box data-overview-body="" sx={{ flex: { lg: '1 1 auto' }, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', minWidth: 0 }}>
          <OperationalContextShell
            primary={mapContent}
            rail={contextPanel ? (
              // As high as the map; what is longer scrolls inside the panel.
              <Box data-overview-context="" sx={{ position: 'relative', height: '100%', minHeight: 420 }}>
                <Box sx={{ position: 'absolute', inset: 0, overflow: 'hidden', bgcolor: 'var(--surface)', border: '0.5px solid var(--rule)', borderRadius: '14px' }}>{contextPanel}</Box>
              </Box>
            ) : <OperationsPulse pulse={operationsPulse} currency={currency} onNavigate={onNavigate} />}
            suppressRail={suppressOperationsPulse}
          />
        </Box>
      ) : (
        <Box sx={{ minWidth: 0, maxWidth: 560 }}>
          {!suppressOperationsPulse && <OperationsPulse pulse={operationsPulse} currency={currency} onNavigate={onNavigate} />}
        </Box>
      )}
    </Box>
  );
}

// ─── EXPORT ───────────────────────────────────────────────────

export default function OverviewModuleFT2(props: OverviewModuleFT2Props) {
  return (
    <ModuleErrorBoundary moduleName="overview">
      <OverviewModuleV1 {...props} />
    </ModuleErrorBoundary>
  );
}
