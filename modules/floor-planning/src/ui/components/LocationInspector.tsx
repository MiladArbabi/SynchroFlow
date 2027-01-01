// modules/floor-planning/src/ui/components/LocationInspector.tsx
//
// The inspection of one location, used by Floor Planning and by the Overview map (UNIFIED-MAP-01).
import { useEffect, useState } from 'react';
import { Box, Button, IconButton, Typography } from '@mui/material';
import { Printer, ScrollText, X } from 'lucide-react';
import { aggregateRackStock, locationLabelState, productDisplayName, variantMatchesProductQuery } from '@lasyncro/shared';
import { MetricGrid } from '@lasyncro/shared/ui';
import type { BinStats, LocationStockDetail, LocationType, WarehouseZone } from '@lasyncro/shared/ui';
import { ZONE_COLORS, ZONE_STROKE } from './zoneColors.js';

type MapWorkState = 'action' | 'progress' | 'attention';
/** Work at one location: what it is, and the existing screen that does it. */
export type MapLocationWork = { state: MapWorkState; label: string; action?: { label: string; to: string } };

/** What is recorded in the locations inside an aisle, area or rack with levels. */
export type AreaStock = { onHand: number | null; available: number | null; reserved: number | null; unknown: number; locations: { code: string; onHand: number | null }[]; variants: LocationStockDetail['variants'] };

/** An aisle, area or rack shows the recorded stock of the locations inside it, together with any of its own. */
export function areaStock(code: string | null | undefined, zones: readonly WarehouseZone[], inventoryInspection: Record<string, LocationStockDetail> | undefined): AreaStock | undefined {
  const zone = zones.find((z) => z.location_code === code);
  if (!zone || !inventoryInspection) return undefined;
  // A rack with addressable levels holds its stock on them, also when it has a record of its own.
  // UNIFIED-MAP-01: so does an aisle or shelf; showing only its own record would hide the stock, or a shortage, inside it.
  const hasLocations = zones.some((z) => z.parent_location_code === zone.location_code);
  if (zone.type === 'warehouse' || (!hasLocations && (zone.type === 'bin' || inventoryInspection[zone.location_code]))) return undefined;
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
}

const TYPE_LABELS: Record<LocationType, string> = {
  warehouse: 'Warehouse',
  lane:      'Aisle',
  shelf:     'Shelf',
  bin:       'Bin',
};

export const EYEBROW_SX = { fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--ink-4)' } as const;

function relativeAge(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const h = Math.floor(diff / 3600000);
  const d = Math.floor(diff / 86400000);
  return h < 24 ? `${h}h ago` : `${d}d ago`;
}

const UNKNOWN_VALUES = new Set(['Unavailable', 'Loading…', 'No stock record', 'Not counted', 'None assigned', 'None recorded', 'No estimate']);
/** Why a location shows no quantity; the page that loaded the stock knows which. */
export type AbsentStock = 'Not counted' | 'No stock record' | 'Loading…' | 'Unavailable';
const units_ = (n: number) => `${n} unit${n === 1 ? '' : 's'}`;

/** What is known about the label: which address it carries and when it was generated, not whether it was printed. */
function labelLine(zone: WarehouseZone | undefined, address: string): string {
  if (!zone?.last_printed_at) return 'Label: Not generated';
  const date = new Date(zone.last_printed_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  return locationLabelState(zone, address) === 'current' ? `Label: Current · generated ${date}` : `Label: Reprint · last generated ${date}`;
}

/**
 * Selected-location inspection rail. Facts are the ones current data supports:
 * structure from warehouse_locations, on-hand + contents from the occupancy
 * projection, pick stats from pick_scan_log. No capacity estimate is shown —
 * there is no capacity field to derive one from.
 */
export function LocationRail({
  zone,
  code,
  address,
  absentStock = 'Unavailable',
  lastLoaded = false,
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
  activity = [],
  onSelectLocation,
  placement,
}: {
  /** What to say about its place where the map beside it does not show the location as usual. */
  placement?: string;
  /** Work waiting here that has no screen of its own, such as units awaiting stow. */
  activity?: readonly { label: string; value: string; action?: { label: string; to: string } }[];
  /** Given where a listed location can be inspected in place. */
  onSelectLocation?: (locationCode: string) => void;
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
  absentStock?: AbsentStock;
  /** The quantities are an earlier answer: the latest refresh failed. */
  lastLoaded?: boolean;
  occupancy: LocationStockDetail | undefined;
  /** An aisle or area: what is recorded in the locations inside it. */
  inside?: AreaStock;
  binStats: BinStats | undefined;
  workloadIndicators?: boolean;
  onClear: () => void;
  /** Prints the label, or opens the print window for it. */
  onPrintBarcode?: (locationCode: string) => Promise<Blob> | void;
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
        ? 'This address does not fit the single label. Print it from Locations & labels and choose a format that fits.'
        : 'Could not prepare the label. Please try again.');
    } finally {
      setPrinting(false);
    }
  }

  const areaAbsent = absentStock === 'Loading…' || absentStock === 'Unavailable' ? absentStock : 'No stock record';
  const discrepancy = [inside ? inside.onHand : units, inside ? inside.available : occupancy?.available_quantity].some((n) => n != null && n < 0)
    || allContents.some((v) => v.on_hand_quantity < 0 || v.available_quantity < 0);
  // A sum that leaves out locations without a record is what is recorded, never the area's stock.
  const partial = inside?.unknown ? ' recorded' : '';
  const facts = inside ? [
    { k: 'On hand', v: inside.onHand == null ? areaAbsent : `${units_(inside.onHand)}${partial}` },
    { k: 'Available', v: inside.available == null ? areaAbsent : `${units_(inside.available)}${partial}` },
    { k: 'Reserved', v: inside.reserved == null ? areaAbsent : `${units_(inside.reserved)}${partial}` },
    { k: 'Locations', v: inside.locations.length ? `${inside.locations.length}${inside.unknown ? ` · ${inside.unknown} without a stock record` : ''}` : 'None assigned' },
  ] : [
    { k: 'On hand', v: units == null ? absentStock : units_(units) },
    { k: 'Available', v: occupancy == null ? absentStock : units_(occupancy.available_quantity) },
    { k: 'Reserved', v: occupancy == null ? absentStock : units_(occupancy.reserved_quantity) },
    ...(workloadIndicators ? [
    { k: 'Picks · 7d', v: stats ? String(stats.picks_7d) : 'Unavailable' },
    { k: 'Last pick', v: !stats ? 'Unavailable' : stats.last_pick_at ? relativeAge(stats.last_pick_at) : 'None recorded' },
    { k: 'Reorder in', v: !stats ? 'Unavailable' : stats.reorder_in_days !== null ? `${stats.reorder_in_days}d` : 'No estimate' },
    ] : []),
  ];
  const zoneType = zone?.zone_type ?? null;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: { lg: '100%' }, minHeight: 0 }}>
      <Box sx={{ p: '18px 18px 0', display: 'flex', flexDirection: 'column', gap: 2, flex: { lg: 1 }, minHeight: { lg: 0 }, overflowY: { lg: 'auto' } }}>
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, flexShrink: 0 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
            <Typography sx={{ fontSize: 11.5, color: 'var(--ink-3)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {zone?.warehouse_name || 'Warehouse'}
            </Typography>
            <IconButton size="small" aria-label="Clear selection" onClick={onClear} sx={{ width: 24, height: 24, color: 'var(--ink-3)' }}>
              <X size={14} />
            </IconButton>
          </Box>
          <Typography data-testid="location-rail-address" sx={{ fontSize: 21, fontWeight: 600, letterSpacing: '-0.015em', lineHeight: 1.15, color: 'var(--ink)', wordBreak: 'break-all' }}>
            {address}
          </Typography>
          {lastLoaded && <Typography role="status" sx={{ fontSize: 11.5, color: 'var(--ink-3)' }}>Stock · last loaded</Typography>}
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
          {placement && <Typography role="status" aria-label="Placement" sx={{ fontSize: 12.5, fontWeight: 500, color: 'var(--ink-2)' }}>{placement}</Typography>}
        </Box>

        {work && (
          <Box role="group" aria-label="Work at this location" sx={{ flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}>
            <Typography sx={{ fontSize: 12.5, fontWeight: 500, color: work.state === 'attention' ? 'var(--critical-ink)' : 'var(--ink)' }}>{work.label}</Typography>
            {work.action && onOpenWork && (
              <Button size="small" onClick={() => onOpenWork(work.action!.to)} sx={{ minWidth: 0, p: 0, fontSize: 12.5, fontWeight: 600, textTransform: 'none', color: 'var(--accent-text)' }}>{work.action.label}</Button>
            )}
          </Box>
        )}

        {discrepancy && <Typography role="status" sx={{ fontSize: 12.5, fontWeight: 600, color: 'var(--critical-ink)', flexShrink: 0 }}>Stock discrepancy</Typography>}
        <Box sx={{ flexShrink: 0 }}><MetricGrid metrics={facts.map(({ k, v }) => ({ label: k, value: v, unknown: UNKNOWN_VALUES.has(v) }))} /></Box>

        {activity.length > 0 && (
          <Box component="ul" aria-label="Waiting here" sx={{ m: 0, p: 0, listStyle: 'none', flexShrink: 0 }}>
            {activity.map((row) => (
              <Box component="li" key={row.label} sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 1, py: 0.5 }}>
                <Typography component="span" sx={{ fontSize: 12.5, color: 'var(--ink-3)' }}>{row.label}</Typography>
                <Typography component="span" sx={{ fontSize: 12.5, fontWeight: 500, color: 'var(--ink)', flexShrink: 0 }}>{row.value}</Typography>
                {row.action && onOpenWork && (
                  <Box sx={{ flexBasis: '100%', display: 'flex', justifyContent: 'flex-end' }}>
                    <Button size="small" onClick={() => onOpenWork(row.action!.to)} sx={{ minWidth: 0, p: 0, fontSize: 12.5, fontWeight: 600, textTransform: 'none', color: 'var(--accent-text)' }}>{row.action.label}</Button>
                  </Box>
                )}
              </Box>
            ))}
          </Box>
        )}

        {inside && inside.locations.length > 0 && (
          <Box sx={{ flexShrink: 0 }}>
            <Typography sx={{ ...EYEBROW_SX, mb: 1 }}>Locations inside</Typography>
            <Box component="ul" aria-label="Locations inside" sx={{ m: 0, p: 0, listStyle: 'none' }}>
              {inside.locations.map((l) => (
                <Box component="li" key={l.code} sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, py: 0.75, borderBottom: '0.5px solid var(--rule)' }}>
                  {onSelectLocation ? (
                    <Box component="button" type="button" aria-label={`Inspect ${l.code}`} onClick={() => onSelectLocation(l.code)}
                      sx={{ font: 'inherit', fontSize: 12.5, color: 'var(--accent-text)', bgcolor: 'transparent', border: 0, p: 0, minWidth: 0, textAlign: 'left', cursor: 'pointer', overflowWrap: 'anywhere', '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' } }}>{l.code}</Box>
                  ) : <Typography component="span" sx={{ fontSize: 12.5, color: 'var(--ink)', minWidth: 0, overflowWrap: 'anywhere' }}>{l.code}</Typography>}
                  <Typography component="span" sx={{ fontSize: 12.5, flexShrink: 0, fontVariantNumeric: 'tabular-nums', color: l.onHand == null ? 'var(--ink-3)' : l.onHand < 0 ? 'var(--critical-ink)' : 'var(--ink-2)' }}>{l.onHand ?? areaAbsent}</Typography>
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
            <Typography sx={{ fontSize: 12.5, color: 'var(--ink-3)' }}>{occupancy == null ? (inside ? areaAbsent : absentStock) : discrepancy ? 'No items listed.' : 'Nothing stored here right now.'}</Typography>
          )}
        </Box>}

        <Typography sx={{ fontSize: 11.5, color: 'var(--ink-3)', flexShrink: 0, pb: 0.5 }}>
          {labelLine(zone, address)}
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
