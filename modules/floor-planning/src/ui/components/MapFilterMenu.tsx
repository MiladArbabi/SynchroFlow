// modules/floor-planning/src/ui/components/MapFilterMenu.tsx
//
// The one filter control of the warehouse map, used by Floor Planning and by the Overview map (UNIFIED-MAP-01).
// It keeps no state. It loads neither the editor nor the label preview.
import { useState } from 'react';
import { Box, Button, Checkbox, Divider, ListItemText, Menu, MenuItem, Radio, Typography } from '@mui/material';
import { ChevronDown, ListFilter } from 'lucide-react';
import type { LocationStockDetail } from '@lasyncro/shared/ui';
import { ZONE_COLORS, ZONE_STROKE } from './zoneColors.js';

export const ZONE_FILTERS = [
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
export const ALL_ZONE_TYPES: string[] = ZONE_FILTERS.map((z) => z.type);

type Filterable = { location_code: string; type: string; zone_type?: string | null };
export type StockFocus = 'stockout' | 'empty';

/** Low stock is 1 to 3 recorded units, empty a recorded zero. A bin without a record is neither. */
export function stockFocusCodes(focus: StockFocus | null, locations: readonly Filterable[], inspection: Record<string, LocationStockDetail> | undefined): string[] | undefined {
  if (inspection == null || focus == null) return undefined;
  return locations.filter((location) => {
    if (location.type !== 'bin') return false;
    const quantity = inspection[location.location_code]?.on_hand_quantity;
    return quantity != null && (focus === 'empty' ? quantity === 0 : quantity > 0 && quantity <= 3);
  }).map((location) => location.location_code);
}

/** Locations of the chosen zone types. A location without a zone type always stays. */
export function zoneFilteredCodes(locations: readonly Filterable[], zoneFilters: ReadonlySet<string>): Set<string> {
  return new Set(locations.filter((l) => l.zone_type == null || zoneFilters.has(l.zone_type)).map((l) => l.location_code));
}

const ITEM = { primary: { sx: { fontSize: 12.5 } } } as const;
const EYEBROW = { fontSize: 11, fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--ink-4)', px: 2, pt: 0.5, pb: 0.5 } as const;
const STOCK_CHOICES: { id: StockFocus | null; label: string }[] = [
  { id: null, label: 'All stock' }, { id: 'stockout', label: 'Low stock · 1–3 units' }, { id: 'empty', label: 'Empty bins · confirmed zero' },
];

export function MapFilterMenu({ label, locations, zoneFilters, onZoneFiltersChange, showFloor, onShowFloorChange, showBins, onShowBinsChange, stock, mapLayers, offer, clearLabel, clearDisabled, onClear }: {
  label: string;
  locations: readonly Filterable[];
  zoneFilters: ReadonlySet<string>;
  onZoneFiltersChange: (next: Set<string>) => void;
  showFloor: boolean;
  onShowFloorChange: (next: boolean) => void;
  showBins: boolean;
  onShowBinsChange: (next: boolean) => void;
  /** Left out where the page has its own stock control. */
  stock?: { focus: StockFocus | null; available: boolean; onChange: (next: StockFocus | null) => void };
  /** Extra on-map layers, each restorable on its own. */
  mapLayers?: readonly { label: string; shown: boolean; onToggle: () => void }[];
  /** A layer of a higher plan. Without `onOpen` it is text only. */
  offer?: { label: string; plan: string; note: string; onOpen?: () => void };
  clearLabel: string;
  clearDisabled: boolean;
  onClear: () => void;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const toggleZone = (type: string) => {
    const next = new Set(zoneFilters);
    if (!next.delete(type)) next.add(type);
    onZoneFiltersChange(next);
  };
  return (
    <>
      <Button
        size="small"
        variant="outlined"
        startIcon={<ListFilter size={14} />}
        endIcon={<ChevronDown size={14} />}
        onClick={(e) => setAnchor(e.currentTarget)}
        aria-haspopup="menu"
        sx={{ height: 32, flexShrink: 0, textTransform: 'none', fontSize: 12, fontWeight: 500, color: 'var(--ink)', borderColor: 'var(--rule-2)', borderRadius: '8px', whiteSpace: 'nowrap' }}
      >
        {label}
      </Button>
      <Menu
        anchorEl={anchor}
        open={anchor != null}
        onClose={() => setAnchor(null)}
        slotProps={{ paper: { sx: { width: 248, borderRadius: '10px', border: '0.5px solid var(--rule-2)' } } }}
      >
        {stock && <Typography component="li" role="presentation" sx={EYEBROW}>Stock</Typography>}
        {stock && STOCK_CHOICES.map((choice) => (
          <MenuItem key={choice.label} dense role="menuitemradio" aria-checked={stock.focus === choice.id} disabled={choice.id != null && !stock.available} onClick={() => stock.onChange(choice.id)}>
            <Radio size="small" tabIndex={-1} checked={stock.focus === choice.id} slotProps={{ input: { 'aria-hidden': true } }} sx={{ p: 0.25, mr: 1 }} />
            <ListItemText slotProps={ITEM}>{choice.label}</ListItemText>
          </MenuItem>
        ))}
        {stock && <Divider />}
        {stock && <Typography component="li" role="presentation" sx={EYEBROW}>Zones</Typography>}
        {ZONE_FILTERS.map(({ type, label: name }) => (
          <MenuItem key={type} dense onClick={() => toggleZone(type)}>
            <Checkbox size="small" checked={zoneFilters.has(type)} sx={{ p: 0.25, mr: 1 }} />
            <Box sx={{ width: 8, height: 8, borderRadius: '2px', mr: 1, bgcolor: ZONE_COLORS[type] ?? 'var(--ink-4)', border: `1px solid ${ZONE_STROKE[type] ?? 'var(--ink-4)'}` }} />
            <ListItemText slotProps={ITEM}>{name}</ListItemText>
            <Typography sx={{ fontSize: 11.5, color: 'var(--ink-3)', fontVariantNumeric: 'tabular-nums' }}>{locations.filter((l) => l.zone_type === type).length}</Typography>
          </MenuItem>
        ))}
        <Divider />
        <Typography component="li" role="presentation" sx={EYEBROW}>Layers</Typography>
        <MenuItem dense onClick={() => onShowFloorChange(!showFloor)}>
          <Checkbox size="small" checked={showFloor} sx={{ p: 0.25, mr: 1 }} />
          <ListItemText slotProps={ITEM}>Floor &amp; grid</ListItemText>
        </MenuItem>
        <MenuItem dense onClick={() => onShowBinsChange(!showBins)}>
          <Checkbox size="small" checked={showBins} sx={{ p: 0.25, mr: 1 }} />
          <ListItemText slotProps={ITEM}>Bins</ListItemText>
        </MenuItem>
        {mapLayers?.map((layer) => (
          <MenuItem key={layer.label} dense role="menuitemcheckbox" aria-checked={layer.shown} onClick={layer.onToggle}>
            <Checkbox size="small" tabIndex={-1} checked={layer.shown} slotProps={{ input: { 'aria-hidden': true } }} sx={{ p: 0.25, mr: 1 }} />
            <ListItemText slotProps={ITEM}>{layer.label}</ListItemText>
          </MenuItem>
        ))}
        {offer && (
          <MenuItem dense disabled={!offer.onOpen} title={offer.note} onClick={offer.onOpen}>
            <ListItemText slotProps={ITEM}>{offer.label}</ListItemText>
            <Typography sx={{ fontSize: 11.5, color: 'var(--accent-text)' }}>{offer.plan}{offer.onOpen && <span aria-hidden="true"> →</span>}</Typography>
          </MenuItem>
        )}
        <Divider />
        <MenuItem dense disabled={clearDisabled} onClick={onClear}>
          <ListItemText slotProps={{ primary: { sx: { fontSize: 12, fontWeight: 500 } } }}>{clearLabel}</ListItemText>
        </MenuItem>
      </Menu>
    </>
  );
}
