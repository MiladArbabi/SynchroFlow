// File: apps/frontend/src/pages/ft2-pages/OverviewFT2Page.tsx
// Lines 1–12 (imports)
import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useUiEvents } from 'analytics/useUiEvents';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Box, Drawer, Typography } from '@mui/material';
import useMediaQuery from '@mui/material/useMediaQuery';
import { ALL_ZONE_TYPES, MapFilterMenu, stockFocusCodes, zoneFilteredCodes } from '@lasyncro/floor-planning/map-filter';
import type { StockFocus } from '@lasyncro/floor-planning/map-filter';
import { useOverviewModulesFt2Snapshot } from '../overview/useOverviewModulesFt2Snapshot';
import { useTrustFt2Snapshot } from '../trust/useTrustFt2Snapshot';
import { useMorningBriefSnapshot } from '../overview/useMorningBriefSnapshot';
import { OverviewModuleFT2 } from '@lasyncro/overview';
import type { OverviewOperationsPulse, PulseAvailability } from '@lasyncro/overview';
import { IsometricCanvas, ProductSearchField, SpotlightCoachMark } from '@lasyncro/shared/ui';
import { useSpotlight } from 'hooks/useSpotlight';
import { SHOPIFY_LOCATION_JOURNEY } from '../../contexts/ShopifyLocationJourneyContext';
import { useMapProductInspection } from 'components/OpsConsole/useMapProductInspection';
import { OverviewBlockedOrders, OverviewCancelledPickups, OverviewReadyOrders, useOverviewBlockedOrders } from 'pages/overview/OverviewMapOrders';
import { mapOverviewFt2Props } from 'pages/overview/useOverviewFt2Adapter';
import { useAuth } from 'contexts/AuthContext';
import { useEntitlements } from 'contexts/EntitlementsContext';
import useConfig from 'hooks/useConfig';
import { useActivationChecklist, FIRST_ENTRY_SHOPIFY_LOCATION_KEY, FIRST_ENTRY_MAP_KEY, FIRST_ENTRY_COUNT_KEY } from 'hooks/useActivationChecklist';
import { useCommercialAccess } from '../../runtime/commercialContext';
import { useFloorPlanning } from '../floor-planning/useFloorPlanning';
import { hasOperationalFloor } from '../floor-planning/operationalFloor';
import { useWarehouseGridOccupancy } from '../floor-planning/useWarehouseGrid';
import { useOrderPool } from '../wms/useOrderPool';
import { useWmsLiveActivity } from '../wms/useWmsLiveActivity';
import { stowRoute } from '../wms/stowRoute';
import type { LocationPulse, MapLegendItem } from '@lasyncro/shared/ui';
import { projectOverviewStock } from '../overview/overviewMapStock';
import { STOCK_LEGEND, WORK_LEGEND, projectMapInventoryStates, visibleWorkStates, type MapLayers } from '../overview/mapInventoryStates';
import { useMapNewWork } from '../overview/useNewWork';
import { useLocationCountWork } from '../wms/useLocationCountWork';
import { isInsideStorage, classifyProductMatches, productSuggestions, describeDataRefresh, describeProductMatches, mapSearchLocationCodes, normalizeProductQuery } from '@lasyncro/shared';
import { liveCutoffCopy } from 'pages/wms/analyticsV1Model';
import { LiveMapFooter, EDIT_FLOOR_MAP_ROUTE } from 'components/LiveMapFooter';
import { OverviewMapChips, mapChipStations, type MapStation } from '../overview/OverviewMapChips';

/** One array for good: the map holds no place for a station. */
const NO_STATIONS: [] = [];
import { AddressResolutionSessionModal } from '../orders/AddressResolutionSessionModal';
import {
  useAddressResolutionOrders,
  useInvalidateAddressResolutionOrders,
} from '../orders/useAddressResolutionOrders';
import { useProblemCenter } from '../problem-center/useProblemCenter';
import {
  reconcileMapProblems,
  deriveLocationOperationalPresentation,
  type OverviewOperationalState,
  type OverviewOperationalPresentation,
} from '../overview/overviewOperationalState';

// The inspector and the label panel load on first use; the floor editor stays behind its own route.
const OverviewMapContext = lazy(() => import('../overview/OverviewMapContext'));
const OverviewLocations = lazy(() => import('../overview/OverviewMapContext').then(module => ({ default: module.OverviewLocations })));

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

/** D4 — mounted only while the Map step is next; shown once per user. */
function MapSetupCoach() {
  const { isDismissed, isLoading, dismiss } = useSpotlight('overview_setup_map');
  if (isLoading || isDismissed) return null;
  return (
    <Box sx={{ maxWidth: 320, textAlign: 'left' }}>
      <SpotlightCoachMark title="Start with one storage area" body="Press Set up warehouse to place where your stock lives."
        isDismissed={false} onDismiss={() => dismiss()} direction="up" />
    </Box>
  );
}

const CARRIER_SETTINGS = '/settings/carriers';
/** The key the canvas has always kept the names choice under. */
const LABELS_PREFERENCE = 'lasyncro:map_labels';

export default function OverviewPageFT2() {
  const navigate = useNavigate();
  const { firstEntry, firstEntryItems = [], externalLocationMapped } = useActivationChecklist();
  const needsShopifyLocation = firstEntry && externalLocationMapped !== true;
  const [mapInspection, setMapInspection] = useState<MapInspectionSelection | null>(null);
  // VC20: one map. A layer only decides what is drawn; cards, selection, search and the side panel never depend on it.
  const [labelsShown, setLabelsShown] = useState(() => { try { return localStorage.getItem(LABELS_PREFERENCE) === 'on'; } catch { return false; } });
  const [layers, setLayers] = useState<MapLayers>({ stock: true, action: true, progress: true });
  // UNIFIED-MAP-01: one context at a time. Printing has a window of its own; the context behind it is there again when it closes.
  // The locations that Locations & labels opens with; null while it is closed.
  const [locationsOpen, setLocationsOpen] = useState<string[] | null>(null);
  const compact = useMediaQuery('(max-width:1199.95px)');
  const [cameraSlot, setCameraSlot] = useState<HTMLDivElement | null>(null);
  const [stockFocus, setStockFocus] = useState<StockFocus | null>(null);
  const [zoneFilters, setZoneFilters] = useState<Set<string>>(new Set(ALL_ZONE_TYPES));
  const [showFloor, setShowFloor] = useState(true);
  const [showBins, setShowBins] = useState(true);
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
  const { displayCurrency, error: planError } = useEntitlements();

  // COMMERCIAL-ACCESS-ARCH-01 P0-A3-2: the one canonical AccessDecision for
  // Overview Live Map. Never reconstruct eligibility from a raw tier compare.
  // isResolved is the canonical commercial-resolution signal (backed by the
  // entitlement snapshot inside the adapter) — read it here, not separately
  // from EntitlementsContext, so one source governs the whole surface.
  const { decide, isResolved } = useCommercialAccess();
  const liveMapDecision = decide('overview.live_map');

  // MAP-05 P4: two canonical decisions, the same two Floor Planning uses. Every plan sees its own floor and the stock recorded
  // on it; live work, stations and problems on the map need overview.live_map. Hooks are unconditional, requests are not.
  // OV-ENTRY-001: both are false until the plan is known, so no plan's layout flashes before the real one.
  // The server refuses the layout to an operator, so it is not asked for.
  const hasMapAccess = isResolved && decide('warehouse.floor_planning').allowed && user?.role !== 'operator';
  const hasLiveWork = isResolved && liveMapDecision.allowed;
  const { emit } = useUiEvents();
  const teaserShown = useRef(false);
  const requiredTier = liveMapDecision.requiredTier;
  const planName = requiredTier ? requiredTier[0].toUpperCase() + requiredTier.slice(1) : undefined;
  const upgradeLiveMap = () => {
    emit('upgrade_prompt.clicked', {
      featureName: 'Overview live operations map',
      surface: 'overview',
      ...(requiredTier ? { requiredTier } : {}),
    });
    navigate('/settings/billing');
  };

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
  // The one offer of the live layers stands on a drawn map, for the people who decide about the plan.
  const teaserVisible = hasMapAccess && hasPlacedFloor && !hasLiveWork && isOwnerOrAdmin &&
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

  // ?location=<code> selects that location once, as on Floor Planning.
  const linkedLocation = searchParams.get('location');
  const takenLocation = useRef<string | null>(null);
  const linkedZone = linkedLocation ? zones.find(zone => zone.location_code === linkedLocation) : undefined;
  // A level stands where its rack stands. Nothing else inherits a place. An inactive location is on no map (CA-12).
  const standingOf = (zone: (typeof zones)[number] | undefined) => {
    const parent = zone && zones.find(other => other.location_code === zone.parent_location_code);
    const carrier = zone && parent && isInsideStorage({ type: zone.type, parent_type: parent.type }) ? parent : undefined;
    const at = carrier ?? zone, isPlaced = at?.position_x != null && at.position_y != null;
    return { carrier, isPlaced, isDrawn: isPlaced && zone?.active === true, layer: at?.type === 'lane' || at?.type === 'shelf' ? 'floor' as const : 'bins' as const };
  };
  const { isDrawn: linkedIsDrawn, layer: linkedLayer } = standingOf(linkedZone);
  useEffect(() => {
    if (!linkedLocation) { takenLocation.current = null; return; }
    if (!linkedZone || takenLocation.current === linkedLocation) return;
    takenLocation.current = linkedLocation;
    // P6-6: what draws this location is shown again; every other filter stays as it was set. What is on no map needs nothing shown.
    if (linkedIsDrawn) {
      if (linkedLayer === 'floor') setShowFloor(true); else setShowBins(true);
    }
    setLocationsOpen(null);
    setMapInspection({ kind: 'location', id: linkedLocation });
    setSearchParams(prev => { prev.delete('location'); return prev; }, { replace: true });
  }, [linkedLocation, linkedZone, linkedIsDrawn, linkedLayer, setSearchParams]);

  const occupancyQuery = useWarehouseGridOccupancy(hasMapAccess && (hasPlacedFloor || mapInspection?.kind === 'location'));
  // useOrderPool (GET /api/v1/wms/order-pool, 30s poll) feeds the inbound apron:
  // eligible_order_count → Order Pool. Blocked orders have their own source below.
  // Semantics: orders waiting to be released to the floor, not yet released.
  // Consumed by the `stations` prop below → IsometricCanvas (OV-13).
  // GH-1130: acquisition follows the same canonical overview.live_map
  // decision as the other map hooks above — no fetch/poll while
  // hasLiveWork is unresolved or denied.
  const orderPool = useOrderPool(hasLiveWork);
  // Asked for once the order pool has answered, so whoever may not read the pool sees no blocked orders either.
  const blockedOrdersEnabled = hasLiveWork && orderPool.data != null;
  const blockedOrders = useOverviewBlockedOrders(blockedOrdersEnabled);

  // OV-41: unresolved physical problems stay attached to their recorded
  // problem_bin_location. Null means unknown — never invent a floor location.
  const problemCenter = useProblemCenter(
    hasLiveWork && hasPlacedFloor,
    15_000
  );
  // A disabled query still returns what a higher plan left in the cache, so every live answer is gated here too.
  const problemTasks = (hasLiveWork ? problemCenter.data?.tasks : undefined) ?? [];
  const problemSummary = reconcileMapProblems(problemTasks, new Set(
    zones.filter(zone => zone.type === 'bin' && zone.position_x != null && zone.position_y != null &&
      !zones.some(parent => parent.location_code === zone.parent_location_code && (parent.type === 'bin' || parent.type === 'shelf')))
      .map(zone => zone.location_code)
  ));
  const problemByLocation = problemSummary.byLocation;
  const problemTaskTotal = problemSummary.total;
  const unlocatedProblemTaskTotal = problemSummary.unlocated;

  // MAP-01 F02: counts that are due, running or waiting for review, per location.
  const countWork = useLocationCountWork(hasLiveWork && hasPlacedFloor);

  // Live activity — picker positions from pick_scan_log, 15s poll.
  // Never requested without overview.live_map.
  const liveActivityQuery = useWmsLiveActivity(hasLiveWork);
  const liveActivity = hasLiveWork ? liveActivityQuery.data : undefined;
  const activeBatches = liveActivity?.activeBatches ?? [];
    // OV-152: unify visible warehouse warnings with the Overview headline.
  // Unknown prevents positive messaging while relevant queries are loading
  // or failed; disabled map-only sources do not block non-map tiers.
  // OV-34: gated on placed geometry, not row count — an unconfigured tenant
  // has no operational map and must not suppress non-map warning sources.
  const operationalMapEnabled = hasLiveWork && hasPlacedFloor;

  const operationalWarningsUnresolved =
    !isResolved ||
    (hasLiveWork && (floorPlanning.isLoading || floorPlanning.isError)) ||
    (
      operationalMapEnabled &&
      (
        liveActivity == null || liveActivityQuery.isError ||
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
  // Units with units, and only for batches still being picked: one in packing has none left to pick.
  const pickProgress = pickingBatches.length > 0 && pickingBatches.every(b => b.units_picked != null)
    ? { picked: pickingBatches.reduce((sum, b) => sum + b.units_picked!, 0), total: pickingBatches.reduce((sum, b) => sum + b.total_units, 0) } : null;
  // MAP-05 P5-B: both are what was picked and is not packed yet, never what a batch was built with.
  const packQueueCount = liveActivity?.packingUnits ?? 0;
  const awaitingPackCount = liveActivity?.awaitingPackUnits ?? 0;
  // OV-129: per-bin pending stow → map badges. The flat stowPressure.pending_count
  // is anchored to a hardcoded 'RECEIVE-1' that usually holds no stow tasks.
  const stowPending = (liveActivity?.stowPressure.by_location ?? []).reduce<Record<string, number>>(
    (acc, s) => { acc[s.location_code] = s.pending_units; return acc; },
    {}
  );
  const stowTaskByCode = new Map((liveActivity?.stowPressure.by_location ?? []).map(s => [s.location_code, s.stow_task_id]));
  // Stow without a location belongs to the warehouse as a whole: it is in the total and stands at no location.
  const unlocatedStow = liveActivity?.stowPressure.unlocated;
  // UNITS — deliberately not stowPressure.pending_count, which counts TASKS.
  const stowPendingTotal = (liveActivity?.stowPressure.by_location ?? [])
    .reduce((sum, s) => sum + s.pending_units, unlocatedStow?.units ?? 0);
  const cancelledPickups = liveActivity?.cancelledAwaitingPickup;
  const hasCancelledPickups = (cancelledPickups?.total ?? 0) > 0;
  /** An action is there only for somebody who may open its page. */
  const mayOpenOperations = isResolved && decide('warehouse.operations').allowed;
  // OV-131: units physically at a dock → receive badge.
  const receiveAtDock = (liveActivity?.receiveAtDock ?? []).reduce<Record<string, number>>(
    (acc, r) => { acc[r.location_code] = r.units; return acc; },
    {}
  );
  const receiveAtDockTotal = (liveActivity?.receiveAtDock ?? [])
    .reduce((sum, r) => sum + r.units, 0);

  // Inbound apron — order pool count + constrained (blocked) sub-stack.
  // OV-157: outbound apron no longer waits on useLiveCapacity — the counts
  // come from useWmsLiveActivity, already on this page. IsometricCanvas has
  // always placed side:'outbound' on the left rail (stationPlacements :612);
  // nothing was missing but the station itself.
  // P6-B C2: null is unknown (no answer, or no usable timezone), never none.
  const shippedToday = liveActivity?.shippedToday ?? null;
  const packedNotShipped = liveActivity?.packedNotShipped ?? 0;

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
  // MAP-05 P3: each station leads to the population it counts.
  // The three entry points stay at zero. A refused read withholds its chip; a failed one says so.
  const stale = (failed: boolean) => (failed ? ' · last loaded' : '');
  const poolCount = orderPool.data?.eligible_order_count;
  const poolNotice = orderPool.refused ? undefined
    : poolCount != null ? `Order Pool · ${poolCount} ready${stale(orderPool.isError)}`
    : orderPool.isError ? 'Order Pool · Unavailable' : undefined;
  const blockedCount = blockedOrders.orders.length;
  const blockedFailed = blockedOrders.query.isError;
  const blockedNotice = orderPool.refused ? undefined
    : blockedOrdersEnabled && blockedOrders.query.data != null
      ? `${blockedOrders.notice ?? `${blockedCount} blocked ${blockedCount === 1 ? 'order' : 'orders'}`}${stale(blockedFailed)}`
    : blockedFailed || (orderPool.isError && orderPool.data == null) ? 'Blocked orders · Unavailable' : undefined;
  const liveRefused = (liveActivityQuery as { refused?: boolean }).refused === true;
  // An answer without the number means the shop has no usable timezone. Pulse offers the setting; this chip only says so.
  const timezoneMissing = liveActivity != null && shippedToday === null;
  const shippedNotice = liveRefused ? undefined
    : shippedToday != null ? `Shipped today · ${shippedToday} ${shippedToday === 1 ? 'order' : 'orders'}${stale(liveActivityQuery.isError)}`
    : timezoneMissing || liveActivityQuery.isError ? 'Shipped today · Unavailable' : undefined;
  // `packedNotShipped` counts whole orders, cancelled ones included (B7a). Of the cancelled total, the server says how
  // many have partly left; the rest are among the whole orders. Where its two answers cannot both be true, or it does
  // not say, no overlap is counted.
  const cancelledTotal = cancelledPickups?.total ?? 0;
  const partly = liveActivity?.cancelledPartlyDeparted;
  const whole = partly == null ? null : cancelledTotal - partly;
  const overlapKnown = whole != null && whole >= 0 && whole <= packedNotShipped;
  const stagedWords = liveActivity == null || liveRefused ? undefined
    : cancelledTotal === 0 ? (packedNotShipped > 0 || liveActivityQuery.isError ? `${packedNotShipped} awaiting pickup` : undefined)
    : !overlapKnown ? (packedNotShipped > 0 ? `${packedNotShipped} awaiting pickup · check cancelled orders` : 'Cancelled orders awaiting pickup')
    : [packedNotShipped > 0 ? `${packedNotShipped} awaiting pickup` : null, whole! > 0 ? `${whole} of them cancelled` : null,
      partly! > 0 ? `${partly} ${packedNotShipped > 0 ? 'more ' : ''}cancelled, partly dispatched` : null].filter(Boolean).join(' · ');
  const stagedNotice = stagedWords ? `${stagedWords}${stale(liveActivityQuery.isError)}`
    : liveActivity == null && !liveRefused && liveActivityQuery.isError ? 'Awaiting pickup · Unavailable' : undefined;
  const allStations: MapStation[] = hasLiveWork ? [
    {
      id: 'blocked',
      label: 'Blocked',
      count: blockedOrders.orders.length,
      notice: blockedNotice,
      quiet: blockedCount === 0,
      tone: 'critical',
      deepLink: '/orders/flow?lane=blocked',
    },
    {
      id: 'pool',
      label: 'Order Pool',
      count: orderPool.data?.eligible_order_count ?? 0,
      notice: poolNotice,
      quiet: !poolCount,
      deepLink: '/orders/flow?lane=pool',
    },
    {
      id: 'staged',
      label: 'Awaiting pickup',
      count: packedNotShipped,
      // CV-3, CV-4: with a cancelled order it opens the list of the affected ones.
      notice: stagedNotice,
      deepLink: '/orders/outbound?state=ready_to_dispatch&period=all',
    },
    {
      id: 'shipped',
      // OUTBOUND-TRUTH-01: scope is in the label because this counts only
      // orders shipped through the WMS path (order_warehouse_status.shipped_at).
      // Analytics' "Shipped today" counts order_fulfillment_status instead and
      // legitimately includes orders fulfilled outside laSyncro — on shop 2
      // that is 3 vs 0. Both facts are true; one label for both was not.
      label: 'Shipped today',
      count: shippedToday ?? 0,
      notice: shippedNotice,
      quiet: !shippedToday,
      deepLink: '/orders/outbound?state=all&period=today',
    },
  ] : [];

  const stations = allStations.filter(station => station.id === 'blocked' ? layers.action : layers.progress);

  const selectedLocationCode = mapInspection?.kind === 'location' ? mapInspection.id : null;
  const selectedStationId = mapInspection?.kind === 'station' ? mapInspection.id : null;
  const stockSearch = normalizeProductQuery(productQuery);
  const uncounted = new Set(Object.keys(countWork).filter(code => /^Opening count (due|in progress)$/.test(countWork[code].label)));
  const stock = projectOverviewStock(zones, occupancyQuery.data?.inventoryInspection, selectedLocationCode, occupancyQuery.isError, stockSearch,
    uncounted, occupancyQuery.isLoading);
  // Same shared matcher and inspection data as Floor Planning; no new request.
  const stockSearchSummary = stockSearch
    ? classifyProductMatches(occupancyQuery.data?.inventoryInspection, stockSearch,
      mapSearchLocationCodes(zones))
    : null;
  // ?variantId=<id> marks where that product has available stock, until something else is searched.
  const linkedVariant = searchParams.get('variantId');
  const linkedCodes = linkedVariant && !stockSearch ? new Set(Object.entries(occupancyQuery.data?.inventoryInspection ?? {})
    .filter(([, detail]) => detail.variants.some(v => v.lasyncro_variant_id === linkedVariant && v.available_quantity > 0)).map(([code]) => code)) : undefined;
  /** Work waiting at a location that has no screen of its own; the inspector lists it. */
  const activityByCode: Record<string, { label: string; value: string; action?: { label: string; to: string } }[]> = {};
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
      ...(hasLiveWork && problemCenter.data == null ? [{ label: 'Open issues', value: problemCenter.isError ? 'Unavailable' : 'Loading…', besideTable: true }] : []),
      ...(hasLiveWork && liveActivity == null ? [{ label: 'Work waiting here', value: liveActivityQuery.isError ? 'Unavailable' : 'Loading…', besideTable: true }] : []),
      ...(stowUnits ? [{ label: 'Awaiting stow', value: `${stowUnits} units`, besideTable: true }] : []),
      ...(dockUnits ? [{ label: 'Received here', value: `${dockUnits} units`, besideTable: true }] : []),
    ];
    // One way to the work, on the first row that has it: goods received here are stowed by the same tasks.
    const stowRow = stowUnits ? 'Awaiting stow' : 'Received here';
    activityByCode[code] = rows.map(({ label, value }) => ({ label, value,
      ...(mayOpenOperations && label === stowRow ? { action: { label: 'Open stow', to: stowRoute(stowTaskByCode.get(code)) } } : {}) }));
    locationPulseByCode[code] = { ...pulse, rows: pulse.rows.length + rows.length > 0 ? [...pulse.rows, ...rows] : [hasLiveWork ? { label: 'Work waiting here', value: 'None' } : { label: 'Recorded stock', value: occupancyQuery.data?.inventoryInspection ? 'No stock record' : occupancyQuery.isLoading ? 'Loading…' : 'Unavailable' }] };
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
  const workStateByLocation = hasLiveWork ? visibleWorkStates(inventory, countWork, layers) : undefined;
  const newWorkCodes = useMapNewWork(inventory, { problems: problemByLocation, countWork, problemsKnown: problemCenter.data != null, stockKnown: zones.length > 0 && occupancyQuery.data?.inventoryInspection != null });
  // The legend names what is drawn on the map now; the canvas drops the rest. The layer switches are in Filter.
  const toggle = (layer: keyof MapLayers) => () => setLayers(now => ({ ...now, [layer]: !now[layer] }));
  const [stocked, empty] = STOCK_LEGEND, [action, progress, attention] = WORK_LEGEND;
  const drawable = new Set<string>([...Object.values(inventory.stock ?? {}),
    ...Object.values(visibleWorkStates(inventory, countWork, { stock: true, action: true, progress: true }))]);
  const mapLegend: MapLegendItem[] = [
    empty, ...(Object.keys(inventory.belowZero).length > 0 ? [{ mark: hasLiveWork ? 'attention' as const : 'below' as const, label: 'Stock discrepancy' }] : []),
    ...(layers.action && Object.values(inventory.work).some(work => work.state === 'attention') ? [attention] : []),
    // A layer's entry follows the data, not the switch, so a hidden layer can be brought back from here.
    ...(drawable.has('stocked') ? [{ ...stocked, shown: layers.stock, onToggle: toggle('stock') }] : []),
    ...(hasLiveWork && drawable.has('action') ? [{ ...action, shown: layers.action, onToggle: toggle('action') }] : []),
    ...(hasLiveWork && drawable.has('progress') ? [{ ...progress, shown: layers.progress, onToggle: toggle('progress') }] : []),
  ];
  const layerControls = [
    { label: stocked.label, shown: layers.stock, onToggle: toggle('stock') },
    ...(hasLiveWork ? [{ label: action.label, shown: layers.action, onToggle: toggle('action') }, { label: progress.label, shown: layers.progress, onToggle: toggle('progress') }] : []),
    { label: 'Show labels', shown: labelsShown, onToggle: () => {
      setLabelsShown(!labelsShown);
      try { localStorage.setItem(LABELS_PREFERENCE, labelsShown ? 'off' : 'on'); } catch { /* the choice lasts for this visit */ }
    } },
  ];

  // A selected station also shows the work of its stage. These totals are for the whole warehouse and are labelled so:
  // nothing records which station a waiting order belongs to.
  const selectedZone = zones.find(zone => zone.location_code === selectedLocationCode);
  const { carrier, isPlaced, isDrawn } = standingOf(selectedZone);
  const placement = !selectedZone || isDrawn ? undefined
    : selectedZone.active ? 'Not placed on the map' : isPlaced ? 'Inactive, not shown on the map' : 'Inactive, not placed on the map';
  const selectedPulse = selectedLocationCode != null ? locationPulseByCode[selectedLocationCode] : undefined;
  if (selectedZone && selectedPulse && liveActivity != null) {
    const stage = selectedZone.zone_type === 'pack' ? [
      { label: 'Awaiting pack, whole warehouse', value: `${awaitingPackCount} units` },
      ...(packQueueCount > 0 ? [{ label: 'In packing, whole warehouse', value: `${packQueueCount} units` }] : []),
    ] : selectedZone.zone_type === 'ship' ? [
      // P6-B: two amounts of work and one time, side by side. Nothing records which pickup an order leaves with.
      { label: 'Still to pack, whole warehouse', value: `${awaitingPackCount + packQueueCount} units` },
      { label: 'Packed, awaiting carrier, whole warehouse', value: `${packedNotShipped} orders` },
    ] : [];
    const action = selectedZone.zone_type === 'pack'
      ? mayOpenOperations && awaitingPackCount + packQueueCount > 0 ? { label: 'Open packing', to: '/warehouse/operations' } : undefined
      : packedNotShipped > 0 ? { label: 'Open outbound', to: allStations.find(station => station.id === 'staged')!.deepLink! } : undefined;
    (activityByCode[selectedZone.location_code] ??= []).push(...stage.map((row, i) => i === stage.length - 1 && action ? { ...row, action } : row));
    if (stage.length > 0) locationPulseByCode[selectedZone.location_code] = { ...selectedPulse, rows: [...selectedPulse.rows, ...stage.map(row => ({ ...row, besideTable: true }))] };
  }

  // P6-B: the cutoff at the Ship zone. The time left is Growth; the setting itself is for owners and admins from Core.
  const canSetCutoff = isOwnerOrAdmin && isResolved && decide('warehouse.analytics').allowed;
  const cutoffText = liveCutoffCopy(liveActivity?.carrierCutoff, !liveActivityQuery.isError);
  if (selectedZone?.zone_type === 'ship' && (hasLiveWork ? liveActivity != null || liveActivityQuery.isError : canSetCutoff)) {
    (activityByCode[selectedZone.location_code] ??= []).unshift({
      label: 'Carrier cutoff', value: hasLiveWork ? cutoffText : `Countdown included from ${planName ?? 'a higher plan'}`,
      ...(canSetCutoff ? { action: { label: 'Carrier settings', to: CARRIER_SETTINGS } } : {}),
    });
  }

  const operationsSummary = liveActivity == null ? '' : [
    awaitingPackCount > 0 && `${awaitingPackCount} units to pack`, packQueueCount > 0 && `${packQueueCount} units in packing`,
    packedNotShipped > 0 && `${packedNotShipped} ${packedNotShipped === 1 ? 'order' : 'orders'} awaiting pickup`,
  ].filter(Boolean).join(' · ');
  const selectedLocationPulse = selectedLocationCode != null ? locationPulseByCode[selectedLocationCode] : null;
  const stationRoute = (id: string) => allStations.find(station => station.id === id)!.deepLink!;
  const closeMapInspection = () => setMapInspection(null);
  // Work without a place in the warehouse is said in the footer, never drawn on the floor.
  const chips = mapChipStations(stations);
  const openChip = chips.find(station => station.id === selectedStationId);
  const selectStation = (stationId: string | null) => {
    setMapInspection(stationId ? { kind: 'station', id: stationId } : null);
  };
  const selectLocation = (code: string) => { setLocationsOpen(null); setMapInspection({ kind: 'location', id: code }); };
  const canManageFloor = isOwnerOrAdmin && hasMapAccess;
  // Its card would repeat the inspector; every other location keeps its hover card.
  const hoverPulseByCode = { ...locationPulseByCode };
  if (selectedLocationCode != null) delete hoverPulseByCode[selectedLocationCode];
  const inspectableCodes = new Set(Object.keys(locationPulseByCode));
  if (selectedLocationCode != null) inspectableCodes.add(selectedLocationCode);
  const activeFilters = (stockFocus ? 1 : 0) + (zoneFilters.size < ALL_ZONE_TYPES.length ? 1 : 0) + (showFloor ? 0 : 1) + (showBins ? 0 : 1) + Object.values(layers).filter(shown => !shown).length;
  const visibleCodes = zoneFilteredCodes(zones, zoneFilters);
  // What is being inspected is never filtered away.
  if (selectedLocationCode != null) visibleCodes.add(selectedLocationCode);
  if (carrier && isDrawn) visibleCodes.add(carrier.location_code);
  const editRouteFor = (code?: string | null) => `${EDIT_FLOOR_MAP_ROUTE}&from=overview${code ? `&location=${encodeURIComponent(code)}` : ''}`;
  const editRoute = editRouteFor(selectedLocationCode);
  // Without a drawn floor a location can still be inspected; it says itself that it has no place on the map.
  const contextOpen = hasMapAccess && (hasPlacedFloor || selectedZone != null) && !isOpsConsoleOpen;
  const printOpen = contextOpen && canManageFloor && locationsOpen != null;
  const contextPanel = contextOpen && selectedZone && (
    <Suspense fallback={<Typography role="status" sx={{ p: 2.25, fontSize: 12.5, color: 'var(--ink-3)' }}>Loading…</Typography>}>
      <OverviewMapContext
        code={selectedLocationCode}
        zones={zones}
        inspection={occupancyQuery.data?.inventoryInspection}
        lastLoaded={occupancyQuery.isError && occupancyQuery.data?.inventoryInspection != null}
        absentStock={!occupancyQuery.data?.inventoryInspection ? (occupancyQuery.isLoading ? 'Loading…' : 'Unavailable')
          : selectedLocationCode != null && uncounted.has(selectedLocationCode) ? 'Not counted' : 'No stock record'}
        work={selectedLocationCode != null ? inventory.work[selectedLocationCode] : undefined}
        placement={placement}
        activity={(selectedLocationCode != null ? activityByCode[selectedLocationCode] : undefined) ?? []}
        picks={isResolved && decide('warehouse.live_map').allowed}
        history={isResolved && decide('warehouse.floor_advanced').allowed}
        canPrint={canManageFloor}
        productQuery={stockSearch}
        thumbnails={productInspection.thumbnails}
        onInspectProduct={(variantId) => productInspection.inspectVariant(variantId)}
        // Settings open over the map, so the location is still there when they close.
        onOpenWork={(to) => to === CARRIER_SETTINGS
          ? navigate(to, { state: { backgroundLocation: { pathname: '/overview', search: '', hash: '', state: null } } }) : navigate(to)}
        onSelectLocation={selectLocation}
        onClose={closeMapInspection}
        onPrint={() => setLocationsOpen(selectedLocationCode ? [selectedLocationCode] : [])}
      />
    </Suspense>
  );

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
  // Either entry point starts the same location journey, so both return here.
  const startNextStep = () => {
    if (needsShopifyLocation) {
      navigate(nextStepCopy.route!, { state: { backgroundLocation: { pathname: '/overview', search: '', hash: '', state: null }, onboardingJourney: SHOPIFY_LOCATION_JOURNEY } });
    } else {
      navigate(nextStepCopy.route!);
    }
  };
  // D4 — one coach, on the existing CTA, for the step the saved state names.
  // Never beside the Ops Console's own coaching.
  const mapCoach = showSetupBanner && !needsShopifyLocation && activeStep?.key !== FIRST_ENTRY_COUNT_KEY && !isOpsConsoleOpen
    ? <MapSetupCoach /> : null;

    // Three-branch gate — see playbook §3.
  // OV-ENTRY-001: Growth/Scale users must NEVER see Core triage layout,
  // even while floor data is loading. A stable loading placeholder occupies
  // the map slot until zones are known.
  let mapContent: React.ReactNode | undefined;
  if (!hasMapAccess || (floorPlanning.isLoading && !hasPlacedFloor)) {
    // The plan or the floor is not known yet — a skeleton holds the map slot, the same on every plan.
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
        <Box sx={{ width: 140, height: 14, borderRadius: '4px', bgcolor: 'var(--rule)' }} />
        <Box sx={{ flex: 1, display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gridTemplateRows: 'repeat(3,1fr)', gap: '12px', mt: '8px' }}>
          {Array.from({ length: 12 }, (_, i) => (
            <Box key={i} sx={{ borderRadius: '10px', bgcolor: 'var(--rule)' }} />
          ))}
        </Box>
        <Typography sx={{ fontSize: 12, fontWeight: 300, color: 'var(--ink-3)' }}>
          {planError ? 'We couldn’t check your plan. Reload the page to see your map.' : isResolved && !hasMapAccess ? 'The map is not available for this account.' : 'Checking your floor…'}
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
            onClick={startNextStep}
            sx={{ display: 'inline-flex', alignItems: 'center', gap: '8px', px: '20px', py: '11px', fontSize: 13, fontWeight: 500, color: 'var(--accent-ink)', bgcolor: 'var(--accent)', borderRadius: '6px', cursor: 'pointer', mt: '6px', '&:hover': { bgcolor: 'var(--accent-hover)' } }}
          >
            {nextStepCopy.cta} →
          </Box>}
          {mapCoach}
          <Typography sx={{ fontSize: 12, fontWeight: 300, color: 'var(--ink-3)' }}>
            {nextStepCopy.hint}
          </Typography>
        </Box>
      </Box>
    );
  } else {
    // Consolidated map: one canonical canvas with everything on it.
    const mapSources = [
      { label: 'Floor', name: 'floor map', data: floorPlanning.data, failed: floorPlanning.isError, retry: floorPlanning.refetch },
      ...(hasLiveWork ? [{ label: 'Activity', name: 'warehouse activity', data: liveActivityQuery.data, failed: liveActivityQuery.isError, retry: liveActivityQuery.refetch }] : []),
      ...(hasLiveWork ? [{ label: 'Problems', name: 'open problems', data: problemCenter.data, failed: problemCenter.isError, retry: problemCenter.refetch }] : []),
      { label: 'Stock', name: 'stock levels', data: occupancyQuery.data, failed: occupancyQuery.isError, retry: occupancyQuery.refetch },
      ...(hasLiveWork ? [{ label: 'Order pool', name: 'orders', data: orderPool.data, failed: orderPool.isError, retry: orderPool.refetch }] : []),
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
        {/* UX-C05–C06, VC20: one stable map toolbar with the summary and product search. The layers are in the legend. */}
        <Box role="toolbar" aria-label="Map tools" data-toolbar-height="44" sx={{
          display: 'flex', alignItems: 'center', gap: 1, minHeight: 44, height: { sm: 44 }, flexWrap: { xs: 'wrap', sm: 'nowrap' },
          px: 1.5, py: { xs: 0.75, sm: 0 }, borderBottom: '0.5px solid var(--rule)',
        }}>
          {/* The Shopify location's name is not stored yet, so the header does not claim one. */}
          <Typography component="h2" sx={{ fontSize: 14, fontWeight: 600, color: 'var(--ink)', flexShrink: 0 }}>Warehouse</Typography>
          {/* UX-C10/C11: plain and short. MAP-01 V12, VC19: it stands in the toolbar and keeps its height whatever it says, so a
              search, a stock summary or another layer never moves or resizes the map. */}
          <Box data-map-strip="" tabIndex={0} role="group" aria-label="Map summary" sx={{
            display: 'flex', flexWrap: 'wrap', alignContent: 'center', columnGap: 1.5, height: 32, '@media (max-width:599.95px)': { height: 62 }, minWidth: { xs: 0, sm: 124 }, flex: { xs: '1 0 100%', sm: '1 1 0' }, order: { xs: 3, sm: 0 }, overflowY: 'auto', scrollbarWidth: 'none',
            '& > .MuiTypography-root': { fontSize: 12, lineHeight: '15px', color: 'var(--ink-2)' }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '-2px' },
          }}>
            {stockSearchSummary && (
              <Typography role="status" aria-label="Product search result" sx={{ '&&&': { fontWeight: 500, color: 'var(--ink)' } }}>
                {describeProductMatches(stockSearchSummary)}
              </Typography>
            )}
            {stock.unknownStandaloneLocations === null
              ? occupancyQuery.isError && <Typography role="status">Stock · Unavailable</Typography>
              : ([['not counted', stock.uncountedStandaloneLocations], ['without a stock record', stock.unknownStandaloneLocations - stock.uncountedStandaloneLocations]] as const)
                .filter(([, count]) => count > 0).map(([words, count]) => (
                  <Typography key={words} role="status">
                    {`${count} ${count === 1 ? 'location' : 'locations'} ${words}`}
                    {occupancyQuery.isError ? ' · last loaded' : ''}
                  </Typography>
                ))}
            {layers.progress && unlocatedStow != null && unlocatedStow.tasks > 0 && (
              <Typography>
                {`${unlocatedStow.units} ${unlocatedStow.units === 1 ? 'unit' : 'units'} to stow, no location`}
                {mayOpenOperations && <>{' · '}<Box component="button" type="button" onClick={() => navigate(stowRoute(unlocatedStow.stow_task_id))}
                  sx={{ font: 'inherit', fontWeight: 600, p: 0, border: 0, bgcolor: 'transparent', color: 'var(--accent-text)', cursor: 'pointer', '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '-1px' } }}>Open stow</Box></>}
              </Typography>
            )}
            {/* Only work that is there: batches are in the footer, shipped orders on their station. */}
            {layers.progress && operationsSummary && <Typography role="status">{operationsSummary}</Typography>}
            {hasLiveWork && layers.action && problemCenter.data != null && problemTaskTotal > 0 && (
              <Typography>
                {[`${problemTaskTotal} open ${problemTaskTotal === 1 ? 'problem' : 'problems'}`, problemSummary.mapped > 0 && `${problemSummary.mapped} on map`,
                  problemSummary.elsewhere > 0 && `${problemSummary.elsewhere} elsewhere`, problemSummary.unlocated > 0 && `${problemSummary.unlocated} location unknown`].filter(Boolean).join(' · ')}
                {problemCenter.isError ? ' · last loaded' : ''}
              </Typography>
            )}
          </Box>
          <MapFilterMenu label={activeFilters ? `Filter · ${activeFilters}` : 'Filter'} locations={zones}
            stock={{ focus: stockFocus, available: occupancyQuery.data?.inventoryInspection != null, onChange: setStockFocus }}
            zoneFilters={zoneFilters} onZoneFiltersChange={setZoneFilters}
            showFloor={showFloor} onShowFloorChange={setShowFloor} showBins={showBins} onShowBinsChange={setShowBins}
            mapLayers={layerControls}
            offer={teaserVisible ? {
              label: 'Live activity',
              plan: requiredTier ? requiredTier[0].toUpperCase() + requiredTier.slice(1) : 'Higher plan',
              note: user?.role === 'owner' ? 'Work, problems and orders, live on this map. See plans' : 'Contact your shop owner to change the plan.',
              onOpen: user?.role === 'owner' ? upgradeLiveMap : undefined,
            } : undefined}
            clearLabel="Clear filters" clearDisabled={activeFilters === 0}
            onClear={() => { setLayers({ stock: true, action: true, progress: true }); setStockFocus(null); setZoneFilters(new Set(ALL_ZONE_TYPES)); setShowFloor(true); setShowBins(true); }} />
          <Box sx={{ display: 'flex', flex: { xs: '1 1 130px', sm: '0 1 240px' }, minWidth: { xs: 130, sm: 160 }, maxWidth: 300 }}>
            <ProductSearchField
              placeholder="Find product or SKU"
              value={productQuery}
              onChange={setProductQuery}
              suggestions={productSuggestions(occupancyQuery.data?.inventoryInspection, productQuery, new Set(mapSearchLocationCodes(zones)))}
              onSelectSuggestion={(variantId) => productInspection.inspectVariant(variantId)}
            />
          </Box>
          {compact && <Box ref={setCameraSlot} data-map-camera-slot="" sx={{ '&:empty': { display: 'none' } }} />}
        </Box>
        <Box sx={{ flex: 1, minHeight: 360, minWidth: 0 }}>
          <IsometricCanvas
            cameraHost={compact ? cameraSlot : null}
            zones={zones}
            onInspectProduct={(variantId) => productInspection.inspectVariant(variantId)}
            filteredCodes={visibleCodes}
            focusedBins={stockFocusCodes(stockFocus, zones, occupancyQuery.data?.inventoryInspection)}
            showFloor={showFloor}
            showBins={showBins}
            stockByLocation={inventory.stock}
            hideStock={!layers.stock}
            workStateByLocation={workStateByLocation}
            newWorkCodes={hasLiveWork ? newWorkCodes : undefined}
            livePulses={hasLiveWork}
            legend={mapLegend}
            legendPlacement="top"
            labelsShown={labelsShown}
            occupancyPresentation="neutral"
            inspectableLocationCodes={inspectableCodes}
            problemByLocation={hasLiveWork && layers.action ? problemByLocation : undefined}
            problemTaskTotal={hasLiveWork && layers.action ? problemTaskTotal : undefined}
            unlocatedProblemTaskTotal={hasLiveWork && layers.action ? unlocatedProblemTaskTotal : undefined}
            operationalStateByLocation={overviewOperationalStateByLocation}
            operationalPresentationByLocation={overviewOperationalPresentationByLocation}
            selectedLocationCode={selectedLocationCode}
            searchMatchCodes={stockSearchSummary?.markedCodes ?? linkedCodes}
            onPinnedClose={closeMapInspection}
            detailsInCorner
            onSelect={(locationCode) => {
              setLocationsOpen(null);
              setMapInspection(locationCode ? { kind: 'location', id: locationCode } : null);
            }}
            showLegend={false}
            enableHoverFocus
            contextualNames
            locationPulseByCode={hoverPulseByCode}
            constrainedNavigation
            autoFit
            fitPhysicalFloorFirst
            // No station space is held: the camera fits the physical warehouse alone, whatever the counts say.
            reservedStations={NO_STATIONS}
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
          actions={canManageFloor ? [{ label: 'Locations & labels', onClick: () => setLocationsOpen([]) }] : []}
          onEditFloorMap={canManageFloor ? () => navigate(editRoute) : undefined}
          status={chips.length > 0 || (liveActivity != null && activeBatches.length > 0) ? (
            <>
              <OverviewMapChips chips={chips} selectedId={selectedStationId} onClose={closeMapInspection}
                onSelect={(stationId) => selectStation(stationId === selectedStationId ? null : stationId)}
                panel={selectedStationId === 'blocked' ? <OverviewBlockedOrders orders={blockedOrders.orders} onOpenOrderFlow={() => navigate(stationRoute('blocked'))} onOpenProblemCenter={() => navigate('/warehouse/problem-center')} />
              : selectedStationId === 'pool' ? <OverviewReadyOrders orders={orderPool.data?.orders ?? []} onOpenOrderFlow={() => navigate(stationRoute('pool'))} />
              : selectedStationId === 'staged' && hasCancelledPickups ? <OverviewCancelledPickups total={cancelledPickups!.total} partlyDeparted={liveActivity?.cancelledPartlyDeparted ?? 0} orders={cancelledPickups!.orders} onOpenOutbound={(state) => navigate(`/orders/outbound?state=${state}&period=all`)} /> : openChip ? (
                  <Box sx={{ p: 1.5, border: '1px solid var(--rule-2)', borderRadius: '10px', bgcolor: 'var(--surface)' }}>
                    <Typography sx={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink)' }}>{openChip.notice ?? openChip.label}</Typography>
                    <Box component="button" type="button" onClick={() => navigate(stationRoute(openChip.id))}
                      sx={{ font: 'inherit', fontSize: 12, fontWeight: 600, p: 0, mt: 0.5, minHeight: 32, border: 0, bgcolor: 'transparent', color: 'var(--accent-text)', cursor: 'pointer' }}>
                      {openChip.id === 'blocked' || openChip.id === 'pool' ? 'Open order flow →' : 'Open outbound →'}
                    </Box>
                  </Box>
                ) : null} />
              {liveActivity != null && activeBatches.length > 0 && <>
              <Box sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: 'var(--confirm-ink)', flexShrink: 0 }} />
              <Typography sx={{ fontSize: 12, fontWeight: 500, color: 'var(--ink)' }}>
                {pickingBatches.length > 0 && `${pickingBatches.length} picking`}
                {pickingBatches.length > 0 && packingBatches.length > 0 && ' · '}
                {packingBatches.length > 0 && `${packingBatches.length} packing`}
              </Typography>
              {pickProgress !== null && (
                <Typography sx={{ fontSize: 12, fontWeight: 300, color: 'var(--ink-3)' }}>
                  {`— ${pickProgress.picked} of ${pickProgress.total} units picked`}
                </Typography>
              )}
              </>}
            </>
            ) : null}
        />
      </Box>
    );
  }

  if (overviewModules.isPending) return null;
  // The order summary is one source among several: without it the map stays and the Pulse says what is missing.
  const overviewProps = mapOverviewFt2Props(overviewModules.data ?? { orders: null, products: null, customers: null, pulse: null }, trust.data ?? null);

  // OV-V1: Operations Pulse composition — canonical structured sources only.
  // Commercial values come from Overview's own pulse read model (latest
  // operational snapshot + current Fulfillment SLA); live floor values reuse
  // the totals already derived above. Never Morning Brief copy, never
  // eligible_order_count / order-pool blocked_count / active_batch_count /
  // stowPressure.pending_count. A figure stands only with its availability: a 0 beside 'unavailable' is no zero.
  const structuredPulse = overviewModules.data?.pulse;
  const summaryState: PulseAvailability = overviewModules.refused ? 'denied' : structuredPulse == null ? 'unavailable' : overviewModules.isError ? 'stale' : 'ready';
  // The server sends 0 orders with no value at all when the shop has no order snapshot yet.
  const hasOrderSnapshot = structuredPulse != null && [structuredPulse.blockedRevenue, structuredPulse.inventoryBlockedRevenue, structuredPulse.atRiskRevenue, structuredPulse.topBlockingType].some(value => value != null);
  /** What the summary says about one figure: a figure it leaves out is unavailable, whatever the others are. */
  const summaryFigure = (figure: number | null | undefined, present = true): PulseAvailability => summaryState === 'denied' || (present && figure != null) ? summaryState : 'unavailable';
  const liveState = (query: { data?: unknown; isError?: boolean; refused?: boolean }, complete = true): PulseAvailability => !isResolved ? (planError ? 'unavailable' : 'loading') : !hasLiveWork ? 'restricted'
    : query.refused ? 'denied' : query.data == null ? (query.isError ? 'unavailable' : 'loading') : !complete ? 'unavailable' : query.isError ? 'stale' : 'ready';
  const operationsPulse: OverviewOperationsPulse = {
    availability: {
      snapshot: summaryFigure(structuredPulse?.blockedOrderCount, hasOrderSnapshot),
      inventory: summaryFigure(structuredPulse?.inventoryWaitingCount, hasOrderSnapshot),
      sla: summaryFigure(structuredPulse?.pastSlaCount),
      orderPool: liveState(orderPool, orderPool.data?.summary?.ready_for_release_count != null),
      liveActivity: liveState(liveActivityQuery),
      inbound: liveState(liveActivityQuery, liveActivity?.receiveAtDock != null && liveActivity.stowPressure != null),
    },
    requiredPlan: planName,
    // A cutoff nobody has set is a setup row, not a sentence.
    carrierCutoff: liveActivity != null && liveActivity.carrierCutoff?.state !== 'unset' ? `Carrier cutoff ${cutoffText.replace(/^[NT]/, c => c.toLowerCase())}` : undefined,
    setup: [
      ...(timezoneMissing ? [{ state: 'required' as const, label: isOwnerOrAdmin ? 'Set shop timezone' : 'Shop timezone not set',
        to: isOwnerOrAdmin ? '/settings/localization' : undefined }] : []),
      ...(liveActivity?.carrierCutoff?.state === 'unset' ? [{ state: 'optional' as const, label: canSetCutoff ? 'Set carrier cutoff' : 'Carrier cutoff not set',
        to: canSetCutoff ? CARRIER_SETTINGS : undefined }] : []),
    ],
    orders: {
      readyCount: (hasLiveWork ? orderPool.data?.summary?.ready_for_release_count : undefined) ?? 0,
      blockedCount: structuredPulse?.blockedOrderCount ?? 0,
      blockedRevenue: structuredPulse?.blockedRevenue ?? 0,
      pastSlaCount: structuredPulse?.pastSlaCount ?? 0,
      pastSlaRevenue: structuredPulse?.pastSlaRevenue ?? 0,
    },
    fulfillment: {
      activeBatchCount: activeBatches.length,
      pickingBatchCount: pickingBatches.length,
      packingBatchCount: packingBatches.length,
      unitsToPack: liveActivity?.awaitingPackUnits == null || liveActivity.packingUnits == null ? undefined : awaitingPackCount + packQueueCount,
      ordersAwaitingCarrier: liveActivity?.packedNotShipped,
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
          contextPanel={compact ? undefined : contextPanel || undefined}
          // Settings open over the overview, as they do from the map.
          onNavigate={(deepLink) => deepLink.startsWith('/settings/')
            ? navigate(deepLink, { state: { backgroundLocation: { pathname: '/overview', search: '', hash: '', state: null } } }) : navigate(deepLink)}
          onRefreshBrief={() => { void morningBrief.refreshMorningBrief(); }}
          isRefreshingBrief={morningBrief.isRefreshingBrief}
        />

        {/* A phone has no room beside the map: the same context opens over it and closes with Escape, its button or a tap beside it. */}
        {compact && !printOpen && contextPanel && (
          <Drawer open anchor="bottom" onClose={closeMapInspection}
            slotProps={{ paper: { role: 'dialog', 'aria-modal': true, 'aria-label': `Location ${selectedLocationCode}`,
              sx: { height: 'min(78dvh, 640px)', borderRadius: '14px 14px 0 0', bgcolor: 'var(--surface)', backgroundImage: 'none' } } }}>
            {contextPanel}
          </Drawer>
        )}

        {printOpen && (
          <Suspense fallback={null}>
            <OverviewLocations zones={zones} initialSelection={locationsOpen} bulk={isResolved && decide('warehouse.floor_advanced').allowed} onClose={() => setLocationsOpen(null)}
              onShowOnMap={selectLocation} onOpenEditor={(code) => navigate(editRouteFor(code))} />
          </Suspense>
        )}

        {/* L1.2 RP-D07/OD-3: Overview's redundant global Export was retired;
            reports open from the persistent TopNav Reports launcher. */}
    </>
  );
}
