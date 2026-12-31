// modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2.tsx
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import {
  formatLocationAddress,
  classifyProductMatches,
  mapSearchLocationCodes,
  describeProductMatches,
  normalizeProductQuery,
  productSuggestions,
  describeDataRefresh,
} from '@lasyncro/shared';
import { floorPlanningHoverPulses } from './floorPlanningStockPulses.js';
import {
  Box,
  Typography,
  Alert,
  Button,
  IconButton,
} from '@mui/material';
import useMediaQuery from '@mui/material/useMediaQuery';
import { Check, Pencil, Printer, X } from 'lucide-react';
import { ModuleErrorBoundary, ModuleLoadingSkeleton, ProductSearchField } from '@lasyncro/shared/ui';
import type {
  WarehouseLocation,
  BinOccupancy,
  LocationStockDetail,
  BinLogResponse,
  BinStats,
  WarehouseLocationType,
  WarehouseZone
} from '@lasyncro/shared/ui';
import type { PrintSubmitResult } from '../components/PrintPreviewPanel.js';
import { BinLogDrawer } from '../components/BinLogDrawer.js';
import { LocationRail, areaStock } from '../components/LocationInspector.js';
import type { MapLocationWork } from '../components/LocationInspector.js';
import { LocationsWorkspace } from '../components/LocationsWorkspace.js';
import { ALL_ZONE_TYPES, MapFilterMenu, stockFocusCodes, zoneFilteredCodes } from '../components/MapFilterMenu.js';
import { CanvasEditor } from '../components/CanvasEditor.js';
import { IsometricCanvas } from '../components/IsometricCanvas.js';
import { CARD_RADIUS, PAGE_FRAME, PAGE_TITLE } from '@lasyncro/shared/ui/pageFrame';

/**
 * FLOOR PLANNING MODULE — FT2 SURFACE
 * -------------------------------------
 * One canonical spatial workspace for the warehouse floor.
 *
 *   inspect (default) — shared IsometricCanvas + selected-location rail with
 *                       contextual location-label actions.
 *   edit              — the existing CanvasEditor authoring surface, entered
 *                       through an explicit "Edit layout" action.
 *
 * Product-barcode management is not owned here. Location labels (the
 * location_code symbol, or the merchant barcode override) remain printable
 * from the rail.
 *
 * All API data injected via props — module stays decoupled
 * from apps/frontend HTTP layer. Ops Console state is decided by the caller
 * and passed in as suppressLocationRail; this module reads no app state.
 *
 * Data model:
 *   warehouse_locations — location_code (the printed symbol), type,
 *   barcode (nullable merchant override — never system-generated)
 */

// WarehouseZone and LocationType moved to @lasyncro/shared/ui — re-exported for backwards compat.
export type { LocationType, WarehouseZone } from '@lasyncro/shared/ui';

export type ProductBarcode = {
  lasyncro_variant_id: string;
  sku: string | null;
  product_title: string;
  variant_title: string | null;
  /** Supplier EAN/UPC from Shopify — external namespace, migration 0027. */
  barcode: string | null;
  /** SHOP-REV-01g: laSyncro-minted LSP- identity. Independent of `barcode`;
   *  a product may legitimately carry both. Returned by httpGetLayout since
   *  01i but missing from this type until 01m cycle 3. */
  lasyncro_barcode: string | null;
};

export type FloorPlanningData = {
  zones: WarehouseZone[];
  // Payload field retained; product-barcode UI is no longer owned by Floor Planning.
  product_barcodes: ProductBarcode[];
} | null;

export type FloorPlanningMode = 'inspect' | 'edit';

export type FloorPlanningPageProps = {
  minimumMappingReady?: boolean | null;
  /** MAP-02 11.16: the page remembers per person that the first-location spotlight was dismissed. */
  firstLocationGuidance?: { dismissed: boolean; onDismiss: () => void };
  data: FloorPlanningData;
  isLoading: boolean;
  isError: boolean;
  onRefresh: () => void;
  /** Grid data — loaded separately for fast layout paint */
  gridLocations?: WarehouseLocation[];
  gridOccupancy?: Record<string, BinOccupancy>;
  inventoryInspection?: Record<string, LocationStockDetail>;
  isGridLoading?: boolean;
  gridUnavailable?: boolean;
  onRetryGrid?: () => void;
  stockStatus?: 'loading' | 'error' | 'ready';
  onRetryStock?: () => void;
  /** UX-C15 — open the canonical product inspection for an exact variant. */
  onInspectProduct?: (variantId: string) => void;
  /** UX-C14 — optional thumbnail URL per variant id. */
  productThumbnails?: Readonly<Record<string, string | null | undefined>>;
  /** MAP-01 — what is recorded at each location, what it needs, and the work behind it. The page owns the sources. */
  stockByLocation?: Readonly<Record<string, MapStockState>>;
  workStateByLocation?: Readonly<Record<string, MapWorkState>>;
  workByLocation?: Readonly<Record<string, MapLocationWork>>;
  mapLegend?: readonly MapLegendItem[];
  onOpenWork?: (to: string) => void;
  binLog?: BinLogResponse;
  isBinLogLoading?: boolean;
  onBinLogOpen?: (locationCode: string) => void;
  /** PLAN-ACCESS-01: false hides Multiply, group editing and bin history. */
  advancedEditing?: boolean;
  binStats?: BinStats;
  /** False when the plan has no workload indicators: their rows are left out, not shown as unknown. */
  workloadIndicators?: boolean;
  onBinSelect?: (locationCode: string) => void;
  variantFocusBins?: string[];
  /** MI-D21 — Global Search Location result: inspect this exact location.
   *  A new `seq` re-selects even when the code is unchanged. */
  inspectLocationRequest?: { code: string; seq: number } | null;
  /** Configuration stays disabled until structural-parent Stow protection is certified. */
  allowChildPositionConfiguration?: boolean;
  /** Package 4 — optional addressable rack-level assignment in the 2D editor. */
  allowRackLevelAssignment?: boolean;
  onCreateZone?: (payload: { location_code: string; type: WarehouseLocationType; parent_location_code?: string; zone_type?: string; barcode?: string; rack_level?: number }) => Promise<void>;
  onDeleteZone?: (locationCode: string) => Promise<void>;
  onDeleteZones?: (locationCodes: string[], moveChildrenTo?: string) => Promise<{
    success: true;
    deleted: number;
  }>;
  /** Several locations at once, all or none (Core and above). */
  onSetZonesActive?: (locationCodes: string[], active: boolean) => Promise<void>;
  onDuplicateZones?: (payload: {
    location_codes: string[];
    offset?: { x: number; y: number };
    offsets?: Array<{ x: number; y: number }>;
    location_code?: string;
  }) => Promise<{
    success: true;
    created: Array<{
      source_location_code: string;
      location_code: string;
    }>;
  }>;
  // FP-16 follow-up: FP-15 changed usePrintBarcode's mutationFn to resolve
  // the fetched label Blob (responseType: 'blob') instead of void — the
  // interface here was never updated to match, causing TS2322 in
  // FloorPlanningPage. onSuccess in usePrintBarcode already handles opening
  // the blob, so callers don't need to touch it, but the type must reflect
  // what mutateAsync actually resolves to.
  onPrintBarcode?: (locationCode: string) => Promise<Blob>;
  // SHOP-REVIEW-BARCODE-PRINT-05: the caller runs the HTTP call + optional QZ
  // dispatch and returns a discriminated PrintSubmitResult. The label preview
  // renders the outcome (QZ dispatched / durable browser PDF / empty / error);
  // it never opens a browser tab itself.
  /** MI-D24 — server label-format compatibility for the selected location labels. */
  onCheckLabelFormats?: (locationCodes: string[]) => Promise<Record<string, string[]>>;
  /** One label on its own format, with the outcome shown in the window. */
  onPrintLabel?: (locationCode: string) => Promise<PrintSubmitResult>;
  onBatchPrintBarcodes?: (locationCodes: string[], formatId: string) => Promise<PrintSubmitResult>;
  /** Controlled workspace mode — the gate page syncs it to the URL. */
  mode?: FloorPlanningMode;
  /** Leaving the editor with one location selected also names it. */
  onModeChange?: (mode: FloorPlanningMode, selectedCode?: string) => void;
  /** Caller-decided (shared Ops Console): withdraws the location rail content
   *  while the spatial workspace stays mounted and stable. */
  suppressLocationRail?: boolean;
  onUpdateZone?: (locationCode: string, payload: {
    position_x?: number | null;
    position_y?: number | null;
    width?: number | null;
    depth?: number | null;
    orientation?: number;
    rack_levels?: number | null;
    zone_type?: string | null;
    dock_face?: 'north' | 'south' | 'east' | 'west' | 'none' | null;
    access_front_m?: number | null;
    access_rear_m?: number | null;
    // Location lifecycle — already accepted by useUpdateZone's UpdateZonePayload.
    active?: boolean;
    /** Another operational parent: it changes the address. */
    parent_location_code?: string;
  }) => Promise<void>;
  onUpdateZonePositions?: (positions: Array<{
    location_code: string;
    position_x: number;
    position_y: number;
  }>) => Promise<void>;
  /** MAP-05 S3: what racks and stations move with on the plan. It never changes their identity. */
  onUpdateLayoutGroup?: (locationCodes: string[], state: 'inherited' | 'grouped' | 'independent', aisleCode?: string) => Promise<void>;
};

export type { MapLocationWork } from '../components/LocationInspector.js';
/** The map's own vocabulary, as the shared map declares it. */
type MapStockState = 'stocked' | 'empty' | 'below';
type MapWorkState = 'action' | 'progress' | 'attention';
type MapLegendItem = { mark: MapWorkState | MapStockState | 'unknown'; label: string };
type OverlayId = 'stock' | 'stockout' | 'empty' | 'none';
const OVERLAYS: { id: OverlayId; label: string; hint: string }[] = [
  { id: 'stock',     label: 'Stock levels',    hint: 'Where stock is recorded, not how much.' },
  { id: 'stockout',  label: 'Low stock · 1–3 units', hint: 'Fixed on-hand threshold, not a forecast.' },
  { id: 'empty',     label: 'Empty bins',     hint: 'Confirmed zero on-hand units.' },
  { id: 'none',      label: 'Layout',         hint: 'Just the layout.' },
];

// Restrained surface treatment shared by the spatial frame and the rail.
const FRAME_SX = {
  bgcolor: 'var(--surface)',
  border: '0.5px solid var(--rule-2)',
  borderRadius: CARD_RADIUS,
  minWidth: 0,
  minHeight: { lg: 0 },
  overflow: 'hidden',
} as const;

/** No selection: floor orientation and the way to every location and its label. */
function FloorRail({ rootCode, facts, onOpenLocations }: {
  rootCode: string | undefined;
  facts: { k: string; v: string }[];
  onOpenLocations: () => void;
}) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: { lg: '100%' }, minHeight: 0 }}>
      <Box sx={{ p: 2.25, display: 'flex', flexDirection: 'column', gap: 2, flex: { lg: 1 }, minHeight: { lg: 0 }, overflowY: { lg: 'auto' } }}>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
          <Typography sx={{ fontSize: 11.5, color: 'var(--ink-3)' }}>Warehouse</Typography>
          <Typography sx={{ fontSize: 17, fontWeight: 600, color: 'var(--ink-2)' }}>{rootCode ?? 'Floor 1'}</Typography>
          <Typography sx={{ fontSize: 12.5, lineHeight: 1.55, color: 'var(--ink-3)' }}>
            Select a location on the map to inspect it.
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', flexDirection: 'column', borderTop: '0.5px solid var(--rule)' }}>
          {facts.map(({ k, v }) => (
            <Box key={k} sx={{ display: 'flex', justifyContent: 'space-between', py: 1.25, borderBottom: '0.5px solid var(--rule)' }}>
              <Typography sx={{ fontSize: 12.5, color: 'var(--ink-3)' }}>{k}</Typography>
              <Typography sx={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ink-2)', fontVariantNumeric: 'tabular-nums' }}>{v}</Typography>
            </Box>
          ))}
        </Box>
      </Box>
      <Box sx={{ p: '14px 18px 18px', flexShrink: 0 }}>
        <Button
          fullWidth
          variant="outlined"
          size="small"
          startIcon={<Printer size={14} />}
          onClick={onOpenLocations}
          sx={{ minHeight: 34, height: 'auto', py: 0.75, textTransform: 'none', fontSize: 12.5, fontWeight: 500, color: 'var(--ink)', borderColor: 'var(--rule-2)', borderRadius: '7px', whiteSpace: 'normal', overflowWrap: 'anywhere', flexShrink: 0 }}
        >
          Locations & labels
        </Button>
      </Box>
    </Box>
  );
}

function WorkspaceHeader({ title, badge, subline, actions, compact = false }: {
  /** One line, for a workspace that gives its height to the canvas. */
  compact?: boolean;
  title: string;
  badge?: string;
  subline: string;
  actions: ReactNode;
}) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, minHeight: compact ? 44 : 62, px: compact ? 1.5 : 0, flexShrink: 0, minWidth: 0 }}>
      <Box sx={{ display: 'flex', ...(compact ? { alignItems: 'center', gap: 1.5 } : { flexDirection: 'column', gap: 0.375 }), minWidth: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
          <Typography component="h1" sx={{ ...PAGE_TITLE, whiteSpace: 'nowrap' }}>
            {title}
          </Typography>
          {badge && (
            <Box component="span" sx={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--accent-text)', bgcolor: 'var(--accent-ghost)', border: '0.5px solid var(--accent-border)', px: 0.875, py: 0.25, borderRadius: '100px' }}>
              {badge}
            </Box>
          )}
        </Box>
        <Typography sx={{ fontSize: 12.5, color: 'var(--ink-3)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {subline}
        </Typography>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexShrink: 0 }}>{actions}</Box>
    </Box>
  );
}

function FloorPlanningModuleFT2Inner({
  data,
  isLoading,
  isError,
  gridLocations,
  gridOccupancy,
  inventoryInspection,
  isGridLoading,
  gridUnavailable,
  onRetryGrid,
  stockStatus,
  onRetryStock,
  onInspectProduct,
  productThumbnails,
  stockByLocation,
  workStateByLocation,
  workByLocation,
  mapLegend,
  onOpenWork,
  onRefresh,
  binLog,
  isBinLogLoading,
  onBinLogOpen,
  advancedEditing = true,
  binStats,
  workloadIndicators,
  onBinSelect,
  onCreateZone,
  allowChildPositionConfiguration = false,
  allowRackLevelAssignment = false,
  onDeleteZone,
  onDeleteZones,
  onSetZonesActive,
  onDuplicateZones,
  onPrintBarcode,
  minimumMappingReady,
  firstLocationGuidance,
  onUpdateZone,
  onUpdateZonePositions,
  onUpdateLayoutGroup,
  onPrintLabel,
  onBatchPrintBarcodes,
  onCheckLabelFormats,
  mode,
  onModeChange,
  suppressLocationRail = false,
  inspectLocationRequest = null,
  variantFocusBins,
}: FloorPlanningPageProps) {
  // UX-C09 — one plain-language map data notice (outdated / unavailable / updating).
  const hasStockData = gridOccupancy != null || inventoryInspection != null;
  const refreshNotice = describeDataRefresh([
    { name: 'the location list', state: gridUnavailable ? 'unavailable' : 'healthy' },
    { name: 'stock levels', state: stockStatus === 'loading' ? 'updating'
      : stockStatus === 'error' ? (hasStockData ? 'outdated' : 'unavailable') : 'healthy' },
  ]);
  const zones = data?.zones ?? [];
  const locations = gridLocations ?? zones;
  const [editingBlocked, setEditingBlocked] = useState(false);
  const [localMode, setLocalMode] = useState<FloorPlanningMode>(mode ?? 'inspect');
  const currentMode = mode ?? localMode;
  const changeMode = useCallback((next: FloorPlanningMode) => {
    setLocalMode(next);
    onModeChange?.(next);
  }, [onModeChange]);

  const [selectedBin, setSelectedBin] = useState<string | undefined>();
  const [overlay, setOverlay]         = useState<OverlayId>('stock');
  // MI-D08 — contextual product search (name, SKU or barcode) over the
  // exact-location inventory records already loaded for this map. The
  // product-location deep link (variantFocusBins) uses the same channel.
  const [productQuery, setProductQuery] = useState('');
  const normalizedProductQuery = normalizeProductQuery(productQuery);
  const deepLinkKey = (variantFocusBins ?? []).join('|');
  const [deepLinkDismissed, setDeepLinkDismissed] = useState(false);
  useEffect(() => { setDeepLinkDismissed(false); }, [deepLinkKey]);
  // MI-D08 closure — truthful semantics: stock, fully reserved, negative,
  // zero records (not marked) and unknown placed bins are distinguished.
  const productMatchSummary = useMemo(
    () => (normalizedProductQuery
      ? classifyProductMatches(inventoryInspection, normalizedProductQuery,
        mapSearchLocationCodes(zones))
      : null),
    [normalizedProductQuery, inventoryInspection, zones],
  );
  const productMatches = productMatchSummary?.markedCodes ?? null;
  const deepLinkMatches = useMemo(
    () => (!normalizedProductQuery && !deepLinkDismissed && deepLinkKey ? new Set(deepLinkKey.split('|')) : null),
    [normalizedProductQuery, deepLinkDismissed, deepLinkKey],
  );
  const searchMatchCodes = productMatches ?? deepLinkMatches ?? undefined;
  const clearProductSearch = () => { setProductQuery(''); setDeepLinkDismissed(true); };
  // Default to every supported operational zone so active locations never disappear silently.
  const [zoneFilters, setZoneFilters] = useState<Set<string>>(new Set(ALL_ZONE_TYPES));
  // Layer visibility — wired to IsometricCanvas layers.
  const [showFloor, setShowFloor] = useState(true);
  const [showBins,  setShowBins]  = useState(true);
  const [logOpen, setLogOpen]     = useState(false);
  const narrow = useMediaQuery('(max-width:1199.95px)');
  const [cameraSlot, setCameraSlot] = useState<HTMLDivElement | null>(null);

  // Only canonical records distinguish explicit zero, signed stock and unknown.
  const summaryCounts = useMemo(() => {
    const bins = locations.filter(location => location.type === 'bin');
    let atRisk = 0, empty = 0, unknown = 0;
    for (const location of bins) {
      const detail = inventoryInspection?.[location.location_code];
      if (detail == null) { unknown++; continue; }
      if (detail.on_hand_quantity === 0) empty++;
      else if (detail.on_hand_quantity > 0 && detail.on_hand_quantity <= 3) atRisk++;
    }
    return { atRisk, empty, unknown, total: bins.length,
      occupancyAvailable: inventoryInspection != null || gridOccupancy != null };
  }, [locations, inventoryInspection, gridOccupancy]);

  const overlayFocusedBins = useMemo(() => stockFocusCodes(overlay === 'empty' || overlay === 'stockout' ? overlay : null, locations, inventoryInspection),
    [overlay, locations, inventoryInspection]);

  const filteredCodes = useMemo(() => zoneFilteredCodes(locations, zoneFilters), [locations, zoneFilters]);

  const handleBinSelect = useCallback((lc: string) => {
    setSelectedBin((p) => {
      const next = p === lc ? undefined : lc;
      onBinSelect?.(next ?? '');
      return next;
    });
  }, [onBinSelect]);
  // MI-D21 — resolve against actual geometry, including delayed data.
  // Consume each successful request once without overriding later selections.
  const consumedInspection = useRef<{ code: string; seq: number } | null>(null);

  useEffect(() => {
    const request = inspectLocationRequest;
    if (!request) return;

    const consumed = consumedInspection.current;
    if (consumed?.code === request.code && consumed.seq === request.seq) return;

    const location = locations.find(l => l.location_code === request.code);
    if (!location) return;

    consumedInspection.current = request;

    const zoneType = location.zone_type;
    if (zoneType != null) {
      setZoneFilters(prev =>
        prev.has(zoneType) ? prev : new Set([...prev, zoneType])
      );
    }

    if (location.type === 'bin') setShowBins(true);
    else setShowFloor(true);

    setSelectedBin(request.code);
    onBinSelect?.(request.code);
  }, [inspectLocationRequest, locations, onBinSelect]);
  // 09.4: leaving Edit layout, by Done or by Back, returns with the editor's selection.
  const editorSelection = useRef<string[] | null>(null);
  const rememberEditorSelection = useCallback((codes: string[]) => { editorSelection.current = codes; }, []);
  useEffect(() => {
    if (currentMode === 'edit' || editorSelection.current === null) return;
    const next = editorSelection.current.length === 1 ? editorSelection.current[0] : undefined;
    editorSelection.current = null;
    setSelectedBin(next);
    onBinSelect?.(next ?? '');
  }, [currentMode, onBinSelect]);
  const finishEditing = () => {
    if (editingBlocked) return;
    const codes = editorSelection.current ?? (selectedBin ? [selectedBin] : []);
    setLocalMode('inspect');
    if (codes.length === 1) onModeChange?.('inspect', codes[0]); else onModeChange?.('inspect');
  };
  // 08.4: closing the tab warns only while something is not saved.
  useEffect(() => {
    if (currentMode !== 'edit' || !editingBlocked) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [currentMode, editingBlocked]);
  const clearSelection = useCallback(() => {
    setSelectedBin(undefined);
    setLogOpen(false);
    onBinSelect?.('');
  }, [onBinSelect]);

  const rootCode = zones.find((z) => z.type === 'warehouse')?.location_code;
  const bins     = locations.filter((l) => l.type === 'bin');
  const aisles = locations.filter(location => location.type === 'lane').length;
  const stocked = bins.filter(bin => (inventoryInspection?.[bin.location_code]?.on_hand_quantity ?? 0) > 0).length;
  // A whole-warehouse stock count needs canonical knowledge for every bin.
  // Legacy positive-only occupancy remains useful for visualisation, not proof of zero.
  const verifiedStockCountAvailable = inventoryInspection != null &&
    bins.every(bin => inventoryInspection[bin.location_code] != null);
  const subLine  = bins.length > 0
    ? `${bins.length} bin${bins.length !== 1 ? 's' : ''} across ${aisles} aisle${aisles !== 1 ? 's' : ''} · ${verifiedStockCountAvailable ? `${stocked} bin${stocked !== 1 ? 's' : ''} with stock` : 'Verified stock count unavailable'}`
    : 'No bins configured yet — use Edit layout to map your warehouse.';

  // MI-D10 — compact hover previews; the selected location is the rail's.
  const hoverPulses = useMemo(
    () => {
      const pulses = floorPlanningHoverPulses(zones, inventoryInspection, { selectedCode: selectedBin ?? null, query: normalizedProductQuery });
      for (const [code, work] of Object.entries(workByLocation ?? {})) if (pulses[code] && overlay !== 'none') {
        pulses[code] = { ...pulses[code], rows: [...pulses[code].rows, { label: work.state === 'attention' ? 'Problem' : 'Work here', value: work.label, ...(work.state === 'attention' ? { tone: 'critical' as const } : {}) }] };
      }
      return pulses;
    },
    [zones, inventoryInspection, selectedBin, normalizedProductQuery, workByLocation, overlay],
  );

  const selectedArea = useMemo(() => areaStock(selectedBin, zones, inventoryInspection), [zones, inventoryInspection, selectedBin]);
  // The Layout view is about the floor itself; every other view shows what is recorded and what a location needs.
  const mapStates = overlay === 'none' ? {} : { stockByLocation, workStateByLocation, legend: mapLegend };
  // Aisles and areas answer to the pointer like every other location.
  const inspectableCodes = useMemo(() => new Set(zones.filter((z) => z.type !== 'warehouse').map((z) => z.location_code)), [zones]);

  // The Locations & labels window, with the locations it opens with; null while closed. Closing it leaves the map as it was.
  const [locationsOpen, setLocationsOpen] = useState<string[] | null>(null);
  const openEditorAt = (code?: string) => { setLocationsOpen(null); setSelectedBin(code); onBinSelect?.(code ?? ''); changeMode('edit'); };

  const floorFacts = [
    { k: 'Locations',       v: String(zones.filter((z) => z.type !== 'warehouse').length) },
    { k: 'Bins',            v: String(bins.length) },
    { k: 'Bins with stock', v: verifiedStockCountAvailable ? String(stocked) : 'Unavailable' },
    { k: 'Low on stock',    v: verifiedStockCountAvailable ? String(summaryCounts.atRisk) : 'Unavailable' },
  ];

  const filtersAll = zoneFilters.size === ALL_ZONE_TYPES.length;
  const filterLabel = filtersAll ? 'All zones' : `${zoneFilters.size} of ${ALL_ZONE_TYPES.length} zones`;

  if (currentMode === 'edit') {
    return (
      <Box sx={{ height: '100%', boxSizing: 'border-box', minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', bgcolor: 'var(--bg)' }}>
        <WorkspaceHeader compact
          title="Edit layout"
          badge="2D plan"
          subline="Map where you keep stock and the work areas your warehouse uses."
          actions={
            <Button
              variant="contained"
              disableElevation
              startIcon={<Check size={14} />}
              disabled={editingBlocked}
              title={editingBlocked ? 'Save or revert your changes first' : undefined}
              onClick={finishEditing}
              sx={{ height: 28, textTransform: 'none', fontSize: 13, fontWeight: 600, borderRadius: '6px', bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent-hover)' } }}
            >
              Done editing
            </Button>
          }
        />
        {isLoading && <ModuleLoadingSkeleton />}
        {isError && (
          <Alert severity="error">Failed to load floor planning data. Please refresh.</Alert>
        )}
        {!isLoading && !isError && (
          <Box sx={{ flex: 1, minHeight: 0, minWidth: 0, display: 'flex', overflow: 'hidden' }}>
            <CanvasEditor
              onEditingBlockedChange={setEditingBlocked}
              allowChildPositionConfiguration={allowChildPositionConfiguration}
              allowRackLevelAssignment={allowRackLevelAssignment}
              zones={zones}
              initialSelection={selectedBin ?? (consumedInspection.current ? undefined : inspectLocationRequest?.code)}
              onSelectionChange={rememberEditorSelection}
              firstLocationGuidance={firstLocationGuidance}
              minimumMappingReady={minimumMappingReady}
              advancedEditing={advancedEditing}
              onUpdateZone={onUpdateZone}
              onUpdateZonePositions={onUpdateZonePositions}
              onUpdateLayoutGroup={onUpdateLayoutGroup}
              onDeleteZone={onDeleteZone}
              onDeleteZones={onDeleteZones}
              onSetZonesActive={onSetZonesActive}
              onDuplicateZones={onDuplicateZones}
              onCreateZone={onCreateZone}
              onPrintBarcode={onPrintBarcode}
            />
          </Box>
        )}
      </Box>
    );
  }

  return (
    <Box sx={{ ...PAGE_FRAME, height: { lg: '100%' }, boxSizing: 'border-box', minHeight: { lg: 0 }, overflow: { lg: 'hidden' }, display: 'flex', flexDirection: 'column', gap: 1.5, bgcolor: 'var(--bg)' }}>
      <WorkspaceHeader
        title="Floor planning"
        subline={subLine}
        actions={
          <Button
            variant="outlined"
            startIcon={<Pencil size={14} />}
            onClick={() => changeMode('edit')}
            sx={{ height: 32, textTransform: 'none', fontSize: 13, fontWeight: 600, borderRadius: '7px', color: 'var(--ink)', borderColor: 'var(--rule-2)', bgcolor: 'var(--surface)', '&:hover': { bgcolor: 'var(--bg-2)', borderColor: 'var(--rule-2)' } }}
          >
            Edit layout
          </Button>
        }
      />

      {/* Primary spatial workspace + location rail. The primary track keeps
          its position whether or not the rail is withdrawn, so opening the
          Ops Console never resizes or remounts the canvas. Suppression
          withdraws rail content only; the tracks stay allocated at every
          breakpoint, including the constrained stack below lg. */}
      <Box sx={{
        flex: { lg: 1 }, minHeight: { lg: 0 }, overflow: { lg: 'hidden' },
        display: 'grid',
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) 264px', xl: 'minmax(0, 1fr) 312px' },
        gridTemplateRows: { lg: 'minmax(0, 1fr)' },
        gap: 1.5,
      }}>
        <Box component="section" aria-label="Floor map" sx={{ ...FRAME_SX, display: 'flex', flexDirection: 'column', position: 'relative' }}>
          {/* Compact overlay + filter bar — kept off the canvas corners the
              shared IsometricCanvas already uses for its own furniture. */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', px: 1.5, py: 1, borderBottom: '0.5px solid var(--rule)', flexShrink: 0 }}>
            <Box role="group" aria-label="Map overlay" sx={{ display: 'flex', flexWrap: 'wrap', minWidth: 0, p: '3px', gap: '2px', bgcolor: 'var(--bg-2)', borderRadius: '8px' }}>
              {OVERLAYS.map((o) => (
                <Box
                  key={o.id}
                  component="button"
                  type="button"
                  title={o.hint}
                  aria-pressed={overlay === o.id}
                  onClick={() => setOverlay(o.id)}
                  sx={{
                    height: 26, px: 1.25, border: 0, borderRadius: '6px', cursor: 'pointer', whiteSpace: 'nowrap',
                    fontFamily: 'inherit', fontSize: 12,
                    fontWeight: overlay === o.id ? 600 : 500,
                    bgcolor: overlay === o.id ? 'var(--surface)' : 'transparent',
                    color: overlay === o.id ? 'var(--ink)' : 'var(--ink-3)',
                    boxShadow: overlay === o.id ? '0 0 0 0.5px var(--rule-2)' : 'none',
                    '&:hover': { color: 'var(--ink)' },
                  }}
                >
                  {o.label}
                </Box>
              ))}
            </Box>
            {/* UX-C12 — the shared map product search (same field as Overview). */}
            <ProductSearchField
              value={productQuery}
              onChange={setProductQuery}
              suggestions={productSuggestions(inventoryInspection, productQuery, new Set(mapSearchLocationCodes(zones)))}
              onSelectSuggestion={onInspectProduct}
              trailing={(productQuery !== '' || deepLinkMatches) ? (
                <IconButton size="small" aria-label="Clear product search" onClick={clearProductSearch} sx={{ width: 22, height: 22, color: 'var(--ink-3)' }}>
                  <X size={12} />
                </IconButton>
              ) : undefined}
            />
            <MapFilterMenu label={filterLabel} locations={locations} zoneFilters={zoneFilters} onZoneFiltersChange={setZoneFilters}
              showFloor={showFloor} onShowFloorChange={setShowFloor} showBins={showBins} onShowBinsChange={setShowBins}
              clearLabel="Show all zones" clearDisabled={filtersAll} onClear={() => setZoneFilters(new Set(ALL_ZONE_TYPES))} />
            {narrow && <Box ref={setCameraSlot} data-map-camera-slot="" sx={{ '&:empty': { display: 'none' } }} />}
          </Box>

          <Box sx={{ px: 1.5, py: 0.75, borderBottom: '0.5px solid var(--rule)', flexShrink: 0 }}>
            {/* MAP-01 V12: one line of fixed height, so a search or another overlay never resizes the map; longer text
                scrolls sideways inside it. */}
            <Box data-map-strip="" tabIndex={0} role="group" aria-label="Map summary" sx={{
              display: 'flex', alignItems: 'center', gap: 2, height: 20, overflowX: 'auto', overflowY: 'hidden', scrollbarWidth: 'none',
              '& > *': { flexShrink: 0, whiteSpace: 'nowrap' }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '-1px' },
            }}>
            {(normalizedProductQuery || deepLinkMatches) && (
              <Typography role="status" aria-label="Product search result" sx={{ fontSize: 12, fontWeight: 500, color: 'var(--ink)' }}>
                {productMatchSummary
                  ? describeProductMatches(productMatchSummary)
                  /* The deep link comes from the available-stock lookup (available > 0):
                     say so, so it never contradicts a full-record search. */
                  : `${deepLinkMatches!.size} location${deepLinkMatches!.size === 1 ? '' : 's'} with available stock for the linked product · reserved, zero and negative records are not included — search the product to see them`}
              </Typography>
            )}
            {/* UX-C11 — one short line; the chip labels carry the rest. */}
            {overlay !== 'none' && overlay !== 'stock' && (
              <Typography sx={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                {overlay === 'stockout' ? 'Not a forecast.' : 'Confirmed zero only · unknown is not empty.'}
              </Typography>
            )}
            </Box>
            <Typography sx={{ fontSize: 11, color: 'var(--ink-3)' }}>
              Counts include filtered and unplaced locations.
            </Typography>
            {/* UX-C09: one plain-language notice; one Refresh retries failed sources only. */}
            {refreshNotice && (
              <Box role="status" aria-label="Map data" sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 32 }}>
                <Typography sx={{ flex: 1, minWidth: 0, fontSize: 12, color: 'var(--ink-2)' }}>{refreshNotice.message}</Typography>
                {refreshNotice.refreshable.length > 0 && (onRetryGrid || onRetryStock) && (
                  <Button size="small" onClick={() => {
                    if (gridUnavailable) onRetryGrid?.();
                    if (stockStatus === 'error') onRetryStock?.();
                  }}>Refresh</Button>
                )}
              </Box>
            )}
          </Box>
          <Box data-floor-map-canvas="" sx={{ height: { xs: 420, lg: 'auto' }, flex: { lg: 1 }, minHeight: { lg: 0 }, position: 'relative' }}>
            {isGridLoading ? <ModuleLoadingSkeleton /> : (
              /* Isometric 2.5D view (read-only). 2D editing lives in Edit layout. */
              <IsometricCanvas
                zones={zones}
                /* Package 4 closure — the module owns selection, so a Global Search
                   handoff (including an addressable rack level) is shown on the map. */
                selectedLocationCode={selectedBin ?? null}
                onSelect={(code) => {
                  if (code) handleBinSelect(code);
                  else if (selectedBin) handleBinSelect(selectedBin);
                }}
                filteredCodes={filteredCodes}
                /* Low stock and empty bins are filters: everything else steps back. */
                focusedBins={overlayFocusedBins}
                /* MI-D08/MI-D11 — search matches: own marker channel. */
                searchMatchCodes={searchMatchCodes}
                /* MI-D10 — compact, ephemeral hover previews. */
                enableHoverFocus
                contextualNames
                constrainedNavigation
                inspectableLocationCodes={inspectableCodes}
                locationPulseByCode={hoverPulses}
                showFloor={showFloor}
                showBins={showBins}
                onUnplacedZonesClick={() => changeMode('edit')}
                {...mapStates}
                showLegend={false}
                summaryCounts={summaryCounts}
                onRefresh={onRefresh}
                cameraHost={narrow ? cameraSlot : null}
              />
            )}
            {/* Bin log drawer — slides in from right when "See logs" clicked.
                Withdrawn with the rail while the Ops Console owns attention. */}
            <BinLogDrawer
              locationCode={selectedBin ?? ''}
              events={binLog?.events ?? []}
              isLoading={isBinLogLoading ?? false}
              open={advancedEditing && logOpen && !suppressLocationRail}
              onClose={() => setLogOpen(false)}
            />
          </Box>
        </Box>

        <Box
          data-location-rail-suppressed={suppressLocationRail ? 'true' : 'false'}
          sx={{ minWidth: 0, minHeight: 0, display: suppressLocationRail ? { xs: 'none', lg: 'block' } : 'block' }}
        >
          {!suppressLocationRail && (
            <Box component="aside" aria-label={selectedBin ? `Location ${selectedBin}` : 'Floor summary'} sx={{ ...FRAME_SX, height: { lg: '100%' } }}>
              {selectedBin ? (
                <LocationRail
                  key={selectedBin}
                  code={selectedBin}
                  address={formatLocationAddress(selectedBin, locations)}
                  zone={zones.find((z) => z.location_code === selectedBin)}
                  occupancy={inventoryInspection?.[selectedBin]}
                  absentStock={inventoryInspection ? 'No stock record' : 'Unavailable'}
                  inside={selectedArea}
                  binStats={binStats}
                  workloadIndicators={workloadIndicators}
                  onClear={clearSelection}
                  onPrintBarcode={onPrintLabel && onBatchPrintBarcodes ? (code) => setLocationsOpen([code]) : onPrintBarcode}
                  onOpenLog={advancedEditing ? () => { onBinLogOpen?.(selectedBin); setLogOpen(true); } : undefined}
                  productQuery={normalizedProductQuery}
                  onInspectProduct={onInspectProduct}
                  productThumbnails={productThumbnails}
                  work={workByLocation?.[selectedBin]}
                  onOpenWork={onOpenWork}
                />
              ) : (
                <FloorRail
                  rootCode={rootCode}
                  facts={floorFacts}
                  onOpenLocations={() => setLocationsOpen([])}
                />
              )}
            </Box>
          )}
        </Box>
      </Box>

      {isError && (
        <Alert severity="error">Failed to load floor planning data. Please refresh.</Alert>
      )}
      {locationsOpen && (
        <LocationsWorkspace zones={zones} initialSelection={locationsOpen} onClose={() => setLocationsOpen(null)}
          onPrintSingle={onPrintLabel ?? ((code) => onBatchPrintBarcodes!([code], 'avery-5163'))} onBatchPrintBarcodes={onBatchPrintBarcodes!} onCheckLabelFormats={onCheckLabelFormats}
          onUpdateZone={onUpdateZone} onDeleteZone={onDeleteZone} onSetZonesActive={onSetZonesActive} onDeleteZones={onDeleteZones}
          onShowOnMap={(code) => { setLocationsOpen(null); setSelectedBin(code); onBinSelect?.(code); }} onOpenEditor={openEditorAt} />
      )}
    </Box>
  );
}

export default function FloorPlanningModuleFT2(props: FloorPlanningPageProps) {
  return <ModuleErrorBoundary moduleName="floor-planning"><FloorPlanningModuleFT2Inner {...props} /></ModuleErrorBoundary>;
}
