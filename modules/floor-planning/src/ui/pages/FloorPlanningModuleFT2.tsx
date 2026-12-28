// modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2.tsx
import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import {
  aggregateRackStock,
  formatLocationAddress,
  isAddressScannable,
  locationScanIdentity,
  classifyProductMatches,
  mapSearchLocationCodes,
  describeProductMatches,
  normalizeProductQuery,
  productSuggestions,
  describeDataRefresh,
  productDisplayName,
  variantMatchesProductQuery,
} from '@lasyncro/shared';
import { floorPlanningHoverPulses } from './floorPlanningStockPulses.js';
import {
  Box,
  Typography,
  Alert,
  Button,
  Divider,
  IconButton,
  Menu,
  MenuItem,
  Checkbox,
  ListItemText,
} from '@mui/material';
import { ArrowLeft, Check, ChevronDown, ListFilter, Pencil, Printer, ScrollText, X } from 'lucide-react';
import { ModuleErrorBoundary, ModuleLoadingSkeleton, ProductSearchField } from '@lasyncro/shared/ui';
import type {
  WarehouseLocation,
  BinOccupancy,
  LocationStockDetail,
  BinLogResponse,
  BinStats,
  WarehouseLocationType,
  WarehouseZone,
  LocationType
} from '@lasyncro/shared/ui';
import { PrintPreviewPanel } from '../components/PrintPreviewPanel.js';
import type { LabelFormat, PrintableLabel, PrintSubmitResult } from '../components/PrintPreviewPanel.js';
import { BinLogDrawer } from '../components/BinLogDrawer.js';
// FP-01: shared zone_type colour map, single source of truth with Canvas.
import { ZONE_COLORS, ZONE_STROKE } from '../components/CanvasEditor.js';
import { CanvasEditor } from '../components/CanvasEditor.js';
import { IsometricCanvas } from '../components/IsometricCanvas.js';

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
  /** Locations whose work has just arisen. */
  newWorkCodes?: ReadonlySet<string>;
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
  onDeleteZones?: (locationCodes: string[]) => Promise<{
    success: true;
    deleted: number;
  }>;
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
  onBatchPrintBarcodes?: (locationCodes: string[], formatId: string) => Promise<PrintSubmitResult>;
  /** Controlled workspace mode — the gate page syncs it to the URL. */
  mode?: FloorPlanningMode;
  onModeChange?: (mode: FloorPlanningMode) => void;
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
    // Location lifecycle — already accepted by useUpdateZone's UpdateZonePayload.
    active?: boolean;
  }) => Promise<void>;
  onUpdateZonePositions?: (positions: Array<{
    location_code: string;
    position_x: number;
    position_y: number;
  }>) => Promise<void>;
};

const TYPE_LABELS: Record<LocationType, string> = {
  warehouse: 'Warehouse',
  lane:      'Aisle',
  shelf:     'Shelf',
  bin:       'Bin',
};

// SHOP-REV-01m cycle 2: moved out of PrintPreviewPanel so callers supply
// their own list. Must match SHEET_FORMATS in warehouseLabelPdf.service.ts.
const LOCATION_LABEL_FORMATS: LabelFormat[] = [
  { id: 'avery-5160', label: 'Avery 5160 · 24/sheet',  labelsPerSheet: 24, columns: 3, labelWidthMm: 66,  labelHeightMm: 25,  paperSize: 'A4'  },
  { id: 'avery-5163', label: 'Avery 5163 · 10/sheet · large', labelsPerSheet: 10, columns: 2, labelWidthMm: 101, labelHeightMm: 51,  paperSize: 'A4'  },
  { id: 'zebra-4x6',  label: 'Zebra 4×6 thermal',      labelsPerSheet: 1,  columns: 1, labelWidthMm: 101, labelHeightMm: 152, paperSize: '4x6' },
  { id: 'dymo-1x2',   label: 'Dymo 1×2.125',           labelsPerSheet: 1,  columns: 1, labelWidthMm: 25,  labelHeightMm: 54,  paperSize: '1x2' },
];

/** The map's own vocabulary, as the shared map declares it. */
type MapStockState = 'stocked' | 'empty' | 'below';
type MapWorkState = 'action' | 'progress' | 'attention';
type MapLegendItem = { mark: MapWorkState | MapStockState | 'unknown'; label: string };
/** Work at one location: what it is, and the existing screen that does it. */
export type MapLocationWork = { state: MapWorkState; label: string; action?: { label: string; to: string } };

type OverlayId = 'stock' | 'stockout' | 'empty' | 'none';
const OVERLAYS: { id: OverlayId; label: string; hint: string }[] = [
  { id: 'stock',     label: 'Stock levels',    hint: 'Where stock is recorded, not how much.' },
  { id: 'stockout',  label: 'Low stock · 1–3 units', hint: 'Fixed on-hand threshold, not a forecast.' },
  { id: 'empty',     label: 'Empty bins',     hint: 'Confirmed zero on-hand units.' },
  { id: 'none',      label: 'Layout',         hint: 'Just the layout.' },
];

const ZONE_FILTERS = [
  { type: 'pick',       label: 'Pick zone'    },
  { type: 'pack',       label: 'Pack zone'    },
  { type: 'receive',    label: 'Receiving'    },
  { type: 'ship',       label: 'Shipping'     },
  { type: 'returns',    label: 'Returns'      },
  { type: 'problem',    label: 'Problem Bin'  },
  { type: 'quarantine', label: 'Quarantine'   },
  { type: 'kitting',    label: 'Materials'    },
  { type: 'storage',    label: 'Storage'      },
] as const;
const ALL_ZONE_TYPES: string[] = ZONE_FILTERS.map((z) => z.type);

// Restrained surface treatment shared by the spatial frame and the rail.
const FRAME_SX = {
  bgcolor: 'var(--surface)',
  border: '0.5px solid var(--rule-2)',
  borderRadius: '10px',
  minWidth: 0,
  minHeight: 0,
  overflow: 'hidden',
} as const;

const EYEBROW_SX = { fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--ink-4)' } as const;

function relativeAge(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const h = Math.floor(diff / 3600000);
  const d = Math.floor(diff / 86400000);
  return h < 24 ? `${h}h ago` : `${d}d ago`;
}

function FactGrid({ facts }: { facts: { k: string; v: string }[] }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5px', bgcolor: 'var(--rule)', border: '0.5px solid var(--rule)', borderRadius: '8px', overflow: 'hidden', flexShrink: 0 }}>
      {facts.map(({ k, v }) => (
        <Box key={k} sx={{ bgcolor: 'var(--surface)', px: 1.5, py: 1.25, display: 'flex', flexDirection: 'column', gap: 0.375 }}>
          <Typography sx={{ fontSize: 11, color: 'var(--ink-3)' }}>{k}</Typography>
          <Typography sx={{ fontSize: 16, fontWeight: 600, color: 'var(--ink)', fontVariantNumeric: 'tabular-nums' }}>{v}</Typography>
        </Box>
      ))}
    </Box>
  );
}

/**
 * Selected-location inspection rail. Facts are the ones current data supports:
 * structure from warehouse_locations, on-hand + contents from the occupancy
 * projection, pick stats from pick_scan_log. No capacity estimate is shown —
 * there is no capacity field to derive one from.
 */
function LocationRail({
  zone,
  code,
  address,
  rootCode,
  occupancy,
  inside,
  binStats,
  workloadIndicators = true,
  onClear,
  onPrintBarcode,
  onOpenLog,
  productQuery = null,
  onInspectProduct,
  productThumbnails,
  work,
  onOpenWork,
}: {
  work?: MapLocationWork;
  onOpenWork?: (to: string) => void;
  zone: WarehouseZone | undefined;
  code: string;
  /** MI-D08 — normalised product search; filters Contents to matching items. */
  productQuery?: string | null;
  onInspectProduct?: (variantId: string) => void;
  productThumbnails?: Readonly<Record<string, string | null | undefined>>;
  /** MI-D23 — full hierarchical address from the shared formatter. */
  address: string;
  rootCode: string | undefined;
  occupancy: LocationStockDetail | undefined;
  /** An aisle or area: what is recorded in the locations inside it. */
  inside?: { onHand: number | null; available: number | null; reserved: number | null; unknown: number; locations: { code: string; onHand: number | null }[]; variants: LocationStockDetail['variants'] };
  binStats: BinStats | undefined;
  workloadIndicators?: boolean;
  onClear: () => void;
  onPrintBarcode?: (locationCode: string) => Promise<Blob>;
  onOpenLog?: () => void;
}) {
  const [printing, setPrinting] = useState(false);
  // MI-D08 — the persistent selection is searchable: Contents follow the map's
  // product search, with an explicit way back to every item.
  const [showAllContents, setShowAllContents] = useState(false);
  useEffect(() => { setShowAllContents(false); }, [productQuery, code]);
  const allContents = inside?.variants ?? occupancy?.variants ?? [];
  const matchingContents = productQuery
    ? allContents.filter((v) => variantMatchesProductQuery(v, productQuery))
    : allContents;
  const contentsFiltered = productQuery != null && matchingContents.length > 0
    && matchingContents.length < allContents.length && !showAllContents;
  const shownContents = contentsFiltered ? matchingContents : allContents;
  const [printError, setPrintError] = useState<string | null>(null);
  const stats = binStats?.location_code === code ? binStats : undefined;
  const units = occupancy?.on_hand_quantity;

  // Single-location print — same path as the editor inspector
  // (usePrintBarcode owns QZ dispatch / browser fallback).
  async function handlePrint() {
    if (!onPrintBarcode || printing) return;
    setPrinting(true);
    setPrintError(null);
    try {
      await onPrintBarcode(code);
    } catch (err) {
      // MI-D24 — the server refuses a label that cannot carry the full address.
      const status = (err as { response?: { status?: number } })?.response?.status;
      setPrintError(status === 422
        ? 'This address does not fit the single label. Print it from Labels and choose a format that fits.'
        : 'Could not prepare the label. Please try again.');
    } finally {
      setPrinting(false);
    }
  }

  const facts = inside ? [
    { k: 'On hand', v: inside.onHand == null ? 'Unknown' : `${inside.onHand} unit${inside.onHand === 1 ? '' : 's'}` },
    { k: 'Available', v: inside.available == null ? 'Unknown' : String(inside.available) },
    { k: 'Reserved', v: inside.reserved == null ? 'Unknown' : String(inside.reserved) },
    { k: 'Locations', v: inside.locations.length ? `${inside.locations.length}${inside.unknown ? ` · ${inside.unknown} unknown` : ''}` : 'None assigned' },
  ] : [
    { k: 'On hand', v: units == null ? 'Unavailable' : `${units} unit${units === 1 ? '' : 's'}` },
    { k: 'Available', v: occupancy == null ? 'Unavailable' : String(occupancy.available_quantity) },
    { k: 'Reserved', v: occupancy == null ? 'Unavailable' : String(occupancy.reserved_quantity) },
    ...(workloadIndicators ? [
    { k: 'Picks · 7d', v: stats ? String(stats.picks_7d) : '—' },
    { k: 'Last pick', v: stats?.last_pick_at ? relativeAge(stats.last_pick_at) : '—' },
    { k: 'Reorder in', v: stats && stats.reorder_in_days !== null ? `${stats.reorder_in_days}d` : '—' },
    ] : []),
  ];
  const zoneType = zone?.zone_type ?? null;
  // MI-D24/D25 — show the scannable identity separately whenever the display
  // address is not itself one of this location's identities.
  const scanIdentity = locationScanIdentity({ location_code: code, barcode: zone?.barcode ?? null });
  const addressScannable = isAddressScannable(address, { location_code: code, barcode: zone?.barcode ?? null });

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <Box sx={{ p: '18px 18px 0', display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minHeight: 0, overflowY: 'auto' }}>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, flexShrink: 0 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
            <Typography sx={{ fontSize: 11.5, color: 'var(--ink-3)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {rootCode || 'Warehouse'}
            </Typography>
            <IconButton size="small" aria-label="Clear selection" onClick={onClear} sx={{ width: 24, height: 24, color: 'var(--ink-3)' }}>
              <X size={14} />
            </IconButton>
          </Box>
          <Typography data-testid="location-rail-address" sx={{ fontSize: 21, fontWeight: 600, letterSpacing: '-0.015em', lineHeight: 1.15, color: 'var(--ink)', wordBreak: 'break-all' }}>
            {address}
          </Typography>
          {!addressScannable && (
            <Typography data-testid="location-rail-scan-identity" sx={{ fontSize: 11.5, color: 'var(--ink-3)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', wordBreak: 'break-all' }}>
              Scan {scanIdentity}
            </Typography>
          )}
          <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap' }}>
            {zone && (
              <Box component="span" sx={{ height: 22, display: 'inline-flex', alignItems: 'center', px: 1, borderRadius: '6px', border: '0.5px solid var(--rule-2)', fontSize: 11.5, color: 'var(--ink-2)' }}>
                {TYPE_LABELS[zone.type] ?? zone.type}
              </Box>
            )}
            {zoneType && (
              <Box component="span" sx={{ height: 22, display: 'inline-flex', alignItems: 'center', gap: 0.75, px: 1, borderRadius: '6px', bgcolor: 'var(--bg-2)', fontSize: 11.5, fontWeight: 500, color: 'var(--ink)', textTransform: 'capitalize' }}>
                <Box component="span" sx={{ width: 7, height: 7, borderRadius: '2px', bgcolor: ZONE_COLORS[zoneType] ?? 'var(--ink-4)', border: `1px solid ${ZONE_STROKE[zoneType] ?? 'var(--ink-4)'}` }} />
                {zoneType}
              </Box>
            )}
            {zone && !zone.active && (
              <Box component="span" sx={{ height: 22, display: 'inline-flex', alignItems: 'center', px: 1, borderRadius: '6px', border: '0.5px solid var(--rule-2)', fontSize: 11.5, color: 'var(--ink-4)' }}>
                Inactive
              </Box>
            )}
          </Box>
        </Box>

        {work && (
          <Box role="group" aria-label="Work at this location" sx={{ flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
            <Typography sx={{ fontSize: 12.5, fontWeight: 500, color: work.state === 'attention' ? 'var(--critical-ink)' : 'var(--ink)' }}>{work.label}</Typography>
            {work.action && onOpenWork && (
              <Button size="small" onClick={() => onOpenWork(work.action!.to)} sx={{ minWidth: 0, p: 0, fontSize: 12.5, fontWeight: 600, textTransform: 'none', color: 'var(--accent-text)' }}>{work.action.label}</Button>
            )}
          </Box>
        )}

        <FactGrid facts={facts} />

        {inside && inside.locations.length > 0 && (
          <Box sx={{ flexShrink: 0 }}>
            <Typography sx={{ ...EYEBROW_SX, mb: 1 }}>Locations inside</Typography>
            <Box component="ul" aria-label="Locations inside" sx={{ m: 0, p: 0, listStyle: 'none' }}>
              {inside.locations.map((l) => (
                <Box component="li" key={l.code} sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, py: 0.75, borderBottom: '0.5px solid var(--rule)' }}>
                  <Typography component="span" sx={{ fontSize: 12.5, color: 'var(--ink)', minWidth: 0, overflowWrap: 'anywhere' }}>{l.code}</Typography>
                  <Typography component="span" sx={{ fontSize: 12.5, flexShrink: 0, fontVariantNumeric: 'tabular-nums', color: l.onHand == null ? 'var(--ink-3)' : l.onHand < 0 ? 'var(--critical-ink)' : 'var(--ink-2)' }}>{l.onHand ?? 'Unknown'}</Typography>
                </Box>
              ))}
            </Box>
          </Box>
        )}

        {(!inside || allContents.length > 0) && <Box sx={{ flexShrink: 0 }}>
          <Typography sx={{ ...EYEBROW_SX, mb: 1 }}>Contents</Typography>
          {productQuery != null && allContents.length > 0 && (
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, mb: 0.5 }}>
              <Typography sx={{ fontSize: 11.5, color: 'var(--ink-3)' }}>
                {matchingContents.length === 0
                  ? 'No items here match the product search'
                  : `${matchingContents.length} of ${allContents.length} items match`}
              </Typography>
              {matchingContents.length > 0 && matchingContents.length < allContents.length && (
                <Button size="small" onClick={() => setShowAllContents((v) => !v)}
                  aria-label={showAllContents ? 'Show matching items' : 'Show all items'}
                  sx={{ minWidth: 0, p: '0 4px', fontSize: 11.5, textTransform: 'none' }}>
                  {showAllContents ? 'Show matches' : 'Show all'}
                </Button>
              )}
            </Box>
          )}
          {shownContents.length ? (
            <Box component="ul" aria-label="Contents" sx={{ m: 0, p: 0, listStyle: 'none' }}>
            {shownContents.map((v) => {
              // UX-C14 — one anchored match list: thumbnail where available,
              // product, variant/SKU and the local quantity; an exact variant
              // opens the canonical product inspection (UX-C15).
              const thumb = productThumbnails?.[v.lasyncro_variant_id];
              const body = (<>
                <Box sx={{ width: 32, height: 32, flexShrink: 0, borderRadius: '6px', overflow: 'hidden', bgcolor: 'var(--bg-2)', border: '0.5px solid var(--rule)' }}>
                  {thumb && <Box component="img" src={thumb} alt="" sx={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />}
                </Box>
                <Box sx={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                  {/* MI-D09 — product · variant name; the actual SKU, labelled. */}
                  <Typography sx={{ fontSize: 12.5, fontWeight: 500, color: 'var(--ink)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {productDisplayName(v)}
                  </Typography>
                  {v.sku && <Typography sx={{ fontSize: 11, color: 'var(--ink-3)' }}>{`SKU ${v.sku}`}</Typography>}
                </Box>
                <Box sx={{ textAlign: 'right', flexShrink: 0 }}>
                  <Typography sx={{ fontSize: 13, fontWeight: 600, color: v.on_hand_quantity < 0 ? 'var(--critical-ink)' : 'var(--ink-2)', fontVariantNumeric: 'tabular-nums' }}>{v.on_hand_quantity}</Typography>
                  {v.reserved_quantity > 0 && (
                    <Typography sx={{ fontSize: 11, color: 'var(--ink-3)', whiteSpace: 'nowrap' }}>{`${v.reserved_quantity} reserved`}</Typography>
                  )}
                </Box>
              </>);
              const rowSx = { display: 'flex', alignItems: 'center', gap: 1, py: 0.75, width: '100%' } as const;
              return (
                <Box component="li" key={v.lasyncro_variant_id} sx={{ borderBottom: '0.5px solid var(--rule)' }}>
                  {onInspectProduct ? (
                    <Box component="button" type="button" onClick={() => onInspectProduct(v.lasyncro_variant_id)}
                      sx={{ ...rowSx, font: 'inherit', color: 'inherit', bgcolor: 'transparent', border: 'none', px: 0, cursor: 'pointer', borderRadius: '6px',
                        '&:hover': { bgcolor: 'var(--bg-2)' }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '1px' } }}>
                      {body}
                    </Box>
                  ) : <Box sx={rowSx}>{body}</Box>}
                </Box>
              );
            })}
            </Box>
          ) : (
            <Typography sx={{ fontSize: 12.5, color: 'var(--ink-3)' }}>{occupancy == null ? 'Occupancy information is unavailable.' : units != null && units < 0 ? 'Negative inventory is recorded here.' : 'Nothing stored here right now.'}</Typography>
          )}
        </Box>}

        <Typography sx={{ fontSize: 11.5, color: 'var(--ink-3)', flexShrink: 0, pb: 0.5 }}>
          Label last printed: {zone?.last_printed_at
            ? new Date(zone.last_printed_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
            : 'never'}
        </Typography>
      </Box>

      <Box sx={{ p: '14px 18px 18px', display: 'flex', flexDirection: 'column', gap: 1, flexShrink: 0 }}>
        {printError && (
          <Typography sx={{ fontSize: 11.5, color: 'var(--critical-ink)' }}>{printError}</Typography>
        )}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, '& > button': { flex: '1 0 auto' } }}>
          <Button
            variant="outlined"
            size="small"
            startIcon={<Printer size={14} />}
            disabled={!onPrintBarcode || printing}
            onClick={() => void handlePrint()}
            sx={{ height: 34, textTransform: 'none', fontSize: 12.5, fontWeight: 500, color: 'var(--ink)', borderColor: 'var(--rule-2)', borderRadius: '7px', whiteSpace: 'nowrap' }}
          >
            {printing ? 'Printing…' : 'Print location label'}
          </Button>
          {onOpenLog && <Button
            variant="contained"
            size="small"
            disableElevation
            startIcon={<ScrollText size={14} />}
            onClick={onOpenLog}
            sx={{ height: 34, textTransform: 'none', fontSize: 12.5, fontWeight: 600, bgcolor: 'var(--ink)', color: 'var(--bg)', borderRadius: '7px', whiteSpace: 'nowrap', '&:hover': { bgcolor: 'var(--ink)', opacity: 0.88 } }}
          >
            See logs
          </Button>}
        </Box>
      </Box>
    </Box>
  );
}

/** No selection: floor orientation + batch location-label printing. */
function FloorRail({
  rootCode,
  facts,
  labels,
  onBatchPrintBarcodes,
  onCheckLabelFormats,
}: {
  rootCode: string | undefined;
  facts: { k: string; v: string }[];
  labels: PrintableLabel[];
  onBatchPrintBarcodes?: (locationCodes: string[], formatId: string) => Promise<PrintSubmitResult>;
  onCheckLabelFormats?: (locationCodes: string[]) => Promise<Record<string, string[]>>;
}) {
  const [labelsOpen, setLabelsOpen] = useState(false);

  if (labelsOpen) {
    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
        <Box sx={{ p: '14px 18px 12px', display: 'flex', flexDirection: 'column', gap: 1, borderBottom: '0.5px solid var(--rule)' }}>
          <Button
            size="small"
            startIcon={<ArrowLeft size={14} />}
            onClick={() => setLabelsOpen(false)}
            sx={{ alignSelf: 'flex-start', textTransform: 'none', fontSize: 12, color: 'var(--ink-3)', px: 0.75, minWidth: 0 }}
          >
            Floor
          </Button>
          <Typography sx={{ fontSize: 15, fontWeight: 600, color: 'var(--ink)' }}>Location labels</Typography>
        </Box>
        <Box sx={{ flex: 1, minHeight: 0, overflowY: 'auto', p: '14px 18px 18px' }}>
          <PrintPreviewPanel
            items={labels}
            formats={LOCATION_LABEL_FORMATS}
            defaultFormatId="avery-5160"
            emptyMessage="No active locations"
            onBatchPrint={onBatchPrintBarcodes}
            onCheckFormats={onCheckLabelFormats}
          />
        </Box>
      </Box>
    );
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <Box sx={{ p: 2.25, display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minHeight: 0, overflowY: 'auto' }}>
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
          disabled={labels.length === 0}
          onClick={() => setLabelsOpen(true)}
          sx={{ minHeight: 34, height: 'auto', py: 0.75, textTransform: 'none', fontSize: 12.5, fontWeight: 500, color: 'var(--ink)', borderColor: 'var(--rule-2)', borderRadius: '7px', whiteSpace: 'normal', overflowWrap: 'anywhere', flexShrink: 0 }}
        >
          Labels for {labels.length} location{labels.length === 1 ? '' : 's'}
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
          <Typography component="h1" sx={{ fontSize: compact ? 15 : 19, fontWeight: 600, letterSpacing: '-0.015em', lineHeight: 1.2, whiteSpace: 'nowrap', color: 'var(--ink)' }}>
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
  newWorkCodes,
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
  onDuplicateZones,
  onPrintBarcode,
  minimumMappingReady,
  firstLocationGuidance,
  onUpdateZone,
  onUpdateZonePositions,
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
  const [filterAnchor, setFilterAnchor] = useState<HTMLElement | null>(null);
  // Layer visibility — wired to IsometricCanvas layers.
  const [showFloor, setShowFloor] = useState(true);
  const [showBins,  setShowBins]  = useState(true);
  const [logOpen, setLogOpen]     = useState(false);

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

  const overlayFocusedBins = useMemo(() => {
    if (inventoryInspection == null) return undefined;
    if (overlay === 'empty' || overlay === 'stockout') {
      return locations.filter(location => {
        if (location.type !== 'bin') return false;
        const quantity = inventoryInspection[location.location_code]?.on_hand_quantity;
        return quantity != null && (overlay === 'empty' ? quantity === 0 : quantity > 0 && quantity <= 3);
      }).map(location => location.location_code);
    }
    return undefined;
  }, [overlay, locations, inventoryInspection]);

  const filteredCodes = useMemo(() => new Set(
    // Filter by zone_type — matches the zone filter menu (pick/pack/receive etc.)
    // Falls back to showing location if zone_type is null (unclassified locations)
    locations
      .filter(l => l.zone_type == null || zoneFilters.has(l.zone_type))
      .map(l => l.location_code),
  ), [locations, zoneFilters]);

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

  // Every active physical location is printable; the warehouse root is passive.
  // location_code is the symbol, `barcode` is an override. Scoped to shown zones.
  // SHOP-REVIEW-BARCODE-PRINT-05 §10: order the preview by the same key the
  // print endpoint sorts on (httpBatchPrintBarcodes → ORDER BY location_code).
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

  // An aisle or area without stock of its own shows the recorded stock of the locations inside it.
  const selectedArea = useMemo(() => {
    const zone = zones.find((z) => z.location_code === selectedBin);
    if (!zone || !inventoryInspection) return undefined;
    // A rack with addressable levels holds its stock on them, also when it has a record of its own.
    if (zone.type === 'bin' ? !zones.some((z) => z.parent_location_code === zone.location_code) : (zone.type !== 'lane' && zone.type !== 'shelf') || inventoryInspection[zone.location_code]) return undefined;
    const sum = aggregateRackStock(zone.location_code, zones, inventoryInspection);
    const codes = [...sum.recordedCodes, ...sum.unknownCodes].filter((code) => code !== zone.location_code);
    // Every product recorded inside, each once, with its units summed.
    const products = new Map<string, LocationStockDetail['variants'][number]>();
    for (const code of sum.recordedCodes) for (const v of inventoryInspection[code].variants) {
      const known = products.get(v.lasyncro_variant_id);
      products.set(v.lasyncro_variant_id, known ? { ...known, on_hand_quantity: known.on_hand_quantity + v.on_hand_quantity,
        available_quantity: known.available_quantity + v.available_quantity, reserved_quantity: known.reserved_quantity + v.reserved_quantity } : v);
    }
    return {
      onHand: sum.on_hand_quantity, available: sum.available_quantity, reserved: sum.reserved_quantity, unknown: sum.unknownCodes.filter((code) => code !== zone.location_code).length, variants: [...products.values()],
      locations: codes.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((code) => ({ code, onHand: inventoryInspection[code]?.on_hand_quantity ?? null })),
    };
  }, [zones, inventoryInspection, selectedBin]);
  // The Layout view is about the floor itself; every other view shows what is recorded and what a location needs.
  const mapStates = overlay === 'none' ? {} : { stockByLocation, workStateByLocation, newWorkCodes, legend: mapLegend };
  // Aisles and areas answer to the pointer like every other location.
  const inspectableCodes = useMemo(() => new Set(zones.filter((z) => z.type !== 'warehouse').map((z) => z.location_code)), [zones]);

  const byCode = new Map(zones.map((z) => [z.location_code, z]));
  const locationLabels: PrintableLabel[] = zones
    .filter((z) => z.type !== 'warehouse' && z.active && (z.zone_type == null || zoneFilters.has(z.zone_type)))
    .slice()
    .sort((a, b) => (a.location_code < b.location_code ? -1 : a.location_code > b.location_code ? 1 : 0))
    .map((z) => {
      // Package 2 closure — preview mirrors the PDF label authority
      // (warehouseLabelText): full address caption, existing identity encoded.
      const caption = formatLocationAddress(z.location_code, byCode);
      const code = locationScanIdentity(z);
      return { id: z.location_code, code, caption, scanLine: isAddressScannable(caption, z) ? null : `SCAN ${code}` };
    });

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
              onClick={() => { if (!editingBlocked) changeMode('inspect'); }}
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
              initialSelection={selectedBin}
              onSelectionChange={rememberEditorSelection}
              firstLocationGuidance={firstLocationGuidance}
              minimumMappingReady={minimumMappingReady}
              advancedEditing={advancedEditing}
              onUpdateZone={onUpdateZone}
              onUpdateZonePositions={onUpdateZonePositions}
              onDeleteZone={onDeleteZone}
              onDeleteZones={onDeleteZones}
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
    <Box sx={{ p: { xs: 2, md: '16px 24px 20px' }, height: '100%', boxSizing: 'border-box', minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', gap: 1.5, bgcolor: 'var(--bg)' }}>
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
        flex: 1, minHeight: 0, overflow: 'hidden',
        display: 'grid',
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'minmax(0, 1fr) 264px', xl: 'minmax(0, 1fr) 312px' },
        gridTemplateRows: { xs: 'minmax(0, 3fr) minmax(0, 2fr)', lg: 'minmax(0, 1fr)' },
        gap: 1.5,
      }}>
        <Box component="section" aria-label="Floor map" sx={{ ...FRAME_SX, display: 'flex', flexDirection: 'column', position: 'relative' }}>
          {/* Compact overlay + filter bar — kept off the canvas corners the
              shared IsometricCanvas already uses for its own furniture. */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', px: 1.5, py: 1, borderBottom: '0.5px solid var(--rule)', flexShrink: 0 }}>
            <Box role="group" aria-label="Map overlay" sx={{ display: 'flex', p: '3px', gap: '2px', bgcolor: 'var(--bg-2)', borderRadius: '8px' }}>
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
            <Button
              size="small"
              variant="outlined"
              startIcon={<ListFilter size={14} />}
              endIcon={<ChevronDown size={14} />}
              onClick={(e) => setFilterAnchor(e.currentTarget)}
              aria-haspopup="menu"
              sx={{ height: 32, textTransform: 'none', fontSize: 12, fontWeight: 500, color: 'var(--ink)', borderColor: 'var(--rule-2)', borderRadius: '8px', whiteSpace: 'nowrap' }}
            >
              {filterLabel}
            </Button>
            <Menu
              anchorEl={filterAnchor}
              open={filterAnchor != null}
              onClose={() => setFilterAnchor(null)}
              slotProps={{ paper: { sx: { width: 232, borderRadius: '10px', border: '0.5px solid var(--rule-2)' } } }}
            >
              {ZONE_FILTERS.map(({ type, label }) => {
                const count = locations.filter(l => l.zone_type === type).length;
                return (
                  <MenuItem
                    key={type}
                    dense
                    onClick={() => setZoneFilters(prev => {
                      const next = new Set(prev);
                      next.has(type) ? next.delete(type) : next.add(type);
                      return next;
                    })}
                  >
                    <Checkbox size="small" checked={zoneFilters.has(type)} sx={{ p: 0.25, mr: 1 }} />
                    <Box sx={{ width: 8, height: 8, borderRadius: '2px', mr: 1, bgcolor: ZONE_COLORS[type] ?? 'var(--ink-4)', border: `1px solid ${ZONE_STROKE[type] ?? 'var(--ink-4)'}` }} />
                    <ListItemText slotProps={{ primary: { sx: { fontSize: 12.5 } } }}>{label}</ListItemText>
                    <Typography sx={{ fontSize: 11.5, color: 'var(--ink-3)', fontVariantNumeric: 'tabular-nums' }}>{count}</Typography>
                  </MenuItem>
                );
              })}
              <Divider />
              <Typography sx={{ ...EYEBROW_SX, px: 2, pt: 0.5, pb: 0.5 }}>Layers</Typography>
              <MenuItem dense onClick={() => setShowFloor(p => !p)}>
                <Checkbox size="small" checked={showFloor} sx={{ p: 0.25, mr: 1 }} />
                <ListItemText slotProps={{ primary: { sx: { fontSize: 12.5 } } }}>Floor &amp; grid</ListItemText>
              </MenuItem>
              <MenuItem dense onClick={() => setShowBins(p => !p)}>
                <Checkbox size="small" checked={showBins} sx={{ p: 0.25, mr: 1 }} />
                <ListItemText slotProps={{ primary: { sx: { fontSize: 12.5 } } }}>Bins</ListItemText>
              </MenuItem>
              <Divider />
              <MenuItem dense disabled={filtersAll} onClick={() => setZoneFilters(new Set(ALL_ZONE_TYPES))}>
                <ListItemText slotProps={{ primary: { sx: { fontSize: 12, fontWeight: 500 } } }}>Show all zones</ListItemText>
              </MenuItem>
            </Menu>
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
          <Box sx={{ flex: 1, minHeight: 0, position: 'relative' }}>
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
            <Box component="aside" aria-label={selectedBin ? `Location ${selectedBin}` : 'Floor summary'} sx={{ ...FRAME_SX, height: '100%' }}>
              {selectedBin ? (
                <LocationRail
                  key={selectedBin}
                  code={selectedBin}
                  address={formatLocationAddress(selectedBin, locations)}
                  zone={zones.find((z) => z.location_code === selectedBin)}
                  rootCode={rootCode}
                  occupancy={inventoryInspection?.[selectedBin]}
                  inside={selectedArea}
                  binStats={binStats}
                  workloadIndicators={workloadIndicators}
                  onClear={clearSelection}
                  onPrintBarcode={onPrintBarcode}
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
                  labels={locationLabels}
                  onBatchPrintBarcodes={onBatchPrintBarcodes}
                  onCheckLabelFormats={onCheckLabelFormats}
                />
              )}
            </Box>
          )}
        </Box>
      </Box>

      {isError && (
        <Alert severity="error">Failed to load floor planning data. Please refresh.</Alert>
      )}
    </Box>
  );
}

export default function FloorPlanningModuleFT2(props: FloorPlanningPageProps) {
  return <ModuleErrorBoundary moduleName="floor-planning"><FloorPlanningModuleFT2Inner {...props} /></ModuleErrorBoundary>;
}
