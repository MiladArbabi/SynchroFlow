// File: apps/frontend/src/pages/ft2-pages/OverviewFT2Page.tsx
// Lines 1–12 (imports)
import { useEffect, useRef, useState } from 'react';
import { useUiEvents } from 'analytics/useUiEvents';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Box, Typography } from '@mui/material';
import { useOverviewModulesFt2Snapshot } from '../overview/useOverviewModulesFt2Snapshot';
import { useTrustFt2Snapshot } from '../trust/useTrustFt2Snapshot';
import { useMorningBriefSnapshot } from '../overview/useMorningBriefSnapshot';
import { OverviewModuleFT2 } from '@lasyncro/overview';
import { IsometricCanvas, ProductSearchField } from '@lasyncro/shared/ui';
import { useMapProductInspection } from 'components/OpsConsole/useMapProductInspection';
import { OverviewBlockedOrders, OverviewReadyOrders, useOverviewBlockedOrders } from 'pages/overview/OverviewMapOrders';
import { mapOverviewFt2Props } from 'pages/overview/useOverviewFt2Adapter';
import { useAuth } from 'contexts/AuthContext';
import { useEntitlements } from 'contexts/EntitlementsContext';
import useConfig from 'hooks/useConfig';
import { useActivationChecklist, FIRST_ENTRY_COUNT_KEY } from 'hooks/useActivationChecklist';
import { useCommercialAccess } from '../../runtime/commercialContext';
import { useFloorPlanning } from '../floor-planning/useFloorPlanning';
import { hasOperationalFloor } from '../floor-planning/operationalFloor';
import { useWarehouseGridOccupancy } from '../floor-planning/useWarehouseGrid';
import { useOrderPool } from '../wms/useOrderPool';
import { useWmsLiveActivity } from '../wms/useWmsLiveActivity';
import type { SyntheticStation, LocationPulse, MapLegendItem } from '@lasyncro/shared/ui';
import { projectOverviewStock } from '../overview/overviewMapStock';
import { STOCK_LEGEND, WORK_LEGEND, projectMapInventoryStates, visibleWorkStates, type MapLayers } from '../overview/mapInventoryStates';
import { useMapNewWork } from '../overview/useNewWork';
import { useLocationCountWork } from '../wms/useLocationCountWork';
import { classifyProductMatches, productSuggestions, describeDataRefresh, describeProductMatches, mapSearchLocationCodes, normalizeProductQuery } from '@lasyncro/shared';
import { LiveMapTeaser } from 'components/LiveMapTeaser';
import { LiveMapFooter, EDIT_FLOOR_MAP_ROUTE } from 'components/LiveMapFooter';
import { AddressResolutionSessionModal } from '../orders/AddressResolutionSessionModal';
import {
  useAddressResolutionOrders,
  useInvalidateAddressResolutionOrders,
} from '../orders/useAddressResolutionOrders';
import { useProblemCenter } from '../problem-center/useProblemCenter';
import {
  reconcileMapProblems,
  deriveStationOperationalPresentation,
  deriveLocationOperationalPresentation,
  type OverviewOperationalState,
  type OverviewOperationalPresentation,
} from '../overview/overviewOperationalState';

type MapInspectionSelection =
  | { kind: 'location'; id: string }
  | { kind: 'station'; id: string };

export function overviewLocationPulseTitle(code: string, zoneType?: string | null): string {
  const normalizedCode = code.trim();
  const normalizedZoneType = zoneType?.trim();
  if (!normalizedZoneType) return normalizedCode;
  const zoneTypeLabel = normalizedZoneType.toUpperCase();
  return normalizedCode.toUpperCase() === zoneTypeLabel
    ? normalizedCode
    : `${normalizedCode} · ${zoneTypeLabel}`;
}

export default function OverviewPageFT2() {
  const navigate = useNavigate();
  const { firstEntry, firstEntryItems = [], externalLocationMapped } = useActivationChecklist();
  const needsShopifyLocation = firstEntry && externalLocationMapped !== true;
  const [mapInspection, setMapInspection] = useState<MapInspectionSelection | null>(null);
  // VC20: one map. A layer only decides what is drawn; cards, selection, search and the side panel never depend on it.
  const [layers, setLayers] = useState<MapLayers>({ stock: true, action: true, progress: true });
  // MI-D08 — contextual product search.
  const [productQuery, setProductQuery] = useState('');
  // UX-C15 — exact variants open the canonical product inspection (the same
  // surface Global Search uses). The page keeps query, highlight and selection,
  // so closing the inspection restores the origin search (UX-C17).
  const productInspection = useMapProductInspection();
  const { user, isLoading: authLoading } = useAuth();
  // OVERVIEW-SCREEN-OPT-01 — Operations Pulse withdraws while the topnav Ops
  // Console is open. Read-only: the topnav trigger remains the sole owner.
  const { state: { isOpsConsoleOpen } } = useConfig();

  const overviewModules = useOverviewModulesFt2Snapshot(undefined, !authLoading);
  const trust = useTrustFt2Snapshot(!authLoading);
  const morningBrief = useMorningBriefSnapshot(!authLoading);

  /**
   * ADDRESS RESOLUTION SESSION INTENT (OPS-RESOLVE-01, Slice C)
   * ----------------------------------------------------------
   * The morning brief's address signal deep-links to
   * /overview?resolution=address rather than to a Blocked Orders group, so this
   * page owns the session. No standalone route is introduced — the Overview
   * surface the merchant is already on hosts the modal.
   *
   * Candidates come from the unelected server contract
   * (GET /api/v1/orders/address-resolution), gated on the intent so the query
   * costs nothing on a normal Overview visit. Once the modal is open it freezes
   * its own row set, so later candidate refetches cannot prune a row the
   * merchant just fixed — that retention lives in the modal and is not
   * duplicated here.
   */
  const [searchParams, setSearchParams] = useSearchParams();
  const addressSessionRequested = searchParams.get('resolution') === 'address';
  const addressResolution = useAddressResolutionOrders(addressSessionRequested);
  const invalidateAddressResolution = useInvalidateAddressResolutionOrders();

  /**
   * Closing drops the URL intent and then lets AUTHORITATIVE queries re-derive
   * everything. Deliberately no manual alert decrement, signal removal,
   * constrained-order removal or local Overview patching:
   *   - the URL intent is cleared with normal router semantics, so Back behaves;
   *   - refreshMorningBrief() is the page's EXISTING refresh mechanism (the same
   *     one the module's refresh control uses) — reused, not reinvented;
   *   - the candidate query is invalidated so session membership is re-read;
   *   - constrained / order-nexus / order-detail invalidation is NOT repeated
   *     here: useShippingAddress already does it on every address write, and
   *     duplicating it would be a second source of projection truth.
   */
  const handleCloseAddressSession = () => {
    const next = new URLSearchParams(searchParams);
    next.delete('resolution');
    setSearchParams(next, { replace: true });

    invalidateAddressResolution();
    void morningBrief.refreshMorningBrief();
  };

  const isOwnerOrAdmin = user?.role === 'owner' || user?.role === 'admin';
  const { displayCurrency } = useEntitlements();

  // COMMERCIAL-ACCESS-ARCH-01 P0-A3-2: the one canonical AccessDecision for
  // Overview Live Map. Never reconstruct eligibility from a raw tier compare.
  // isResolved is the canonical commercial-resolution signal (backed by the
  // entitlement snapshot inside the adapter) — read it here, not separately
  // from EntitlementsContext, so one source governs the whole surface.
  const { decide, isResolved } = useCommercialAccess();
  const liveMapDecision = decide('overview.live_map');

  // Map data — all hooks unconditional (Rules of Hooks); data ignored when the
  // decision denies access. Occupancy deferred until zones are loaded (enabled
  // guard) to avoid a redundant request on first paint. Per
  // overview-live-map-playbook.md §3 and §4.
  // OV-ENTRY-001: map access must be false until the commercial decision
  // resolves. Prevents premature triage-layout flash while the entitlement
  // snapshot is still in flight.
  const hasMapAccess = isResolved && liveMapDecision.allowed;
  const { emit } = useUiEvents();
  const teaserShown = useRef(false);
  const requiredTier = liveMapDecision.requiredTier;
  const teaserVisible = isResolved && !hasMapAccess && isOwnerOrAdmin &&
    !overviewModules.isPending && !overviewModules.isError &&
    !(morningBrief.data === undefined && (morningBrief.isPending || morningBrief.isError));

  useEffect(() => {
    if (!teaserVisible) {
      teaserShown.current = false;
      return;
    }
    if (teaserShown.current) return;
    teaserShown.current = true;
    emit('upgrade_prompt.shown', {
      featureName: 'Overview live operations map',
      mode: 'teaser',
      surface: 'overview',
      ...(requiredTier ? { requiredTier } : {}),
    });
  }, [teaserVisible, requiredTier, emit]);

  const upgradeLiveMap = () => {
    emit('upgrade_prompt.clicked', {
      featureName: 'Overview live operations map',
      surface: 'overview',
      ...(requiredTier ? { requiredTier } : {}),
    });
    navigate('/settings/billing');
  };

  // P0-A3-2: gated tenants must not ACQUIRE floor geometry either — the same
  // decision that hides the map also stops the layout fetch.
  const floorPlanning = useFloorPlanning(hasMapAccess);
  const zones = floorPlanning.data?.zones ?? [];
  // OV-34: a floor exists only when at least one zone carries geometry — not
  // when rows merely exist. Every shop is bootstrapped with WH-{shopId}-ROOT
  // (auth.controller.ts:83 on signup, integration.controller.ts:798 on Shopify
  // install) with null position_x/position_y, so zones.length was 1 on a
  // never-configured tenant while IsometricCanvas filtered that row out of
  // positionedZones and painted an empty SVG. Mirrors IsometricCanvas.tsx:508
  // exactly so the gate and the canvas can never disagree about "has a floor".
  // GH-1176: a positioned warehouse root alone is still not a floor.
  const hasPlacedFloor = hasOperationalFloor(zones);
  const occupancyQuery = useWarehouseGridOccupancy(hasMapAccess && hasPlacedFloor);
  // useOrderPool (GET /api/v1/wms/order-pool, 30s poll) feeds the inbound apron:
  // eligible_order_count → Order Pool. Blocked orders have their own source below.
  // Semantics: orders waiting to be released to the floor, not yet released.
  // Consumed by the `stations` prop below → IsometricCanvas (OV-13).
  // GH-1130: acquisition follows the same canonical overview.live_map
  // decision as the other map hooks above — no fetch/poll while
  // hasMapAccess is unresolved or denied.
  const orderPool = useOrderPool(hasMapAccess);
  // Asked for once the order pool has answered, so whoever may not read the pool sees no blocked orders either.
  const blockedOrdersEnabled = hasMapAccess && orderPool.data != null;
  const blockedOrders = useOverviewBlockedOrders(blockedOrdersEnabled);

  // OV-41: unresolved physical problems stay attached to their recorded
  // problem_bin_location. Null means unknown — never invent a floor location.
  const problemCenter = useProblemCenter(
    hasMapAccess && hasPlacedFloor,
    15_000
  );
  const problemTasks = problemCenter.data?.tasks ?? [];
  const problemSummary = reconcileMapProblems(problemTasks, new Set(
    zones.filter(zone => zone.type === 'bin' && zone.position_x != null && zone.position_y != null &&
      !zones.some(parent => parent.location_code === zone.parent_location_code && (parent.type === 'bin' || parent.type === 'shelf')))
      .map(zone => zone.location_code)
  ));
  const problemByLocation = problemSummary.byLocation;
  const problemTaskTotal = problemSummary.total;
  const unlocatedProblemTaskTotal = problemSummary.unlocated;

  // MAP-01 F02: counts that are due, running or waiting for review, per location.
  const countWork = useLocationCountWork(hasMapAccess && hasPlacedFloor);

  // Live activity — picker positions from pick_scan_log, 15s poll.
  // Disabled for non-scale tenants — avoids unnecessary polling.
  const liveActivityQuery = useWmsLiveActivity(hasMapAccess);
  const activeBatches = liveActivityQuery.data?.activeBatches ?? [];
    // OV-152: unify visible warehouse warnings with the Overview headline.
  // Unknown prevents positive messaging while relevant queries are loading
  // or failed; disabled map-only sources do not block non-map tiers.
  // OV-34: gated on placed geometry, not row count — an unconfigured tenant
  // has no operational map and must not suppress non-map warning sources.
  const operationalMapEnabled = hasMapAccess && hasPlacedFloor;

  const operationalWarningsUnresolved =
    !isResolved ||
    (hasMapAccess && (floorPlanning.isLoading || floorPlanning.isError)) ||
    (
      operationalMapEnabled &&
      (
        liveActivityQuery.data == null || liveActivityQuery.isError ||
        problemCenter.data == null || problemCenter.isError ||
        occupancyQuery.data == null || occupancyQuery.isError ||
        orderPool.isPending ||
        orderPool.isError ||
        blockedOrders.query.data == null || blockedOrders.query.isError ||
        blockedOrders.unavailable
      )
    );

  const operationalWarningState: 'clear' | 'warning' | 'unknown' =
    operationalWarningsUnresolved
      ? 'unknown'
      : operationalMapEnabled &&
          (
            problemTaskTotal > 0 ||
            blockedOrders.orders.length > 0
          )
        ? 'warning'
        : 'clear';
  // Floor-wide batch summary for the footer strip — real activeBatches data
  // that was previously fetched and discarded. See playbook §6.1 (OV-14).
  const pickingBatches = activeBatches.filter(b => b.status === 'picking');
  const packingBatches = activeBatches.filter(b => b.status === 'packing');
  const batchLinesPicked = activeBatches.reduce((sum, b) => sum + b.picked_lines, 0);
  const batchLinesTotal = activeBatches.reduce((sum, b) => sum + b.total_lines, 0);
  const batchProgressPct = batchLinesTotal > 0 ? Math.round((batchLinesPicked / batchLinesTotal) * 100) : null;
  const packQueueCount = packingBatches.reduce(
    (sum, b) => sum + Math.max(0, b.total_units - b.units_packed),
    0
  );
  const awaitingPackCount = liveActivityQuery.data?.awaitingPackUnits ?? 0;
  // OV-129: per-bin pending stow → map badges. The flat stowPressure.pending_count
  // is anchored to a hardcoded 'RECEIVE-1' that usually holds no stow tasks.
  const stowPending = (liveActivityQuery.data?.stowPressure.by_location ?? []).reduce<Record<string, number>>(
    (acc, s) => { acc[s.location_code] = s.pending_units; return acc; },
    {}
  );
  // OV-129d: floor-wide total for the marker key. Summed from by_location
  // UNITS — deliberately not stowPressure.pending_count, which counts TASKS.
  // Mixing the two would print a total that doesn't reconcile with the badges.
  const stowPendingTotal = (liveActivityQuery.data?.stowPressure.by_location ?? [])
    .reduce((sum, s) => sum + s.pending_units, 0);
  // OV-131: units physically at a dock → receive badge.
  const receiveAtDock = (liveActivityQuery.data?.receiveAtDock ?? []).reduce<Record<string, number>>(
    (acc, r) => { acc[r.location_code] = r.units; return acc; },
    {}
  );
  const receiveAtDockTotal = (liveActivityQuery.data?.receiveAtDock ?? [])
    .reduce((sum, r) => sum + r.units, 0);

  // Inbound apron — order pool count + constrained (blocked) sub-stack.
  // OV-157: outbound apron no longer waits on useLiveCapacity — the counts
  // come from useWmsLiveActivity, already on this page. IsometricCanvas has
  // always placed side:'outbound' on the left rail (stationPlacements :612);
  // nothing was missing but the station itself.
  const shippedToday = liveActivityQuery.data?.shippedToday ?? 0;
  const packedNotShipped = liveActivityQuery.data?.packedNotShipped ?? 0;

  // OV-40: one block per pipeline stage, ranked by distance from the floor.
  // The single-block-per-rail design packed two disjoint stages into one
  // volume separated only by colour — and this embed passes showLegend={false},
  // so nothing on screen explained that red meant blocked. A merchant read
  // "Order Pool · 3" on a red block while the pool was actually empty.
  //
  // Rail grammar (see playbook §5): unlocated work waits at the threshold,
  // located work appears where it is. Rank ascends outward from the slab, so
  // the map reads right-to-left as the order's journey:
  //   blocked (2) -> pool (1) -> [floor] -> shipped (1) -> staged (2)
  //
  // OUTBOUND-CONSOLIDATE-01: outbound state belongs on the ship zone the
  // merchant actually drew, not duplicated on a rail beside it. Binding a
  // workflow stage to a declared zone_type is what zone types are for —
  // stowPending and receiveAtDock already do exactly this.
  //
  // Only an unambiguous single ship zone claims outbound. With several, no
  // data attributes an order to one of them, and a first-match heuristic
  // would invent that attribution (see OV-146). With none, the merchant has
  // nowhere to put it. Both cases keep the rail.

  // Zero-count stages are omitted by IsometricCanvas rather than drawn empty,
  // so the rail only ever shows stages holding work.
  const allStations: SyntheticStation[] = hasMapAccess ? [
    {
      id: 'blocked',
      label: 'Blocked',
      side: 'inbound',
      rank: 2,
      count: blockedOrders.orders.length,
      notice: blockedOrders.notice,
      tone: 'critical',
      // No record says where a blocked order is, so it never stands beside the floor like a place.
      placement: 'corner',
      deepLink: '/orders/flow',
    },
    {
      id: 'pool',
      label: 'Order Pool',
      side: 'inbound',
      rank: 1,
      count: orderPool.data?.eligible_order_count ?? 0,
      notice: `Order Pool · ${orderPool.data?.eligible_order_count ?? 0} ready`,
      // Narrower, taller — queued and imminent, next onto the floor.
      footprint: { tw: 1.2, td: 0.6 },
      deepLink: '/orders/flow',
    },
    {
      id: 'staged',
      label: 'Awaiting pickup',
      side: 'outbound',
      rank: 2,
      count: packedNotShipped,
      // Packed orders awaiting pickup are active work, not an exception.
      footprint: { tw: 1.8, td: 0.9 },
      deepLink: '/orders/flow',
    },
    {
      id: 'shipped',
      // OUTBOUND-TRUTH-01: scope is in the label because this counts only
      // orders shipped through the WMS path (order_warehouse_status.shipped_at).
      // Analytics' "Shipped today" counts order_fulfillment_status instead and
      // legitimately includes orders fulfilled outside laSyncro — on shop 2
      // that is 3 vs 0. Both facts are true; one label for both was not.
      label: 'Shipped from floor',
      side: 'outbound',
      rank: 1,
      count: shippedToday,
      footprint: { tw: 1.2, td: 0.6 },
      deepLink: '/orders/flow',
    },
  ] : [];

  const stations = allStations.filter(station => station.id === 'blocked' ? layers.action : layers.progress);

  const selectedLocationCode = mapInspection?.kind === 'location' ? mapInspection.id : null;
  const selectedStationId = mapInspection?.kind === 'station' ? mapInspection.id : null;
  const stockSearch = normalizeProductQuery(productQuery);
  const stock = projectOverviewStock(zones, occupancyQuery.data?.inventoryInspection, selectedLocationCode, occupancyQuery.isError, stockSearch);
  // Same shared matcher and inspection data as Floor Planning; no new request.
  const stockSearchSummary = stockSearch
    ? classifyProductMatches(occupancyQuery.data?.inventoryInspection, stockSearch,
      mapSearchLocationCodes(zones))
    : null;
  const locationPulseByCode: Record<string, LocationPulse> = {};
  const overviewOperationalStateByLocation: Record<string, OverviewOperationalState> = {};
  const overviewOperationalPresentationByLocation: Record<string, OverviewOperationalPresentation> = {};
  // One card per location: what is recorded there, then all work there. No layer changes it.
  Object.assign(locationPulseByCode, stock.pulses);
  const inventory = projectMapInventoryStates(zones, occupancyQuery.data?.inventoryInspection, countWork, problemByLocation);
  for (const zone of zones) {
    if (zone.type === 'warehouse' || zone.position_x == null || zone.position_y == null) continue;
    const code = zone.location_code, stowUnits = stowPending[code] ?? 0, dockUnits = receiveAtDock[code] ?? 0;
    const pulse = locationPulseByCode[code] ?? { title: overviewLocationPulseTitle(code, zone.zone_type), rows: [] };
    const rows = [
      ...(problemCenter.data == null ? [{ label: 'Open issues', value: 'Unknown', besideTable: true }] : []),
      ...(liveActivityQuery.data == null ? [{ label: 'Work waiting here', value: 'Unknown', besideTable: true }] : []),
      ...(stowUnits ? [{ label: 'Awaiting stow', value: `${stowUnits} units`, besideTable: true }] : []),
      ...(dockUnits ? [{ label: 'Received here', value: `${dockUnits} units`, besideTable: true }] : []),
    ];
    locationPulseByCode[code] = { ...pulse, rows: pulse.rows.length + rows.length > 0 ? [...pulse.rows, ...rows] : [{ label: 'Work waiting here', value: 'None' }] };
    // Only quantities of waiting work are written on the map. A problem marks its location and is counted in the card.
    if (layers.progress && (stowUnits || dockUnits)) {
      overviewOperationalStateByLocation[code] = 'active';
      overviewOperationalPresentationByLocation[code] = deriveLocationOperationalPresentation({ problemCount: 0, operatorCount: 0, staleOperatorCount: 0, stowUnits, dockUnits });
    }
  }
  for (const [code, work] of Object.entries(inventory.work)) {
    const pulse = locationPulseByCode[code];
    if (!pulse) continue;
    locationPulseByCode[code] = { ...pulse, rows: [...pulse.rows.filter(row => row.label !== 'Work waiting here' || row.value !== 'None'),
      { label: work.state === 'attention' ? 'Problem' : 'Work here', value: work.label, besideTable: true, ...(work.state === 'attention' ? { tone: 'critical' as const } : {}) }] };
  }
  const workStateByLocation = visibleWorkStates(inventory, countWork, layers);
  const newWorkCodes = useMapNewWork(inventory, { problems: problemByLocation, countWork, problemsKnown: problemCenter.data != null, stockKnown: zones.length > 0 && occupancyQuery.data?.inventoryInspection != null });
  // The legend: what is on the map now, and the three layers as controls.
  const toggle = (layer: keyof MapLayers) => ({ shown: layers[layer], onToggle: () => setLayers(now => ({ ...now, [layer]: !now[layer] })) });
  const [stocked, empty] = STOCK_LEGEND, [action, progress, attention] = WORK_LEGEND;
  const mapLegend: MapLegendItem[] = [
    ...(layers.stock ? [empty, ...(Object.keys(inventory.belowZero).length > 0 ? [{ mark: 'attention' as const, label: 'Stock discrepancy' }] : [])] : []),
    ...(layers.action && Object.values(inventory.work).some(work => work.state === 'attention') ? [attention] : []),
    { ...stocked, ...toggle('stock') }, { ...action, ...toggle('action') }, { ...progress, ...toggle('progress') },
  ];

  // A selected station also shows the work of its stage. These totals are for the whole warehouse and are labelled so:
  // nothing records which station a waiting order belongs to.
  const selectedZone = zones.find(zone => zone.location_code === selectedLocationCode);
  const selectedPulse = selectedLocationCode != null ? locationPulseByCode[selectedLocationCode] : undefined;
  if (selectedZone && selectedPulse && liveActivityQuery.data != null) {
    const stage = selectedZone.zone_type === 'pack' ? { label: 'Awaiting pack, whole warehouse', value: `${awaitingPackCount} units` }
      : selectedZone.zone_type === 'ship' ? { label: 'Packed, awaiting carrier, whole warehouse', value: `${packedNotShipped} orders` }
      : null;
    if (stage) locationPulseByCode[selectedZone.location_code] = { ...selectedPulse, rows: [...selectedPulse.rows, { ...stage, besideTable: true }] };
  }

  const STATION_STATE: Record<string, string> = {
    blocked: 'Needs attention',
    pool: 'Ready for release',
    staged: 'Packed · awaiting carrier',
    shipped: 'Shipped today',
  };
  const stationPulseById: Record<string, LocationPulse> = {};
  const overviewOperationalStateByStation: Record<string, OverviewOperationalState> = {};
  const overviewOperationalPresentationByStation: Record<string, OverviewOperationalPresentation> = {};
  for (const s of allStations) {
    const presentation = deriveStationOperationalPresentation({ id: s.id, count: s.count });
    overviewOperationalStateByStation[s.id] = presentation.state;
    overviewOperationalPresentationByStation[s.id] = presentation;

    stationPulseById[s.id] = {
      title: s.label.toUpperCase(),
      rows: [
        {
          label: 'Orders',
          value: (s.placement === 'corner' ? s.notice : undefined) ?? presentation.primaryBadge?.label ?? String(s.count),
          tone: presentation.state === 'critical' ? 'critical' : 'default',
        },
        { label: 'State', value: STATION_STATE[s.id] ?? '—', tone: 'muted' },
        ...(s.placement === 'corner' ? [{ label: 'Where', value: 'Whole warehouse, not one location', tone: 'muted' as const }] : []),
      ],
    };
  }

  const operationsSummary = liveActivityQuery.data == null ? '' : [
    awaitingPackCount > 0 && `${awaitingPackCount} units to pack`, packQueueCount > 0 && `${packQueueCount} units in packing`,
    packedNotShipped > 0 && `${packedNotShipped} ${packedNotShipped === 1 ? 'order' : 'orders'} awaiting pickup`,
  ].filter(Boolean).join(' · ');
  const selectedLocationPulse = selectedLocationCode != null ? locationPulseByCode[selectedLocationCode] : null;
  const selectedStationPulse = selectedStationId != null ? stationPulseById[selectedStationId] : null;
  // A selection leads to the work at the location, else to everything recorded about it.
  const floorPlanningRoute = (code: string) => `/warehouse/floor-planning?location=${encodeURIComponent(code)}`;
  const selectedWorkAction = selectedLocationCode != null ? inventory.work[selectedLocationCode]?.action : undefined;
  const selectedInspectionRoute: { to: string; label: string; opensDetail?: boolean } | null = selectedStationPulse ? { to: '/orders/flow', label: 'Open order flow →' }
    : selectedLocationPulse && selectedWorkAction ? selectedWorkAction
    : selectedLocationPulse && selectedLocationCode != null ? { to: floorPlanningRoute(selectedLocationCode), label: 'Open in Floor Planning →', opensDetail: true } : null;
  const closeMapInspection = () => setMapInspection(null);

  // MI-D01/MI-D02: the first-entry projection is computed once. Without a
  // placed floor it fills the map slot; with one it accompanies the map.
  // Keep the milestone rail on the canonical Location → Map → Count
  // projection; completion comes from readiness, never local map state.
  const activationSteps = firstEntryItems;
  const activeStepIndex = activationSteps.findIndex(step => !step.complete);
  const activeStep = activeStepIndex >= 0 ? activationSteps[activeStepIndex] : undefined;
  const countAction = activeStep !== undefined && activeStep.key === FIRST_ENTRY_COUNT_KEY && activeStep.action?.kind === 'navigate'
    ? activeStep.action : undefined;
  const nextStepCopy: { title: string; body: string; cta?: string; route?: string; hint: string } =
    needsShopifyLocation
      ? { title: 'Choose your Shopify location',
          body: 'Tell LaSyncro which Shopify Location this warehouse represents before mapping your warehouse and counting opening stock.',
          cta: 'Choose Shopify location', route: '/settings/warehouse?guide=shopify-location',
          hint: 'Choose the location this warehouse represents' }
      : activeStep?.key === FIRST_ENTRY_COUNT_KEY
      ? { title: 'Count opening stock',
          body: 'Count the stock you have today. Open your Ops Console to create the count.',
          cta: countAction?.label, route: countAction?.route,
          hint: 'Shopify is only updated after you review and approve the count.' }
      : { title: 'Map your warehouse',
          body: 'Set up where you store, pick and pack your products.',
          cta: 'Set up warehouse', route: '/warehouse/floor-planning?tab=setup&view=canvas',
          hint: 'You can start with one storage area.' };
  const showSetupBanner = firstEntry && activeStep !== undefined;

    // Three-branch gate — see playbook §3.
  // OV-ENTRY-001: Growth/Scale users must NEVER see Core triage layout,
  // even while floor data is loading. A stable loading placeholder occupies
  // the map slot until zones are known.
  let mapContent: React.ReactNode | undefined;
  if (!hasMapAccess) {
    mapContent = (
      <LiveMapTeaser
        title="Overview live map"
        description="Follow picks, stock pressure and blocked work on one live floor."
        requiredTier={liveMapDecision.requiredTier ?? null}
        onUpgrade={upgradeLiveMap}
        canManagePlan={user?.role === 'owner'}
      />
    );
  } else if (floorPlanning.isLoading && !hasPlacedFloor) {
    // Growth/Scale — shimmer skeleton holds the map slot.
    // OV-01: Never falls to triage. Resolves to error after 9s timeout (useFloorPlanning).
    mapContent = (
      <Box sx={{
        minHeight: 520, height: '100%', borderRadius: '14px', overflow: 'hidden',
        border: '0.5px solid var(--rule)', bgcolor: 'var(--surface)',
        p: '22px 24px', display: 'flex', flexDirection: 'column', gap: '12px',
        '@keyframes lsShimmer': {
          '0%': { opacity: 0.45 }, '50%': { opacity: 0.9 }, '100%': { opacity: 0.45 },
        },
      }}>
        <Box sx={{ width: 140, height: 14, borderRadius: '4px', bgcolor: 'rgba(255,255,255,0.07)' }} />
        <Box sx={{ flex: 1, display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gridTemplateRows: 'repeat(3,1fr)', gap: '12px', mt: '8px' }}>
          {Array.from({ length: 12 }, (_, i) => (
            <Box key={i} sx={{ borderRadius: '10px', bgcolor: 'rgba(255,255,255,0.045)' }} />
          ))}
        </Box>
        <Typography sx={{ fontSize: 12, fontWeight: 300, color: 'var(--ink-3)' }}>
          Checking your floor…
        </Typography>
      </Box>
    );
  } else if (floorPlanning.isError && !hasPlacedFloor) {
    // OV-01: Floor service failed or timed out — explicit recovery state with retry.
    // Without this branch isError silently falls to !hasPlacedFloor, showing
    // "Build your floor" to a user who already has a configured floor.
    mapContent = (
      <Box sx={{
        minHeight: 520, height: '100%', borderRadius: '14px', overflow: 'hidden',
        border: '0.5px solid var(--rule)', bgcolor: 'var(--surface)',
        display: 'flex', flexDirection: 'column', alignItems: 'center',
        justifyContent: 'center', gap: '16px', p: '40px', textAlign: 'center',
      }}>
        <Box sx={{
          width: 44, height: 44, borderRadius: '50%',
          border: '1px solid rgba(229,72,77,0.35)', bgcolor: 'rgba(229,72,77,0.08)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="var(--critical-ink)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 9v4M12 17h.01" /><circle cx="12" cy="12" r="9" />
          </svg>
        </Box>
        <Typography sx={{ fontSize: 21, color: 'var(--ink)' }}>
          We couldn't load your floor.
        </Typography>
        <Typography sx={{ fontSize: 13, fontWeight: 300, color: 'var(--ink-2)', lineHeight: 1.6, maxWidth: 340 }}>
          The floor service didn't respond. Your data is safe — nothing has changed in your warehouse.
        </Typography>
        <Box
          onClick={() => floorPlanning.refetch()}
          sx={{
            display: 'flex', alignItems: 'center', gap: '8px', fontSize: 12.5,
            fontWeight: 500, color: 'var(--accent-ink)', bgcolor: 'var(--accent)',
            borderRadius: '6px', px: '20px', py: '10px', cursor: 'pointer',
            '&:hover': { opacity: 0.85 },
          }}
        >
          Retry
        </Box>
        <Typography sx={{ fontSize: 11.5, fontWeight: 300, color: 'var(--ink-3)' }}>
          Error FL-503 · last tried just now
        </Typography>
      </Box>
    );
  } else if (!hasPlacedFloor) {
    mapContent = (
      <Box sx={{
        display: 'flex', flexDirection: 'column', alignItems: 'center',
        justifyContent: 'center', minHeight: 420, height: '100%', bgcolor: 'var(--surface)',
        border: '0.5px solid var(--rule)', borderRadius: '14px', overflow: 'hidden',
      }}>
        <Box sx={{
          flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center',
          justifyContent: 'center', textAlign: 'center', gap: '14px', p: '2.75rem 2rem',
        }}>
          {activeStepIndex >= 0 && <Box sx={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Box sx={{
              width: 6, height: 6, borderRadius: '50%', bgcolor: 'var(--accent)',
              '@keyframes ov03Blink': { '0%,100%': { opacity: 1 }, '50%': { opacity: 0.35 } },
              animation: 'ov03Blink 2.4s ease-in-out infinite',
            }} />
            <Typography sx={{ fontSize: 11, fontWeight: 500, color: 'var(--accent-text)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
              Next step · {activeStepIndex + 1} of {activationSteps.length}
            </Typography>
          </Box>}
          <Typography sx={{ fontSize: 17, fontWeight: 500, color: 'var(--ink)' }}>
            {nextStepCopy.title}
          </Typography>
          <Typography sx={{ fontSize: 13, fontWeight: 300, color: 'var(--ink-2)', maxWidth: 420, lineHeight: 1.65 }}>
            {nextStepCopy.body}
          </Typography>
          {nextStepCopy.route && <Box
            // OV-35: deep-link to Setup → Canvas, not the default Map tab.
            // GH-1341 UX-06: one CTA per step; the heading follows the active
            // milestone so step 3 never reads "Build your floor".
            onClick={() => navigate(nextStepCopy.route!)}
            sx={{ display: 'inline-flex', alignItems: 'center', gap: '8px', px: '20px', py: '11px', fontSize: 13, fontWeight: 500, color: 'var(--accent-ink)', bgcolor: 'var(--accent)', borderRadius: '6px', cursor: 'pointer', mt: '6px', '&:hover': { bgcolor: 'var(--accent-hover)' } }}
          >
            {nextStepCopy.cta} →
          </Box>}
          <Typography sx={{ fontSize: 12, fontWeight: 300, color: 'var(--ink-3)' }}>
            {nextStepCopy.hint}
          </Typography>
        </Box>
        {activationSteps.length > 0 && <Box sx={{
          width: '100%', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
          borderTop: '0.5px solid var(--rule)', bgcolor: 'var(--bg)',
        }}>
          {activationSteps.map((step, i) => (
            <Box key={step.key} sx={{
              display: 'flex', alignItems: 'center', gap: '9px', px: '14px', py: '12px',
              borderRight: i < activationSteps.length - 1 ? '0.5px solid var(--rule)' : 'none',
              minWidth: 0,
            }}>
              {step.complete ? (
                <Box sx={{ width: 18, height: 18, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '50%', bgcolor: 'var(--confirm-ink)' }}>
                  <Typography sx={{ fontSize: 10, color: 'var(--surface)', fontWeight: 700, lineHeight: 1 }}>✓</Typography>
                </Box>
              ) : (
                <Box sx={{
                  width: 18, height: 18, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
                  borderRadius: '50%', border: `0.5px solid ${(i === activeStepIndex) ? 'var(--accent)' : 'var(--rule)'}`,
                }}>
                  <Typography sx={{ fontSize: 10, fontWeight: 500, color: (i === activeStepIndex) ? 'var(--accent)' : 'var(--ink-3)' }}>
                    {i + 1}
                  </Typography>
                </Box>
              )}
              <Typography sx={{
                fontSize: 12, fontWeight: (i === activeStepIndex) ? 500 : 300,
                color: step.complete ? 'var(--ink-2)' : (i === activeStepIndex) ? 'var(--ink)' : 'var(--ink-3)',
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
              }}>
                {step.label}
              </Typography>
            </Box>
          ))}
        </Box>}
      </Box>
    );
  } else {
    // Consolidated map: one canonical canvas with everything on it.
    const mapSources = [
      { label: 'Floor', name: 'floor map', data: floorPlanning.data, failed: floorPlanning.isError, retry: floorPlanning.refetch },
      { label: 'Activity', name: 'warehouse activity', data: liveActivityQuery.data, failed: liveActivityQuery.isError, retry: liveActivityQuery.refetch },
      { label: 'Problems', name: 'open problems', data: problemCenter.data, failed: problemCenter.isError, retry: problemCenter.refetch },
      { label: 'Stock', name: 'stock levels', data: occupancyQuery.data, failed: occupancyQuery.isError, retry: occupancyQuery.refetch },
      { label: 'Order pool', name: 'orders', data: orderPool.data, failed: orderPool.isError, retry: orderPool.refetch },
      ...(blockedOrdersEnabled ? [{ label: 'Blocked orders', name: 'blocked orders', data: blockedOrders.query.data, failed: blockedOrders.query.isError, retry: blockedOrders.query.refetch }] : []),
    ];
    const unavailableSources = mapSources.filter(source => source.failed || source.data == null);
    // UX-C09: one plain-language notice; one Refresh retries failed sources only.
    const refreshNotice = describeDataRefresh(mapSources.map(source => ({
      name: source.name,
      state: source.failed ? (source.data != null ? 'outdated' as const : 'unavailable' as const)
        : source.data == null ? 'updating' as const : 'healthy' as const,
    })));
    mapContent = (
      <Box sx={{
        minHeight: { xs: 520, lg: 460 }, height: '100%', display: 'flex', flexDirection: 'column',
        borderRadius: '14px', overflow: 'hidden', border: '0.5px solid var(--rule)',
      }}>
        {showSetupBanner && (
          <Box component="section" aria-label="Warehouse setup next step" sx={{
            display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 16px',
            px: 1.5, py: 1, borderBottom: '0.5px solid var(--rule)', bgcolor: 'var(--bg)',
          }}>
            <Box sx={{ minWidth: 0, flex: '1 1 260px' }}>
              <Typography sx={{ fontSize: 11, fontWeight: 500, color: 'var(--accent-text)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
                Next step · {activeStepIndex + 1} of {activationSteps.length}
              </Typography>
              <Typography component="h3" sx={{ fontSize: 14, fontWeight: 500, color: 'var(--ink)' }}>{nextStepCopy.title}</Typography>
              <Typography sx={{ fontSize: 12, fontWeight: 300, color: 'var(--ink-2)' }}>{nextStepCopy.body}</Typography>
              <Box component="ol" sx={{ display: 'flex', flexWrap: 'wrap', gap: '4px 12px', listStyle: 'none', p: 0, m: '4px 0 0' }}>
                {activationSteps.map((step, i) => (
                  <Typography component="li" key={step.key} sx={{ fontSize: 11.5, fontWeight: i === activeStepIndex ? 500 : 300,
                    color: step.complete ? 'var(--ink-2)' : i === activeStepIndex ? 'var(--ink)' : 'var(--ink-3)' }}>
                    <span aria-hidden="true">{step.complete ? '✓ ' : `${i + 1}. `}</span><span>{step.label}</span>
                  </Typography>
                ))}
              </Box>
            </Box>
            {nextStepCopy.route && (
              <Box component="button" type="button" onClick={() => navigate(nextStepCopy.route!)}
                sx={{ font: 'inherit', fontSize: 12.5, fontWeight: 500, color: 'var(--accent-ink)', bgcolor: 'var(--accent)', border: 0, borderRadius: '6px', px: '14px', py: '8px', cursor: 'pointer', '&:hover': { bgcolor: 'var(--accent-hover)' } }}>
                {nextStepCopy.cta} →
              </Box>
            )}
          </Box>
        )}
        {/* UX-C05–C06, VC20: one stable map toolbar with the summary and product search. The layers are in the legend. */}
        <Box role="toolbar" aria-label="Map tools" data-toolbar-height="44" sx={{
          display: 'flex', alignItems: 'center', gap: 1, minHeight: 44, height: { sm: 44 }, flexWrap: { xs: 'wrap', sm: 'nowrap' },
          px: 1.5, py: { xs: 0.75, sm: 0 }, borderBottom: '0.5px solid var(--rule)',
        }}>
          {/* UX-C10/C11: plain and short. MAP-01 V12, VC19: it stands in the toolbar and keeps its height whatever it says, so a
              search, a stock summary or another layer never moves or resizes the map. */}
          <Box data-map-strip="" tabIndex={0} role="group" aria-label="Map summary" sx={{
            display: 'flex', flexWrap: 'wrap', alignContent: 'center', columnGap: 1.5, height: 32, minWidth: 0, flex: { xs: '1 0 100%', sm: '1 1 0' }, order: { xs: 3, sm: 0 }, overflowY: 'auto', scrollbarWidth: 'none',
            '& > .MuiTypography-root': { fontSize: 12, lineHeight: '15px', color: 'var(--ink-2)' }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '-2px' },
          }}>
            {stockSearchSummary && (
              <Typography role="status" aria-label="Product search result" sx={{ '&&&': { fontWeight: 500, color: 'var(--ink)' } }}>
                {describeProductMatches(stockSearchSummary)}
              </Typography>
            )}
            {layers.stock &&
              stock.unknownStandaloneLocations !== null &&
              stock.unknownStandaloneLocations > 0 && (
                <Typography role="status">
                  {`${stock.unknownStandaloneLocations} ${stock.unknownStandaloneLocations === 1 ? 'location' : 'locations'} · stock unknown`}
                  {occupancyQuery.isError ? ' · last loaded' : ''}
                </Typography>
            )}
            {/* Only work that is there: batches are in the footer, shipped orders on their station. */}
            {layers.progress && operationsSummary && <Typography role="status">{operationsSummary}</Typography>}
            {layers.action && problemCenter.data != null && problemTaskTotal > 0 && (
              <Typography>
                {[`${problemTaskTotal} open ${problemTaskTotal === 1 ? 'problem' : 'problems'}`, problemSummary.mapped > 0 && `${problemSummary.mapped} on map`,
                  problemSummary.elsewhere > 0 && `${problemSummary.elsewhere} elsewhere`, problemSummary.unlocated > 0 && `${problemSummary.unlocated} location unknown`].filter(Boolean).join(' · ')}
                {problemCenter.isError ? ' · last loaded' : ''}
              </Typography>
            )}
          </Box>
          <Box sx={{ display: 'flex', flex: { xs: '1 1 180px', sm: '0 1 300px' }, minWidth: 160, maxWidth: 300, ml: { sm: 'auto' } }}>
            <ProductSearchField
              value={productQuery}
              onChange={setProductQuery}
              suggestions={productSuggestions(occupancyQuery.data?.inventoryInspection, productQuery, new Set(mapSearchLocationCodes(zones)))}
              onSelectSuggestion={(variantId) => productInspection.inspectVariant(variantId)}
            />
          </Box>
        </Box>
        <Box sx={{ flex: 1, minHeight: 360, minWidth: 0 }}>
          <IsometricCanvas
            zones={zones}
            onInspectProduct={(variantId) => productInspection.inspectVariant(variantId)}
            onViewAllProducts={(code) => navigate(floorPlanningRoute(code))}
            stockByLocation={inventory.stock}
            hideStock={!layers.stock}
            workStateByLocation={workStateByLocation}
            newWorkCodes={newWorkCodes}
            legend={mapLegend}
            occupancyPresentation="neutral"
            inspectableLocationCodes={new Set(Object.keys(locationPulseByCode))}
            stations={stations}
            problemByLocation={layers.action ? problemByLocation : undefined}
            problemTaskTotal={layers.action ? problemTaskTotal : undefined}
            unlocatedProblemTaskTotal={layers.action ? unlocatedProblemTaskTotal : undefined}
            operationalStateByLocation={overviewOperationalStateByLocation}
            operationalStateByStation={overviewOperationalStateByStation}
            operationalPresentationByLocation={overviewOperationalPresentationByLocation}
            operationalPresentationByStation={overviewOperationalPresentationByStation}
            selectedLocationCode={selectedLocationCode}
            selectedStationId={selectedStationId}
            searchMatchCodes={stockSearchSummary?.markedCodes}
            pinnedAction={selectedInspectionRoute ? {
              label: selectedInspectionRoute.label,
              onClick: () => navigate(selectedInspectionRoute.to),
              opensDetail: selectedInspectionRoute.opensDetail,
            } : null}
            onPinnedClose={closeMapInspection}
            detailsInCorner
            noticePanel={selectedStationId === 'blocked' ? <OverviewBlockedOrders orders={blockedOrders.orders} onOpenOrderFlow={() => navigate('/orders/flow')} />
              : selectedStationId === 'pool' ? <OverviewReadyOrders orders={orderPool.data?.orders ?? []} onOpenOrderFlow={() => navigate('/orders/flow')} /> : undefined}
            onSelect={(locationCode) => {
              setMapInspection(locationCode ? { kind: 'location', id: locationCode } : null);
            }}
            onStationSelect={(stationId) => {
              setMapInspection(stationId ? { kind: 'station', id: stationId } : null);
            }}
            showLegend={false}
            showControls={false}
            showWarehouseContext
            enableHoverFocus
            contextualNames
            locationPulseByCode={locationPulseByCode}
            stationPulseById={stationPulseById}
            disablePan
            autoFit
            fitPhysicalFloorFirst
            reservedStations={allStations}
            fitPadding={0.94}
          />
        </Box>
        {refreshNotice && (
          <Box role="status" aria-label="Map data" sx={{ px: 1.5, py: 0.75, display: 'flex', alignItems: 'center', gap: 1, minHeight: 36 }}>
            <Typography sx={{ flex: 1, minWidth: 0, fontSize: 12, color: 'var(--ink-2)' }}>{refreshNotice.message}</Typography>
            {refreshNotice.refreshable.length > 0 && (
              <Box component="button" type="button"
                onClick={() => { for (const source of mapSources) if (source.failed) void source.retry(); }}
                sx={{ flexShrink: 0, font: 'inherit', fontSize: 12, fontWeight: 500, color: 'var(--accent-text)', bgcolor: 'transparent', border: '0.5px solid var(--rule-2)', borderRadius: '6px', px: 1, py: 0.5, cursor: 'pointer' }}>
                Refresh
              </Box>
            )}
          </Box>
        )}
        <LiveMapFooter
          onEditFloorMap={() => navigate(EDIT_FLOOR_MAP_ROUTE)}
          status={liveActivityQuery.data != null && activeBatches.length > 0 ? (
            <>
              <Box sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: 'var(--confirm-ink)', flexShrink: 0 }} />
              <Typography sx={{ fontSize: 12, fontWeight: 500, color: 'var(--ink)' }}>
                {pickingBatches.length > 0 && `${pickingBatches.length} picking`}
                {pickingBatches.length > 0 && packingBatches.length > 0 && ' · '}
                {packingBatches.length > 0 && `${packingBatches.length} packing`}
              </Typography>
              {batchProgressPct !== null && (
                <Typography sx={{ fontSize: 12, fontWeight: 300, color: 'var(--ink-3)' }}>
                  — {batchProgressPct}% lines picked
                </Typography>
              )}
            </>
            ) : liveActivityQuery.data != null && unavailableSources.length === 0 && !operationalWarningsUnresolved ? (
            // Calm state per overview-live-map-playbook.md §4 — floor is idle,
            // not broken. Distinct from the idle-operator alert above.
            <Typography sx={{ fontSize: 11, fontWeight: 300, color: 'var(--ink-4)' }}>
              No active batches
            </Typography>
          ) : null}
        />
      </Box>
    );
  }

  if (overviewModules.isPending) return null;
  if (overviewModules.isError) return null;

  const overviewProps = mapOverviewFt2Props(overviewModules.data, trust.data ?? null);

  // OV-V1: Operations Pulse composition — canonical structured sources only.
  // Commercial values come from Overview's own pulse read model (latest
  // operational snapshot + current Fulfillment SLA); live floor values reuse
  // the totals already derived above. Never Morning Brief copy, never
  // eligible_order_count / order-pool blocked_count / active_batch_count /
  // stowPressure.pending_count. Null → 0 at this UI boundary only.
  const structuredPulse = overviewModules.data?.pulse;
  const operationsPulse = {
    orders: {
      readyCount: orderPool.data?.summary?.ready_for_release_count ?? 0,
      blockedCount: structuredPulse?.blockedOrderCount ?? 0,
      blockedRevenue: structuredPulse?.blockedRevenue ?? 0,
      pastSlaCount: structuredPulse?.pastSlaCount ?? 0,
      pastSlaRevenue: structuredPulse?.pastSlaRevenue ?? 0,
    },
    fulfillment: {
      activeBatchCount: activeBatches.length,
      pickingBatchCount: pickingBatches.length,
      packingBatchCount: packingBatches.length,
    },
    inventory: {
      awaitingInventoryCount: structuredPulse?.inventoryWaitingCount ?? 0,
      awaitingInventoryRevenue: structuredPulse?.inventoryBlockedRevenue ?? 0,
    },
    inbound: {
      receiveAtDockUnits: receiveAtDockTotal,
      awaitingStowUnits: stowPendingTotal,
    },
  };
  const morningBriefData =
    morningBrief.data === undefined &&
    (morningBrief.isPending || morningBrief.isError)
      ? undefined
      : (morningBrief.data ?? null);

  return (
    <>
        {/* GUIDED RESOLUTION SESSION — ADDRESS PILOT.
            Overlays the Overview surface only while the URL carries the intent.
            The modal owns its own frozen row set and its OPEN/RECHECKING/FIXED
            machine; this page only supplies candidates and a close handler. */}
        {addressSessionRequested && (
          <Box
            data-testid="address-session-overlay"
            sx={{
              position: 'fixed', inset: 0, zIndex: 1300,
              display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
              p: 3, overflowY: 'auto',
              bgcolor: 'rgba(0,0,0,0.45)',
            }}
          >
            <Box sx={{ width: '100%', maxWidth: 620 }}>
              {addressResolution.isLoading ? (
                <Box sx={{ p: 3, bgcolor: 'var(--surface)', border: '1px solid var(--rule)', borderRadius: '14px' }}>
                  <Typography sx={{ fontSize: 12.5, color: 'var(--ink-3)' }}>
                    Loading address issues…
                  </Typography>
                </Box>
              ) : addressResolution.isError ? (
                /* Truthful failure: never an empty workspace that implies
                   "nothing to fix" when the read itself failed. */
                <Box sx={{ p: 3, bgcolor: 'var(--surface)', border: '1px solid var(--rule)', borderRadius: '14px' }}>
                  <Typography sx={{ fontSize: 13, fontWeight: 500, color: 'var(--ink)', mb: 0.75 }}>
                    Address issues unavailable
                  </Typography>
                  <Typography sx={{ fontSize: 12.5, color: 'var(--ink-3)', mb: 2 }}>
                    We could not load the affected orders. Close and try again.
                  </Typography>
                  <Box
                    component="button"
                    type="button"
                    onClick={handleCloseAddressSession}
                    sx={{
                      px: 1.5, py: 0.5, cursor: 'pointer', fontSize: 12, fontWeight: 600,
                      bgcolor: 'transparent', color: 'var(--accent-text)',
                      border: '0.5px solid var(--accent)', borderRadius: '6px',
                    }}
                  >
                    Close
                  </Box>
                </Box>
              ) : (
                /* Zero candidates is a legitimate, truthful state — the work was
                   already resolved elsewhere. The modal renders its own
                   "No orders are blocked by an incomplete address." line and no
                   Fixed row is fabricated for work this session never captured. */
                <AddressResolutionSessionModal
                  open
                  orders={addressResolution.candidates}
                  onClose={handleCloseAddressSession}
                />
              )}
            </Box>
          </Box>
        )}

        {productInspection.modal}
        <OverviewModuleFT2
          {...overviewProps}
          operationalWarningState={operationalWarningState}
          userName={user?.first_name ?? null}
          morningBrief={isOwnerOrAdmin ? morningBriefData : undefined}
          currency={displayCurrency}
          mapContent={mapContent}
          operationsPulse={operationsPulse}
          suppressOperationsPulse={isOpsConsoleOpen}
          onNavigate={(deepLink) => navigate(deepLink)}
          onRefreshBrief={() => { void morningBrief.refreshMorningBrief(); }}
          isRefreshingBrief={morningBrief.isRefreshingBrief}
        />

        {/* L1.2 RP-D07/OD-3: Overview's redundant global Export was retired;
            reports open from the persistent TopNav Reports launcher. */}
    </>
  );
}
