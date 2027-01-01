// The Locations & labels window (Release D, canonical address slice 4): every location with its address and states, what can be
// done with it, and the printing of its label. One window with two views; it never prints from a window inside a window.
// It saves nothing itself: the page supplies the same services as the floor editor. Preview and printing stay with PrintPreviewPanel.
import { useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Box, Button, Dialog, IconButton, Menu, MenuItem, TextField, Typography, useMediaQuery } from '@mui/material';
import { ArrowLeft, ChevronDown, ChevronRight, MoreHorizontal, Plus, Printer, X } from 'lucide-react';
import { CompactSelect, DecisionConfirmationModal, InlineNotice } from '@lasyncro/shared/ui';
import type { WarehouseZone } from '@lasyncro/shared/ui';
import { AISLE_PLACARD, LOCATION_LABEL_FORMATS, SINGLE_LABEL } from './LocationLabels.js';
import { NO_FILTERS, addressChanges, filterRows, isOutstanding, locationRows } from './locationRows.js';
import type { AddressChange, LocationFilters, LocationRow } from './locationRows.js';
import { ZONE_FILTERS } from './MapFilterMenu.js';
import { PrintPreviewPanel } from './PrintPreviewPanel.js';
import type { PrintSubmitResult } from './PrintPreviewPanel.js';
import { geometryErrorMessage } from './warehouseBoundary.js';

export type LocationsWorkspaceProps = {
  zones: readonly WarehouseZone[];
  /** Locations chosen before it opens. With any, it opens at the print view. */
  initialSelection?: readonly string[];
  onClose: () => void;
  onPrintSingle: (locationCode: string) => Promise<PrintSubmitResult>;
  onBatchPrintBarcodes: (locationCodes: string[], formatId: string) => Promise<PrintSubmitResult>;
  onCheckLabelFormats?: (locationCodes: string[]) => Promise<Record<string, string[]>>;
  onUpdateZone?: (locationCode: string, change: { active?: boolean; parent_location_code?: string }) => Promise<void>;
  onDeleteZone?: (locationCode: string) => Promise<unknown>;
  /** Several locations at once, all or none (Core and above). */
  onSetZonesActive?: (locationCodes: string[], active: boolean) => Promise<void>;
  onDeleteZones?: (locationCodes: string[], moveChildrenTo?: string) => Promise<unknown>;
  onShowOnMap?: (locationCode: string) => void;
  /** The 2D editor, with this location selected. */
  onOpenEditor?: (locationCode?: string) => void;
};

const TYPES: Record<string, string> = { lane: 'Aisle', shelf: 'Shelf', bin: 'Bin' };
const LABELS = { current: 'Current', reprint: 'Reprint', not_generated: 'Not generated' } as const;
const PAGE = 200;
const TEXT = { fontSize: 13, color: 'var(--ink-2)', overflowWrap: 'anywhere' } as const;
const BUTTON = { textTransform: 'none', fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap', minHeight: 32, borderRadius: '7px', color: 'var(--ink)', borderColor: 'var(--rule-2)', '@media (pointer: coarse), (max-width: 899.95px)': { minHeight: 44 } } as const;
const FOCUS = { '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' } } as const;
const HIDDEN = { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clipPath: 'inset(50%)', whiteSpace: 'nowrap' } as const;
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

/** One state of a location. Only what asks for something carries colour, and the word always says it. */
function State({ children, attention, quiet }: { children: string; attention?: boolean; quiet?: boolean }) {
  return (
    <Box component="span" data-testid="location-state" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, fontSize: 12.5, whiteSpace: 'nowrap', color: attention ? 'var(--warning-text)' : quiet ? 'var(--ink-3)' : 'var(--ink-2)', fontWeight: attention ? 600 : 400,
      '&::before': { content: '""', width: 6, height: 6, borderRadius: '50%', bgcolor: attention || !quiet ? 'currentColor' : 'transparent', border: '1px solid currentColor', boxSizing: 'border-box', flexShrink: 0 } }}>{children}</Box>
  );
}
const States = ({ row }: { row: LocationRow }) => [
  <State key="active" quiet={!row.active}>{row.active ? 'Active' : 'Inactive'}</State>,
  <State key="placed" quiet={!row.placed}>{row.placed ? 'Placed' : 'Not placed'}</State>,
  <State key="label" attention={row.active && row.label === 'reprint'} quiet={row.label !== 'current'}>{LABELS[row.label]}</State>,
];

function Check({ label, checked, onChange, mixed }: { label: string; checked: boolean; onChange: () => void; mixed?: boolean }) {
  return (
    <Box component="label" sx={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 32, height: 32, cursor: 'pointer', '@media (pointer: coarse), (max-width: 899.95px)': { width: 44, height: 44 } }}>
      <Box component="input" type="checkbox" aria-label={label} checked={checked} onChange={onChange}
        ref={(input: HTMLInputElement | null) => { if (input) input.indeterminate = !!mixed; }}
        sx={{ width: 18, height: 18, m: 0, accentColor: 'var(--accent)', cursor: 'inherit', ...FOCUS }} />
    </Box>
  );
}

/** What another parent does to the addresses, before anything is saved. */
function AddressChanges({ changes }: { changes: AddressChange[] }) {
  const outdated = changes.filter((change) => change.next === 'reprint' && change.label !== 'not_generated').length;
  return (
    <Box sx={{ mt: 1.5, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Typography sx={{ ...TEXT, fontWeight: 600, color: 'var(--ink)' }}>{`${changes.length === 1 ? '1 address' : `${changes.length} addresses`} will change`}</Typography>
      <Box component="ul" tabIndex={0} aria-label="Addresses that change" sx={{ m: 0, p: 1.25, listStyle: 'none', maxHeight: 180, overflowY: 'auto', border: '1px solid var(--rule)', borderRadius: '8px', ...FOCUS }}>
        {changes.map((change) => (
          <Box component="li" key={change.code} sx={{ ...TEXT, py: 0.375 }}>
            <Box component="span" sx={{ color: 'var(--ink-3)' }}>{change.from}</Box>{' → '}<Box component="span" sx={{ fontWeight: 600, color: 'var(--ink)' }}>{change.to}</Box>
          </Box>
        ))}
      </Box>
      <Typography sx={TEXT}>
        {outdated > 0 ? `${plural(outdated, 'label')} will show an old address. Generate new labels and replace the old ones.` : 'No generated label shows an old address because of this.'}
      </Typography>
    </Box>
  );
}

type Asking = { kind: 'edit' | 'activate' | 'deactivate' | 'remove'; codes: string[] };

export function LocationsWorkspace({ zones, initialSelection = [], onClose, onPrintSingle, onBatchPrintBarcodes, onCheckLabelFormats, onUpdateZone, onDeleteZone, onSetZonesActive, onDeleteZones, onShowOnMap, onOpenEditor }: LocationsWorkspaceProps) {
  const phone = useMediaQuery('(max-width:899.95px)');
  const rows = useMemo(() => locationRows(zones), [zones]);
  const byCode = useMemo(() => new Map(rows.map((row) => [row.code, row])), [rows]);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(initialSelection));
  const [printing, setPrinting] = useState(initialSelection.length > 0);
  const [filters, setFilters] = useState<LocationFilters>(NO_FILTERS);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const [limit, setLimit] = useState(PAGE);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; code: string } | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [choice, setChoice] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [readdressed, setReaddressed] = useState<string[]>([]);
  const title = useRef<HTMLHeadingElement>(null);

  const filtering = filters.query.trim() !== '' || (['status', 'map', 'label', 'zone'] as const).some((key) => filters[key] !== 'all');
  const { matches, context } = useMemo(() => filterRows(rows, filters), [rows, filters]);
  const listed = useMemo(() => {
    const hidden = new Set(filtering ? [] : rows.filter((row) => folded.has(row.code)).flatMap((row) => row.inside));
    return rows.filter((row) => !hidden.has(row.code) && (matches.has(row.code) || context.has(row.code)));
  }, [rows, matches, context, folded, filtering]);

  // Only a row that is drawn can be chosen in bulk. What was chosen before and is not drawn now stays chosen, and is always counted.
  const shown = listed.slice(0, limit), selectable = shown.filter((row) => matches.has(row.code));
  const drawn = new Set(shown.map((row) => row.code));
  const selected = rows.filter((row) => chosen.has(row.code));
  const notShown = (list: readonly LocationRow[]) => list.filter((row) => !drawn.has(row.code));
  const printable = selected.filter((row) => row.active);
  const outstanding = rows.filter(isOutstanding);
  const labels = useMemo(() => rows.filter((row) => chosen.has(row.code) && row.active).sort((a, b) => (a.code < b.code ? -1 : 1))
    .map((row) => ({ id: row.code, code: row.address, caption: row.address })), [rows, chosen]);
  const formats = labels.length === 1 ? [byCode.get(labels[0].id)!.zone.type === 'lane' ? AISLE_PLACARD : SINGLE_LABEL, ...LOCATION_LABEL_FORMATS] : LOCATION_LABEL_FORMATS;
  const readdressedNow = readdressed.filter((code) => { const row = byCode.get(code); return row != null && row.active && row.label !== 'current'; });

  const toggle = (code: string) => setChosen((now) => { const next = new Set(now); if (!next.delete(code)) next.add(code); return next; });
  const filter = (change: Partial<LocationFilters>) => { setFilters((now) => ({ ...now, ...change })); setLimit(PAGE); };
  const go = (toPrint: boolean) => { setPrinting(toPrint); window.setTimeout(() => title.current?.focus(), 0); };
  const names = (codes: readonly string[]) => codes.slice(0, 5).map((code) => byCode.get(code)?.address ?? code).join(', ') + (codes.length > 5 ? ` and ${codes.length - 5} more` : '');

  async function save(work: () => Promise<unknown>, failed: string, changes: AddressChange[] = []) {
    if (busy) return;
    setBusy(true); setError(null); setReaddressed([]);
    try {
      await work();
      setReaddressed(changes.filter((change) => change.active && change.next !== 'current').map((change) => change.code));
    } catch (failure) { setError(geometryErrorMessage(failure, failed)); }
    finally { setBusy(false); setAsking(null); }
  }
  const ask = (kind: Asking['kind'], codes: string[]) => { setError(null); setChoice(''); setAsking({ kind, codes }); };
  const setActive = (codes: string[], active: boolean) => save(
    () => (codes.length === 1 && onUpdateZone ? onUpdateZone(codes[0], { active }) : onSetZonesActive!(codes, active)),
    `Could not ${active ? 'activate' : 'deactivate'} ${names(codes)}. Nothing was changed.`);
  const insideOf = (codes: readonly string[]) => [...new Set(codes.flatMap((code) => byCode.get(code)?.inside ?? []))].filter((code) => !codes.includes(code));
  const activeInside = (codes: readonly string[]) => insideOf(codes).filter((code) => byCode.get(code)!.active);
  const unseen = (codes: readonly string[]) => notShown(codes.flatMap((code) => byCode.get(code) ?? [])).map((row) => row.code);
  const deactivate = (codes: string[]) => { if (activeInside(codes).length > 0 || unseen(codes).length > 0) ask('deactivate', codes); else void setActive(codes, false); };
  const activate = (codes: string[]) => { if (unseen(codes).length > 0) ask('activate', codes); else void setActive(codes, true); };

  // ---- The question being asked, if any -------------------------------------------------------------------------------------
  const target = asking?.codes.length === 1 ? byCode.get(asking.codes[0]) : undefined;
  const subject = target?.address ?? plural(asking?.codes.length ?? 0, 'location');
  const nameOf = (code: string) => { const zone = zones.find((z) => z.location_code === code); return zone?.type === 'warehouse' ? 'Warehouse floor, no parent' : byCode.get(code)?.address ?? code; };
  const hiddenNow = asking ? unseen(asking.codes) : [];
  const hiddenNote = hiddenNow.length > 0 && (
    <Typography sx={{ ...TEXT, mt: 1.5 }}>{`${hiddenNow.length === 1 ? '1 selected location is' : `${hiddenNow.length} selected locations are`} not shown in the table: ${names(hiddenNow)}.`}</Typography>
  );
  let question: ReactNode = null;
  if (asking?.kind === 'edit' && target) {
    const level = target.zone.rack_level != null;
    const root = zones.find((zone) => zone.type === 'warehouse')?.location_code;
    const now = target.parent ?? root ?? '';
    // A position stays part of a rack or shelf, and a location on the floor stays one: another parent never changes its place.
    const parents = rows.filter((row) => row.active && row.code !== target.code && !target.inside.includes(row.code)
      && (target.inherited ? row.zone.type !== 'lane' && row.zone.rack_level == null : row.zone.type === 'lane')).map((row) => row.code);
    const options = [...new Set([now, ...(!target.inherited && root ? [root] : []), ...parents])].filter(Boolean);
    const next = choice || now;
    const changes = next === now ? [] : addressChanges(zones, new Map([[target.code, next]]));
    question = (
      <DecisionConfirmationModal open onClose={() => setAsking(null)} title={`Edit ${subject}`} isPending={busy}
        confirmLabel={level ? undefined : 'Save'} confirmDisabled={next === now} cancelLabel={level ? 'Close' : 'Cancel'}
        onConfirm={() => save(() => onUpdateZone!(target.code, { parent_location_code: next }), `Could not change ${subject}. Nothing was changed.`, changes)}
        description={level ? 'This level belongs to its rack, so its place and parent follow the rack.' : 'What a location is inside is part of its address, the text people read and scan. Moving or grouping it on the floor plan never changes the address.'}>
        {!level && <Box sx={{ mt: 1.5, display: 'flex', alignItems: 'center', gap: 1.5 }}><Typography aria-hidden sx={{ ...TEXT, flexShrink: 0 }}>Inside</Typography><CompactSelect label="Inside" active={next} onSelect={setChoice} options={options.map((code) => ({ key: code, label: nameOf(code) }))} /></Box>}
        {changes.length > 0 && <AddressChanges changes={changes} />}
        {next !== now && changes.length === 0 && <Typography sx={{ ...TEXT, mt: 1.5 }}>No address changes, so the labels stay as they are.</Typography>}
        {onOpenEditor && target.active && <Button size="small" onClick={() => onOpenEditor(target.code)} sx={{ ...BUTTON, mt: 1.5, ml: -0.75, color: 'var(--accent-text)' }}>Edit size and place in the 2D editor</Button>}
      </DecisionConfirmationModal>
    );
  } else if (asking?.kind === 'deactivate') {
    const inside = activeInside(asking.codes), all = [...asking.codes, ...inside];
    question = (
      <DecisionConfirmationModal open onClose={() => setAsking(null)} title={`Deactivate ${subject}?`} isPending={busy}
        confirmLabel={onSetZonesActive || all.length === 1 ? `Deactivate ${plural(all.length, 'location')}` : undefined} onConfirm={() => setActive(all, false)}
        description={inside.length === 0 ? 'Places, addresses and labels are kept.' : `Still active inside: ${names(inside)}. ${onSetZonesActive ? 'They become inactive together. Their places, addresses and labels are kept.' : 'Deactivate those first, one at a time.'}`}>
        {hiddenNote}
      </DecisionConfirmationModal>
    );
  } else if (asking?.kind === 'activate') {
    question = (
      <DecisionConfirmationModal open onClose={() => setAsking(null)} title={`Activate ${subject}?`} isPending={busy}
        confirmLabel={`Activate ${plural(asking.codes.length, 'location')}`} onConfirm={() => setActive(asking.codes, true)}
        description="Active locations can be used for warehouse work.">
        {hiddenNote}
      </DecisionConfirmationModal>
    );
  } else if (asking?.kind === 'remove') {
    const inside = insideOf(asking.codes);
    const direct = inside.filter((code) => asking.codes.includes(byCode.get(code)!.parent ?? ''));
    const removed = asking.codes.map((code) => byCode.get(code)).filter((row): row is LocationRow => row != null);
    const targets = inside.length === 0 ? [] : zones.filter((zone) => zone.active !== false && zone.rack_level == null && !asking.codes.includes(zone.location_code) && !inside.includes(zone.location_code)
      && removed.some((row) => row.zone.type === zone.type || row.zone.parent_location_code === zone.location_code)).map((zone) => zone.location_code);
    const moveTo = choice.startsWith('move:') ? choice.slice(5) : undefined;
    const changes = moveTo ? addressChanges(zones, new Map(direct.map((code) => [code, moveTo]))) : [];
    const codes = choice === 'remove' ? [...asking.codes, ...inside] : asking.codes;
    const possible = inside.length === 0 || !!onDeleteZones;
    question = (
      <DecisionConfirmationModal open tone="destructive" onClose={() => setAsking(null)} title={`Remove ${subject}?`} isPending={busy}
        confirmLabel={possible ? 'Remove' : undefined} confirmDisabled={inside.length > 0 && choice === ''}
        onConfirm={() => save(async () => { await (codes.length === 1 && !moveTo && onDeleteZone ? onDeleteZone(codes[0]) : onDeleteZones!(codes, moveTo)); setChosen((now) => new Set([...now].filter((code) => !codes.includes(code)))); },
          `Could not remove ${names(codes)}. Nothing was changed.`, changes)}
        description="Removing cannot be undone. To keep the location and its label for later, deactivate it instead.">
        {hiddenNote}
        {inside.length > 0 && (
          <Box sx={{ mt: 1.5, display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Typography sx={TEXT}>{`${inside.length === 1 ? '1 location is' : `${inside.length} locations are`} inside: ${names(inside)}.${onDeleteZones ? '' : ' Remove those first, one at a time.'}`}</Typography>
            {onDeleteZones && <CompactSelect label="Locations inside" active={choice} onSelect={setChoice}
              options={[{ key: '', label: 'Choose what happens to them' }, ...targets.map((code) => ({ key: `move:${code}`, label: `Move them to ${nameOf(code)}` })), { key: 'remove', label: 'Remove them too' }]} />}
          </Box>
        )}
        {changes.length > 0 && <AddressChanges changes={changes} />}
      </DecisionConfirmationModal>
    );
  }

  // ---- What can be done with one location ----------------------------------------------------------------------------------
  const menuRow = menu ? byCode.get(menu.code) : undefined;
  const act = (work: () => void) => () => { setMenu(null); work(); };
  const items: { label: string; run: () => void; critical?: boolean }[] = [];
  if (menuRow) {
    const row = menuRow;
    let host = row;
    while (host.inherited && host.parent && byCode.has(host.parent)) host = byCode.get(host.parent)!;
    if (row.active) items.push({ label: 'Print label', run: () => { setChosen(new Set([row.code])); go(true); } });
    if (onUpdateZone) items.push({ label: 'Edit', run: () => ask('edit', [row.code]) });
    if (row.active && row.placed && onShowOnMap) items.push({ label: 'Show on map', run: () => onShowOnMap(row.code) });
    if (row.active && !row.placed && onOpenEditor) items.push({ label: 'Place on map', run: () => onOpenEditor(host.code) });
    if (row.active && row.zone.type === 'bin' && !row.inherited && row.placed && onOpenEditor) items.push({ label: 'Add level or position', run: () => onOpenEditor(row.code) });
    if (onUpdateZone) items.push(row.active ? { label: 'Deactivate', run: () => deactivate([row.code]) } : { label: 'Activate', run: () => void setActive([row.code], true) });
    if (onDeleteZone || onDeleteZones) items.push({ label: 'Remove', critical: true, run: () => ask('remove', [row.code]) });
  }

  // ---- Locations ------------------------------------------------------------------------------------------------------------
  const oneOrBulk = selected.length === 1 || onSetZonesActive != null;
  const codesOf = (list: LocationRow[]) => list.map((row) => row.code);
  const allShown = selectable.length > 0 && selectable.every((row) => chosen.has(row.code));
  const active = selected.filter((row) => row.active), inactive = selected.filter((row) => !row.active);
  const presentZones = ZONE_FILTERS.filter((zone) => rows.some((row) => row.zone.zone_type === zone.type));
  const cell = { py: 0.75, px: 1, borderBottom: '0.5px solid var(--rule)', textAlign: 'left', verticalAlign: 'middle' } as const;
  const head = { ...cell, position: 'sticky', top: 0, zIndex: 1, bgcolor: 'var(--surface)', fontSize: 11.5, fontWeight: 600, color: 'var(--ink-3)', whiteSpace: 'nowrap' } as const;
  const selects = (
    <Box sx={{ display: 'grid', gridTemplateColumns: phone ? 'minmax(0, 1fr) minmax(0, 1fr)' : 'repeat(4, minmax(112px, 1fr))', gap: 1, flex: phone ? undefined : '1 1 480px', maxWidth: phone ? undefined : 640, mt: phone ? 1 : 0, '& > select': { width: '100%' } }}>
      <CompactSelect label="Status" active={filters.status} onSelect={(status) => filter({ status })} options={[{ key: 'all', label: 'Any status' }, { key: 'active', label: 'Active' }, { key: 'inactive', label: 'Inactive' }]} />
      <CompactSelect label="Map" active={filters.map} onSelect={(map) => filter({ map })} options={[{ key: 'all', label: 'On or off map' }, { key: 'placed', label: 'Placed' }, { key: 'unplaced', label: 'Not placed' }]} />
      <CompactSelect label="Label" active={filters.label} onSelect={(label) => filter({ label })} options={[{ key: 'all', label: 'Any label' }, { key: 'outstanding', label: 'Outstanding' }, { key: 'current', label: 'Current' }, { key: 'reprint', label: 'Reprint' }, { key: 'not_generated', label: 'Not generated' }]} />
      <CompactSelect label="Zone" active={filters.zone} onSelect={(zone) => filter({ zone })} options={[{ key: 'all', label: 'All zones' }, ...presentZones.map((zone) => ({ key: zone.type as string, label: zone.label as string }))]} />
    </Box>
  );
  const toolbar = (
    <Box sx={{ px: { xs: 2, md: 3 }, pt: 2, pb: 1.25, display: 'flex', flexDirection: 'column', gap: 1.25, flexShrink: 0 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <TextField size="small" value={filters.query} onChange={(event) => filter({ query: event.target.value })} placeholder="Find an address" slotProps={{ htmlInput: { 'aria-label': 'Find location' } }}
          sx={{ flex: '1 1 200px', maxWidth: phone ? undefined : 300, '& .MuiInputBase-root': { minHeight: 44, fontSize: phone ? 16 : 13, color: 'var(--ink)' }, '& input::placeholder': { color: 'var(--ink-3)', opacity: 1 }, '& .MuiOutlinedInput-notchedOutline': { borderColor: 'var(--rule-2)' } }} />
        {!phone && selects}
        {onOpenEditor && <Button variant="outlined" startIcon={<Plus size={15} />} onClick={() => onOpenEditor(undefined)} sx={{ ...BUTTON, minHeight: 44, ml: phone ? 0 : 'auto' }}>Add location</Button>}
      </Box>
      {phone && <Box component="details" sx={{ '& > summary': { minHeight: 44, boxSizing: 'border-box', py: 1.5, fontSize: 13, fontWeight: 600, color: 'var(--accent-text)', cursor: 'pointer', ...FOCUS } }}><summary>{filtering ? 'Filters · on' : 'Filters'}</summary>{selects}</Box>}
      <Box sx={{ minHeight: 44, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <Typography role="status" aria-label="Selection" sx={{ ...TEXT, mr: 'auto' }}>
          {selected.length === 0 ? `${plural(filtering ? matches.size : rows.length, 'location')}${filtering ? ' found' : ''}`
            : `${selected.length} selected${notShown(selected).length ? ` · ${notShown(selected).length} not shown` : ''}${inactive.length ? ` · ${inactive.length} inactive, not printed` : ''}`}
        </Typography>
        {selected.length > 0 && oneOrBulk && onUpdateZone && active.length > 0 && <Button variant="outlined" disabled={busy} onClick={() => deactivate(codesOf(active))} sx={BUTTON}>Deactivate</Button>}
        {selected.length > 0 && oneOrBulk && onUpdateZone && inactive.length > 0 && <Button variant="outlined" disabled={busy} onClick={() => activate(codesOf(inactive))} sx={BUTTON}>Activate</Button>}
        {selected.length > 0 && (selected.length === 1 ? onDeleteZone ?? onDeleteZones : onDeleteZones) && <Button variant="outlined" disabled={busy} onClick={() => ask('remove', codesOf(selected))} sx={{ ...BUTTON, color: 'var(--critical-text)' }}>Remove</Button>}
        {selected.length > 0 && <Button onClick={() => setChosen(new Set())} sx={BUTTON}>Clear selection</Button>}
        {outstanding.length > 0 && <Button onClick={() => setChosen(new Set(codesOf(outstanding)))} sx={{ ...BUTTON, color: 'var(--accent-text)' }}>{`Select outstanding labels · ${outstanding.length}`}</Button>}
      </Box>
    </Box>
  );
  const notices = (error || readdressedNow.length > 0) && (
    <Box sx={{ px: { xs: 2, md: 3 }, pb: 1.25, display: 'flex', flexDirection: 'column', gap: 1, flexShrink: 0 }}>
      {error && <InlineNotice tone="error" onDismiss={() => setError(null)}>{error}</InlineNotice>}
      {readdressedNow.length > 0 && (
        <InlineNotice tone="warning" role="status" onDismiss={() => setReaddressed([])}
          action={<Button variant="outlined" startIcon={<Printer size={14} />} onClick={() => { setChosen(new Set(readdressedNow)); go(true); }} sx={BUTTON}>Print updated labels</Button>}>
          {`${readdressedNow.length === 1 ? '1 location has' : `${readdressedNow.length} locations have`} a new address. Replace the old labels in the warehouse, so that nobody scans an address that has changed.`}
        </InlineNotice>
      )}
    </Box>
  );
  const nameCell = (row: LocationRow) => (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0, pl: `${Math.min(row.depth, phone ? 3 : 6) * (phone ? 14 : 22)}px` }}>
      {row.inside.length > 0 && !filtering ? (
        <IconButton aria-label={`${folded.has(row.code) ? 'Show' : 'Hide'} locations inside ${row.address}`} aria-expanded={!folded.has(row.code)}
          onClick={() => setFolded((now) => { const next = new Set(now); if (!next.delete(row.code)) next.add(row.code); return next; })} sx={{ width: phone ? 44 : 28, height: phone ? 44 : 28, ml: phone ? -1 : 0, color: 'var(--ink-3)', flexShrink: 0 }}>
          {folded.has(row.code) ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
        </IconButton>
      ) : <Box aria-hidden sx={{ width: phone ? 36 : 28, flexShrink: 0 }} />}
      <Box sx={{ minWidth: 0 }}>
        <Typography component="span" sx={{ display: 'block', fontSize: 13.5, fontWeight: row.inside.length > 0 ? 600 : 500, color: 'var(--ink)', overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>{row.address}</Typography>
        <Typography component="span" sx={{ display: 'block', fontSize: 12, color: 'var(--ink-3)', overflowWrap: 'anywhere' }}>
          {[row.zone.rack_level != null ? `Level ${row.zone.rack_level}` : row.inherited ? 'Position' : row.zone.type === 'bin' && (row.zone.rack_levels ?? 1) > 1 ? 'Rack' : TYPES[row.zone.type] ?? row.zone.type, row.inside.length > 0 && `${row.inside.length} inside`].filter(Boolean).join(' · ')}
          {row.parent && <Box component="span" sx={HIDDEN}>{` in ${byCode.get(row.parent)?.address}`}</Box>}
        </Typography>
        {phone && <Box sx={{ mt: 0.5, display: 'flex', flexWrap: 'wrap', columnGap: 1.5, rowGap: 0.25 }}><States row={row} /></Box>}
      </Box>
    </Box>
  );
  const table = (
    <Box sx={{ flex: phone ? undefined : 1, minHeight: 0, overflowY: phone ? 'visible' : 'auto', px: { xs: 1, md: 2 } }}>
      <Box component="table" aria-label="Locations" sx={{ width: '100%', borderCollapse: 'separate', borderSpacing: 0, tableLayout: 'fixed' }}>
        <Box component="thead">
          <tr>
            <Box component="th" scope="col" sx={{ ...head, width: phone ? 44 : 48, px: 0.5 }}>
              <Check label="Select all shown locations" checked={allShown} mixed={!allShown && selectable.some((row) => chosen.has(row.code))}
                onChange={() => setChosen((now) => { const next = new Set(now); for (const row of selectable) if (allShown) next.delete(row.code); else next.add(row.code); return next; })} />
            </Box>
            <Box component="th" scope="col" sx={head}>{phone ? 'Location' : 'Address'}</Box>
            {!phone && <><Box component="th" scope="col" sx={{ ...head, width: 120 }}>Status</Box><Box component="th" scope="col" sx={{ ...head, width: 130 }}>Map</Box><Box component="th" scope="col" sx={{ ...head, width: 150 }}>Label</Box></>}
            <Box component="th" scope="col" sx={{ ...head, width: 52 }}><Box component="span" sx={HIDDEN}>Actions</Box></Box>
          </tr>
        </Box>
        <tbody>
          {shown.map((row) => (
            <Box component="tr" key={row.code} data-testid={`location-row-${row.code}`} sx={{ bgcolor: chosen.has(row.code) ? 'var(--accent-ghost)' : 'transparent', '&:hover': chosen.has(row.code) ? {} : { bgcolor: 'var(--bg-2)' } }}>
              <Box component="td" sx={{ ...cell, px: 0.5 }}><Check label={`Select ${row.address}`} checked={chosen.has(row.code)} onChange={() => toggle(row.code)} /></Box>
              <Box component="td" sx={cell}>{nameCell(row)}</Box>
              {!phone && States({ row }).map((state) => <Box component="td" key={state.key} sx={cell}>{state}</Box>)}
              <Box component="td" sx={{ ...cell, px: 0.5 }}>
                <IconButton aria-label={`Actions for ${row.address}`} aria-haspopup="menu" disabled={busy} onClick={(event) => setMenu({ anchor: event.currentTarget, code: row.code })} sx={{ width: phone ? 44 : 36, height: phone ? 44 : 36, color: 'var(--ink-3)' }}><MoreHorizontal size={18} /></IconButton>
              </Box>
            </Box>
          ))}
        </tbody>
      </Box>
      {listed.length === 0 && (
        <Box sx={{ py: 6, textAlign: 'center' }}>
          <Typography sx={TEXT}>{rows.length === 0 ? 'No locations yet. Add the first one in the 2D editor.' : 'No location matches.'}</Typography>
          {rows.length > 0 && <Button onClick={() => filter(NO_FILTERS)} sx={{ ...BUTTON, color: 'var(--accent-text)' }}>Clear filters</Button>}
        </Box>
      )}
      {listed.length > limit && <Box sx={{ py: 1.5, textAlign: 'center' }}><Button onClick={() => setLimit(limit + PAGE)} sx={{ ...BUTTON, color: 'var(--accent-text)' }}>{`Show more · ${listed.length - limit} left`}</Button></Box>}
    </Box>
  );

  const printSelection = (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.25 }}>
      <Button startIcon={<ArrowLeft size={15} />} onClick={() => go(false)} sx={{ ...BUTTON, alignSelf: 'flex-start', ml: -0.75, color: 'var(--accent-text)' }}>Back to locations</Button>
      <Box component="ul" aria-label="Chosen locations" sx={{ m: 0, p: 0, listStyle: 'none', maxHeight: 220, overflowY: 'auto', border: labels.length ? '1px solid var(--rule)' : 0, borderRadius: '8px' }}>
        {labels.slice(0, PAGE).map((label) => (
          <Box component="li" key={label.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, pl: 1.25, '& + &': { borderTop: '0.5px solid var(--rule)' } }}>
            <Typography component="span" sx={{ ...TEXT, flex: 1, minWidth: 0 }}>{label.caption}</Typography>
            <IconButton aria-label={`Leave out ${label.caption}`} onClick={() => toggle(label.id)} sx={{ width: phone ? 44 : 32, height: phone ? 44 : 32, color: 'var(--ink-3)' }}><X size={14} /></IconButton>
          </Box>
        ))}
        {labels.length > PAGE && <Typography component="li" sx={{ ...TEXT, p: 1.25 }}>{`and ${labels.length - PAGE} more`}</Typography>}
      </Box>
      {inactive.length > 0 && <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>{`Left out, because inactive: ${names(codesOf(inactive))}.`}</Typography>}
      <Typography sx={{ fontSize: 12, color: 'var(--ink-3)', lineHeight: 1.5 }}>
        Scan or type the address on the label. A label counts as current once it is generated, so check the paper before you replace the old one.
      </Typography>
    </Box>
  );

  return (
    <Dialog open onClose={onClose} fullScreen={phone} maxWidth={false} aria-labelledby="locations-labels-title"
      slotProps={{ paper: { sx: { bgcolor: 'var(--surface)', backgroundImage: 'none', overflow: 'hidden', ...(phone ? {} : { width: 'min(1240px, calc(100vw - 64px))', height: 'min(820px, calc(100dvh - 64px))', borderRadius: '14px' }) } } }}>
      <Box sx={{ p: '12px 18px', px: { md: 3 }, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, borderBottom: '0.5px solid var(--rule)', flexShrink: 0 }}>
        <Typography id="locations-labels-title" component="h2" ref={title} tabIndex={-1} sx={{ fontSize: 16, fontWeight: 600, color: 'var(--ink)', outline: 'none' }}>Locations & labels</Typography>
        <IconButton autoFocus aria-label="Close locations and labels" onClick={onClose} sx={{ width: phone ? 44 : 36, height: phone ? 44 : 36, color: 'var(--ink-3)' }}><X size={16} /></IconButton>
      </Box>
      {printing ? (
        <PrintPreviewPanel items={labels} formats={formats} defaultFormatId={SINGLE_LABEL.id} emptyMessage="No locations chosen"
          onBatchPrint={(ids, formatId) => (formatId === SINGLE_LABEL.id ? onPrintSingle(ids[0]) : onBatchPrintBarcodes(ids, formatId))} onCheckFormats={onCheckLabelFormats} window={{ selection: printSelection, phone }} />
      ) : (
        <>
          <Box sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', overflowY: phone ? 'auto' : 'hidden' }}>{toolbar}{notices}{table}</Box>
          <Box sx={{ p: '12px 18px', px: { md: 3 }, borderTop: '0.5px solid var(--rule)', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2 }}>
            <Typography sx={{ fontSize: 12.5, color: 'var(--ink-3)', minWidth: 0 }}>{printable.length === 0 ? 'Select locations to print their labels.' : `${plural(printable.length, 'label')} chosen${notShown(printable).length ? ` · ${notShown(printable).length} not shown` : ''}`}</Typography>
            <Button variant="contained" disableElevation startIcon={<Printer size={15} />} disabled={printable.length === 0} onClick={() => go(true)}
              sx={{ ...BUTTON, fontSize: 13, px: 2.5, bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent-hover)' }, '&.Mui-disabled': { bgcolor: 'var(--rule)', color: 'var(--ink-4)' } }}>
              {printable.length === 0 ? 'Preview labels' : `Preview ${plural(printable.length, 'label')}`}
            </Button>
          </Box>
        </>
      )}
      <Menu open={menu != null} anchorEl={menu?.anchor} onClose={() => setMenu(null)} slotProps={{ list: { 'aria-label': `Actions for ${menuRow?.address ?? ''}`, dense: !phone }, paper: { sx: { bgcolor: 'var(--surface)', backgroundImage: 'none', border: '1px solid var(--rule)', borderRadius: '10px', minWidth: 190 } } }}>
        {items.map((item) => <MenuItem key={item.label} onClick={act(item.run)} sx={{ fontSize: 13, minHeight: phone ? 44 : 34, color: item.critical ? 'var(--critical-text)' : 'var(--ink)' }}>{item.label}</MenuItem>)}
      </Menu>
      {question}
    </Dialog>
  );
}
