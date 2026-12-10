// modules/wms/src/ui/components/PackParcelLedger.tsx
//
// SF-SHIP-S2 — Dynamic Pack UX (ship_operations_decision_contract.md D03A, C4 reference).
// Left panel of the Pack workspace: the persistent order contents ledger and the package cards.
//
// Authority: every number here is the server's. Line progress comes from the Pack line payload; package
// allocation comes from the S1 parcel view (readOrderParcels). Nothing is optimistic or inferred:
// - Package 1 is shown as open before the first scan but is NOT persisted until the server opens it.
// - "Closed" means logically closed contents (S1 F1), never physically sealed or ready to dispatch.
// - Packaging is optional; a package starts with the shop default profile (S3 C02) when one is set, and the
//   selector (also on Package 1 before its first scan) exists only when the merchant has profiles.
import { useState } from 'react';
import type React from 'react';
import { Box, Typography, Button, MenuItem, TextField } from '@mui/material';
import { Check, Package, Plus } from 'lucide-react';
import { lineProductTitle, lineVariantLabel } from './PackUnitProgress.js';
import type { PackFreeScanResult, PackParcelView, PackPackagingProfile } from '../pages/WmsModuleFT2.js';

type Line = PackFreeScanResult['line_items'][number];
type Parcel = PackParcelView['parcels'][number];

const required = (l: Line) => l.packable_quantity ?? l.quantity;
const packed = (l: Line) => Math.min(required(l), l.packed_quantity ?? (l.pack_scanned ? required(l) : 0));

/** Visible parcels in sequence order (a parcel discarded empty at completion is not a package). */
export function visibleParcels(view: PackParcelView | null | undefined): Parcel[] {
  return (view?.parcels ?? []).filter((p) => p.status !== 'discarded').sort((a, b) => a.sequence - b.sequence);
}

export const parcelUnits = (p: Parcel) => p.lines.reduce((n, l) => n + l.quantity, 0);

/** Per line: the quantity held in each package, from the server's parcel view. */
export function lineAllocations(view: PackParcelView | null | undefined, lineId: string): { sequence: number; quantity: number }[] {
  return visibleParcels(view).flatMap((p) => {
    const q = p.lines.filter((l) => l.lasyncro_line_item_id === lineId).reduce((n, l) => n + l.quantity, 0);
    return q > 0 ? [{ sequence: p.sequence, quantity: q }] : [];
  });
}

/** The package new scans go into: the server's open parcel, else the implicit Package 1 before any scan. */
export function activePackageNumber(view: PackParcelView | null | undefined): number | null {
  if (view?.mode === 'legacy') return null;
  if (view?.active_parcel) return view.active_parcel.sequence;
  return visibleParcels(view).length === 0 ? 1 : null;
}

export function PackContentsLedger({ lines, parcels, activeLineId }: {
  lines: Line[]; parcels: PackParcelView | null | undefined; activeLineId?: string | null;
}) {
  const multi = visibleParcels(parcels).length > 1;
  return (
    <Box data-testid="pack-contents-ledger" sx={{ display: 'flex', flexDirection: 'column', gap: 1, position: 'relative' }}>
      <Typography variant="overline" component="h2" sx={{ color: 'var(--ink-3)', lineHeight: 1.2, m: 0 }}>Order contents</Typography>
      <Typography variant="overline" aria-hidden sx={{ position: 'absolute', top: 0, right: 0, color: 'var(--ink-3)', lineHeight: 1.2 }}>
        Packed / to pack
      </Typography>
      {lines.map((line) => {
        const done = packed(line) >= required(line);
        const current = !done && line.lasyncro_line_item_id === activeLineId;
        const allocation = lineAllocations(parcels, line.lasyncro_line_item_id);
        const remaining = required(line) - packed(line);
        return (
          <Box key={line.lasyncro_line_item_id} data-testid="pack-ledger-row" data-line-id={line.lasyncro_line_item_id}
            data-state={done ? 'done' : current ? 'current' : 'idle'}
            sx={{
              display: 'grid', gridTemplateColumns: '44px minmax(0,1fr) auto', gap: 1.5, alignItems: 'center',
              minHeight: 64, px: 1.5, py: 1, borderRadius: '12px', border: '1px solid',
              borderColor: done ? 'var(--good-ink)' : current ? 'var(--accent)' : 'var(--rule)',
              bgcolor: current ? 'var(--accent-ghost)' : 'transparent',
            }}>
            {line.image_url
              ? <img src={line.image_url} width={44} height={44} alt="" style={{ objectFit: 'cover', borderRadius: 8 }} />
              : <Box sx={{ width: 44, height: 44, borderRadius: '8px', bgcolor: 'var(--bg-2)', display: 'grid', placeItems: 'center' }}>
                  <Package size={20} color="var(--ink-3)" />
                </Box>}
            <Box sx={{ minWidth: 0, display: 'flex', alignItems: 'center', columnGap: 0.75, rowGap: 0.5, flexWrap: 'wrap' }}>
                <Typography fontWeight={600} sx={{ color: 'var(--ink)', overflowWrap: 'anywhere' }}>{lineProductTitle(line)}</Typography>
                {multi && allocation.map((a) => (
                  <Box component="span" key={a.sequence} data-testid="pack-ledger-allocation"
                    sx={{ font: '600 11px/1 ui-monospace,Menlo,monospace', px: 0.75, py: 0.4, borderRadius: '5px',
                      color: 'var(--ink-2)', border: '1px solid var(--rule-2)' }}>
                    P{a.sequence}{allocation.length > 1 || a.quantity !== packed(line) ? ` ×${a.quantity}` : ''}
                  </Box>
                ))}
              <Typography variant="caption" sx={{ flexBasis: '100%', color: 'var(--ink-3)', fontFamily: 'ui-monospace,Menlo,monospace' }}>
                {[lineVariantLabel(line, null), line.sku].filter(Boolean).join(' · ')}
                {!done && packed(line) > 0 && ` · ${remaining} to go`}
              </Typography>
            </Box>
            <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 0.5 }}>
              {done && <Check size={16} color="var(--good-ink)" style={{ alignSelf: 'center' }} />}
              <Typography data-testid="pack-ledger-count" sx={{ font: '600 22px/1 inherit',
                color: done ? 'var(--good-ink)' : current ? 'var(--accent-text)' : 'var(--ink-3)' }}>
                {packed(line)}
              </Typography>
              <Typography sx={{ color: 'var(--ink-3)' }}>/ {required(line)}</Typography>
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}

export function PackPackages({
  lines, parcels, profiles, complete, busy, onNewPackage, onSetPackaging, firstPackagingId, compact = false,
}: {
  /** SF-SHIP-S2 single flow: one quiet strip under the scanner instead of cards. */
  compact?: boolean;
  lines: Line[];
  parcels: PackParcelView | null | undefined;
  profiles: PackPackagingProfile[];
  complete: boolean;
  busy: boolean;
  onNewPackage?: () => void;
  onSetPackaging?: (parcelId: string, profileId: string | null) => void;
  /** S3 C02: choice for Package 1 before its first scan (undefined = the shop default). */
  firstPackagingId?: string | null;
}) {
  const [inspect, setInspect] = useState<string | null>(null);
  if (parcels?.mode === 'legacy') return null; // F2: legacy orders finish as one untracked package
  const list = visibleParcels(parcels);
  const titleOf = (id: string) => {
    const l = lines.find((x) => x.lasyncro_line_item_id === id);
    if (!l) return 'Item';
    const variant = lineVariantLabel(l, null);
    return variant ? `${lineProductTitle(l)} · ${variant}` : lineProductTitle(l);
  };
  const profileName = (id?: string | null) => profiles.find((p) => p.id === id)?.name ?? null;
  const activeId = parcels?.active_parcel?.id ?? null;
  const activeUnits = list.find((p) => p.id === activeId);
  const totalUnits = lines.reduce((n, l) => n + required(l), 0);
  // New package: only when the server allows it, the open package holds something and items remain.
  const offerNew = !!onNewPackage && parcels?.multi_parcel_enabled === true && !complete && totalUnits > 1;
  const canNew = offerNew && !busy && !!activeUnits && parcelUnits(activeUnits) > 0;

  if (compact) {
    const inspected = list.find((p) => p.id === inspect && p.status !== 'open');
    const chipSx = { display: 'inline-flex', alignItems: 'center', gap: 0.75, minHeight: 40, px: 1.25, borderRadius: '10px',
      border: '1px solid', font: 'inherit', fontSize: 13, color: 'var(--ink)', bgcolor: 'transparent', boxSizing: 'border-box' } as const;
    const unitsText = (n: number) => (n === 0 ? 'empty' : `${n} ${n === 1 ? 'unit' : 'units'}`);
    const openChip = (key: string, seq: number, parcel?: Parcel) => (
      <Box key={key} data-testid="pack-package-card" data-sequence={seq} data-state="open" data-persisted={parcel ? 'true' : 'false'}
        sx={{ ...chipSx, borderColor: 'var(--accent)', bgcolor: 'var(--accent-ghost)', pr: profiles.length > 0 && onSetPackaging ? 0.5 : 1.25 }}>
        <Package size={16} color="var(--accent)" />
        <Typography component="span" sx={{ fontSize: 13, fontWeight: 600 }}>Package {seq}</Typography>
        <Typography component="span" sx={{ fontSize: 12, color: 'var(--ink-3)' }}>{unitsText(parcel ? parcelUnits(parcel) : 0)}</Typography>
        {profiles.length > 0 && onSetPackaging && !complete && (
          <TextField select size="small" disabled={busy}
            value={parcel ? parcel.packaging_profile_id ?? '' : (firstPackagingId === undefined ? profiles.find((p) => p.is_default)?.id ?? '' : firstPackagingId ?? '')}
            inputProps={{ 'data-testid': 'pack-packaging-select', 'aria-label': `Packaging for Package ${seq}` }}
            SelectProps={{ displayEmpty: true, MenuProps: { disableRestoreFocus: true } }}
            onChange={(e) => onSetPackaging(parcel ? parcel.id : '', e.target.value === '' ? null : e.target.value)}
            sx={{ ml: 0.5, minWidth: 124, '& .MuiInputBase-root': { height: 32, fontSize: 13, bgcolor: 'var(--surface)', borderRadius: '8px' } }}>
            <MenuItem value="">No packaging</MenuItem>
            {profiles.map((p) => <MenuItem key={p.id} value={p.id}>{p.name}</MenuItem>)}
          </TextField>
        )}
      </Box>
    );
    return (
      <Box data-testid="pack-packages" aria-label="Packages" role="group" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center' }}>
          {list.length === 0
            ? (!complete && openChip('implicit', 1))
            : list.map((p) => p.status === 'open' ? openChip(p.id, p.sequence, p) : (
              <Box key={p.id} component="button" type="button" data-testid="pack-package-card" data-sequence={p.sequence}
                data-state="closed" data-persisted="true" aria-expanded={inspect === p.id}
                aria-label={`Package ${p.sequence}, closed, ${unitsText(parcelUnits(p))}${profileName(p.packaging_profile_id) ? `, ${profileName(p.packaging_profile_id)}` : ''}. Show contents`}
                onMouseDown={(e: React.MouseEvent) => e.preventDefault()}
                onClick={() => setInspect(inspect === p.id ? null : p.id)}
                sx={{ ...chipSx, borderColor: 'var(--good-ink)', cursor: 'pointer' }}>
                <Check size={15} color="var(--good-ink)" />
                <Typography component="span" sx={{ fontSize: 13, fontWeight: 600 }}>Package {p.sequence}</Typography>
                <Typography component="span" sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
                  {unitsText(parcelUnits(p))}{profileName(p.packaging_profile_id) ? ` · ${profileName(p.packaging_profile_id)}` : ''}
                </Typography>
              </Box>
            ))}
          {offerNew && (
            <Button data-testid="pack-new-package" disabled={!canNew} onClick={onNewPackage} startIcon={<Plus size={15} />}
              onMouseDown={(e) => e.preventDefault()}
              sx={{ minHeight: 40, px: 1.5, borderRadius: '10px', border: '1px dashed var(--rule-2)', color: 'var(--ink-2)',
                textTransform: 'none', fontWeight: 600, fontSize: 13 }}>
              New package
            </Button>
          )}
        </Box>
        {inspected && (
          <Box data-testid="pack-package-contents" sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', columnGap: 1.5 }}>
            <Typography variant="caption" sx={{ color: 'var(--ink-3)', fontWeight: 600 }}>Package {inspected.sequence}:</Typography>
            {inspected.lines.map((l) => (
              <Typography key={l.lasyncro_line_item_id} variant="caption" sx={{ color: 'var(--ink-2)' }}>
                {titleOf(l.lasyncro_line_item_id)} × {l.quantity}
              </Typography>
            ))}
          </Box>
        )}
      </Box>
    );
  }

  const card = (key: string, seq: number, state: 'open' | 'closed', units: number, parcel?: Parcel) => {
    const open = state === 'open';
    const expanded = parcel && inspect === parcel.id;
    return (
      <Box key={key} data-testid="pack-package-card" data-sequence={seq} data-state={state} data-persisted={parcel ? 'true' : 'false'}
        sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, minWidth: 150, px: 1.75, py: 1.25, borderRadius: '12px',
          border: '1px solid', borderColor: open ? 'var(--accent)' : 'var(--good-ink)',
          bgcolor: open ? 'var(--accent-ghost)' : 'transparent' }}>
        <Box component={parcel && !open ? 'button' : 'div'} type={parcel && !open ? 'button' : undefined}
          aria-expanded={parcel && !open ? !!expanded : undefined}
          onClick={parcel && !open ? () => setInspect(expanded ? null : parcel.id) : undefined}
          // Scanner-first: a pointer click must not move focus off the scan field (a scanner's Enter would toggle this).
          onMouseDown={parcel && !open ? (e: React.MouseEvent) => e.preventDefault() : undefined}
          sx={{ display: 'flex', alignItems: 'center', gap: 1.25, p: 0, border: 0, bgcolor: 'transparent', textAlign: 'left',
            color: 'inherit', font: 'inherit', cursor: parcel && !open ? 'pointer' : 'default' }}>
          {open ? <Package size={18} color="var(--accent)" /> : <Check size={18} color="var(--good-ink)" />}
          <Box>
            <Typography fontWeight={600} sx={{ color: 'var(--ink)', lineHeight: 1.2 }}>Package {seq}</Typography>
            <Typography variant="caption" sx={{ color: 'var(--ink-3)' }}>
              {state} · {units === 0 ? 'empty' : `${units} ${units === 1 ? 'unit' : 'units'}`}
              {!open && profileName(parcel?.packaging_profile_id) ? ` · ${profileName(parcel?.packaging_profile_id)}` : ''}
            </Typography>
          </Box>
        </Box>
        {open && parcel && profiles.length > 0 && onSetPackaging && !complete && (
          <TextField select size="small" label="Packaging" value={parcel.packaging_profile_id ?? ''} disabled={busy}
            inputProps={{ 'data-testid': 'pack-packaging-select' }}
            SelectProps={{ displayEmpty: true }} InputLabelProps={{ shrink: true }}
            onChange={(e) => onSetPackaging(parcel.id, e.target.value === '' ? null : e.target.value)}
            sx={{ minWidth: 160 }}>
            <MenuItem value="">Not set</MenuItem>
            {profiles.map((p) => <MenuItem key={p.id} value={p.id}>{p.name}</MenuItem>)}
          </TextField>
        )}
        {expanded && parcel && (
          <Box data-testid="pack-package-contents" sx={{ display: 'flex', flexDirection: 'column', gap: 0.25 }}>
            {parcel.lines.map((l) => (
              <Typography key={l.lasyncro_line_item_id} variant="caption" sx={{ color: 'var(--ink-2)' }}>
                {titleOf(l.lasyncro_line_item_id)} × {l.quantity}
              </Typography>
            ))}
          </Box>
        )}
      </Box>
    );
  };

  return (
    <Box data-testid="pack-packages" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Typography variant="overline" sx={{ color: 'var(--ink-3)', lineHeight: 1.2 }}>Packages</Typography>
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'stretch' }}>
        {list.length === 0
          ? (!complete && card('implicit', 1, 'open', 0))
          : list.map((p) => card(p.id, p.sequence, p.status === 'open' ? 'open' : 'closed', parcelUnits(p), p))}
        {offerNew && (
          <Button data-testid="pack-new-package" disabled={!canNew} onClick={onNewPackage} startIcon={<Plus size={16} />}
            sx={{ minHeight: 56, px: 2, borderRadius: '12px', border: '1px dashed var(--rule-2)', color: 'var(--ink-2)',
              textTransform: 'none', fontWeight: 600 }}>
            New package
          </Button>
        )}
      </Box>
    </Box>
  );
}
