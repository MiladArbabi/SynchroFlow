// apps/frontend/src/pages/problem-center/PackCycleDetail.tsx
//
// SF-PACK-PROBLEM-CENTER-UNIFICATION-001 (S4) — the Pack exception journey,
// rendered by the host inside ProblemCenterModuleFT2's detail shell
// (body → detail scroll, footer → action bar). Replaces the standalone
// PackExceptionsPanel. Server rules are unchanged and authoritative:
//   Resolve  = read-only validation (confirm:false)
//   Confirm  = the validated request, byte-identical, same operation id
//   Pickup   = one confirmed acquisition; the backend validates scope/identity
// One primary action per stage; nothing consequential is sent on mount.
//
// SF-PACK-UX-1337 (C):
//   - Replacement Finder runs in a responsive modal (full screen on phones); a
//     pending pickup keeps it open and offers only "Confirm pickup again".
//   - Stage 'ready' runs the READ-ONLY check (confirm:false) automatically, at
//     most once per operation id (an error or a retry never loops). Confirm stays
//     the one explicit, consequential action.
//   - After Confirm the module moves on to the next exception; Pack is optional.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type * as React from 'react';
import { Box, Dialog, DialogActions, DialogContent, DialogTitle, useMediaQuery, useTheme } from '@mui/material';
import { ArrowRight, Check } from 'lucide-react';
import { ActionButton, lineName, PACK_PROBLEM_LABEL, packOrderRef, type PackCycle, type PackCycleDetailParts } from '@lasyncro/problem-center';
import { axiosInstance } from 'api/axiosConfig';
import { packErrorCode } from '../../../../../modules/wms/src/ui/packSession';
import {
  acquireDraftKey, lineNeeds, packStage, resolveDraftKey, storage, useCycleWork, uuid,
  type CycleWork, type Disposition, type PackCycleStore, type ResolveBody,
} from './usePackCycleWorkspace';

const REFUSALS: Record<string, string> = {
  PROBLEM_CENTER_ACCESS_FORBIDDEN: 'You do not have Problem Center access. Ask an owner or admin.',
  PICK_RESIDUAL_MANAGEMENT_REQUIRED: 'Writing off missing stock needs an owner or admin.',
  PACK_OUTBOUND_MANAGEMENT_REQUIRED: 'Writing off a damaged item needs an owner or admin.',
  PACK_RESOLUTION_REPLAY_CONFLICT: 'This was already confirmed by someone else. Refresh.',
  PACK_EXCEPTION_ORDER_NOT_ACTIVE: 'This order is no longer waiting for resolution. Refresh.',
  PACK_EXCEPTION_BATCH_NOT_ACTIVE: 'The order’s batch is no longer active. Refresh.',
  PACK_EXCEPTION_DEPENDENCIES_REQUIRED: 'Pack recovery is not enabled for this shop.',
  PACK_REPLACEMENT_IDENTITY_INVALID: 'That item label was not accepted. Scan each item once.',
  PACK_REPLACEMENT_SCOPE_INVALID: 'Check the location and quantity, then try again.',
  PACK_REPLACEMENT_REPLAY_CONFLICT: 'This pickup was already recorded differently. Refresh.',
  PACK_RESOLUTION_BUSY: 'This order is temporarily busy. Try again.',
};
// F-09: the server rolled back and applied nothing; the same request stays valid for an explicit retry.
const resolutionBusy = (err: unknown) => packErrorCode(err) === 'PACK_RESOLUTION_BUSY';
export function packCenterMessage(err: unknown): string {
  const code = packErrorCode(err);
  if (code && REFUSALS[code]) return REFUSALS[code];
  const e = err as { response?: unknown };
  if (!e?.response) return 'No answer from the server. Nothing is resent automatically.';
  return code ? `Not accepted: ${code.replace(/_/g, ' ').toLowerCase()}.` : 'Not accepted. Refresh and try again.';
}
const definitive = (err: unknown) => !!(err as { response?: unknown })?.response;

export type PackCycleContext = {
  store: PackCycleStore;
  canManage: boolean;
  onChanged: () => void;
  onReturnToPack: (batchId: string) => void;
};

// ── shared look (module tokens) ───────────────────────────────────────────────
const EYEBROW = { fontSize: 11, fontWeight: 500, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--ink-4)' } as const;
const INPUT = {
  height: 36, px: 1.25, borderRadius: '8px', border: '1px solid var(--rule-2)', bgcolor: 'var(--surface)', color: 'var(--ink)',
  fontFamily: 'inherit', fontSize: 13, outline: 'none', boxSizing: 'border-box', width: '100%',
  '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' },
} as const;
function Block({ label, children }: { label: string; children: ReactNode }) {
  return <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}><Box sx={EYEBROW}>{label}</Box>{children}</Box>;
}
function Note({ tone = 'muted', children, testId }: { tone?: 'muted' | 'warn' | 'error' | 'ok'; children: ReactNode; testId?: string }) {
  const c = {
    muted: { b: 'var(--rule)', bg: 'var(--bg-2)', fg: 'var(--ink-2)' },
    warn: { b: 'var(--accent-border)', bg: 'var(--accent-ghost)', fg: 'var(--ink)' },
    error: { b: 'var(--critical-border)', bg: 'var(--critical-ghost)', fg: 'var(--critical-text)' },
    ok: { b: 'var(--confirm-border)', bg: 'var(--confirm-ghost)', fg: 'var(--ink)' },
  }[tone];
  return (
    <Box role={tone === 'error' ? 'alert' : 'status'} data-testid={testId}
      sx={{ fontSize: 13, lineHeight: 1.5, px: 1.5, py: 1.1, borderRadius: '8px', border: `1px solid ${c.b}`, bgcolor: c.bg, color: c.fg }}>
      {children}
    </Box>
  );
}
function TextLink({ onClick, children, disabled }: { onClick: () => void; children: ReactNode; disabled?: boolean }) {
  return (
    <Box component="button" type="button" onClick={onClick} disabled={disabled}
      sx={{ alignSelf: 'center', border: 'none', bgcolor: 'transparent', color: 'var(--ink-3)', fontFamily: 'inherit', fontSize: 12,
        textDecoration: 'underline', cursor: 'pointer', p: 0.5, '&:disabled': { opacity: 0.5, cursor: 'not-allowed' } }}>
      {children}
    </Box>
  );
}

// ── requests (server stays authoritative) ─────────────────────────────────────
function buildResolveBody(cycle: PackCycle, w: CycleWork): ResolveBody {
  const regs = cycle.outbound_registrations ?? [];
  return {
    batch_id: cycle.pick_batch_id,
    cycle_id: cycle.exception_cycle_id,
    operation_id: w.operationId,
    missing_evidence: Object.entries(w.missingEvidence).filter(([, v]) => !!v)
      .map(([source_exception_id, recount_line_id]) => ({ source_exception_id, recount_line_id })),
    ...(regs.length > 0 ? { disposition_overrides: regs.map((r) => ({ registration_id: r.registration_id, disposition: w.dispositions[r.registration_id] })) } : {}),
  };
}

// Read-only checks already started automatically, per store, by operation id (survives remounts and polls).
const autoChecked = new WeakMap<PackCycleStore, Set<string>>();
function autoCheckOnce(ctx: PackCycleContext, cycle: PackCycle, operationId: string) {
  let seen = autoChecked.get(ctx.store);
  if (!seen) { seen = new Set(); autoChecked.set(ctx.store, seen); }
  if (seen.has(operationId)) return;
  seen.add(operationId);
  void checkResolution(ctx, cycle);
}

async function checkResolution(ctx: PackCycleContext, cycle: PackCycle) {
  const { store } = ctx;
  const w = store.get(cycle);
  if (w.busy || w.pendingConfirm) return;
  const body = buildResolveBody(cycle, w);
  store.update(cycle, { busy: true, error: null });
  try {
    const { data } = await axiosInstance.post(`/api/v1/wms/problem-center/pack-orders/${cycle.lasyncro_order_id}/resolve`, { ...body, confirm: false });
    if (data?.replayed) { finish(ctx, cycle); return; } // this operation was already confirmed
    store.update(cycle, { busy: false, preview: data, checked: body });
  } catch (err) {
    // Busy: keep any earlier validated check and the operation id; Check again is explicit.
    if (resolutionBusy(err)) store.update(cycle, { busy: false, error: packCenterMessage(err) });
    else store.update(cycle, { busy: false, preview: null, checked: null, error: packCenterMessage(err) });
  }
}

function finish(ctx: PackCycleContext, cycle: PackCycle) {
  storage.remove(resolveDraftKey(ctx.store.scope, cycle.exception_cycle_id));
  ctx.store.update(cycle, { busy: false, done: true, pendingConfirm: null, error: null, receipt: { ...cycle } });
  ctx.onChanged();
}

const APPROVAL_REQUIRED = 'Approval required. An owner or admin must confirm this resolution.';

function requiresManagement(w: CycleWork) {
  const request = w.pendingConfirm ?? w.checked;
  return w.preview?.managementRequired || w.preview?.outcome === 'partial' ||
    request?.disposition_overrides?.some((d) => d.disposition === 'damaged');
}

async function confirmResolution(ctx: PackCycleContext, cycle: PackCycle) {
  const { store } = ctx;
  const w = store.get(cycle);
  if (w.busy || (!ctx.canManage && requiresManagement(w))) return;
  // Confirm sends ONLY the frozen request: the validated one, or the one whose answer was lost.
  const body = w.pendingConfirm ?? w.checked;
  if (!body || (!w.pendingConfirm && !w.preview)) return;
  storage.write(resolveDraftKey(store.scope, cycle.exception_cycle_id), body); // before sending
  store.update(cycle, { busy: true, error: null, pendingConfirm: body });
  try {
    await axiosInstance.post(`/api/v1/wms/problem-center/pack-orders/${cycle.lasyncro_order_id}/resolve`, { ...body, confirm: true });
    finish(ctx, cycle);
  } catch (err) {
    if (resolutionBusy(err)) {
      // Definitively not applied: keep the frozen request (draft + operation id) for an explicit "Confirm again".
      store.update(cycle, { busy: false, error: packCenterMessage(err) });
    } else if (definitive(err)) {
      storage.remove(resolveDraftKey(store.scope, cycle.exception_cycle_id));
      store.update(cycle, { busy: false, pendingConfirm: null, preview: null, checked: null, operationId: uuid(), error: packCenterMessage(err) });
    } else {
      store.update(cycle, { busy: false, error: 'The answer was lost. Confirm again sends the same request — it cannot be applied twice.' });
    }
  }
}

async function confirmPickup(ctx: PackCycleContext, cycle: PackCycle) {
  const { store } = ctx;
  const w = store.get(cycle);
  const f = w.finder;
  if (!f?.choice || w.acquiring) return;
  let payload = f.pending;
  if (!payload) {
    if (f.locationScan.trim() !== f.choice.location) { store.update(cycle, { acquireError: `Scan location ${f.choice.location} first.` }); return; }
    if (f.scans.length === 0) { store.update(cycle, { acquireError: f.choice.exact ? 'Scan each item label.' : 'Scan the product barcode.' }); return; }
    payload = {
      batch_id: cycle.pick_batch_id, cycle_id: cycle.exception_cycle_id, source_exception_id: f.choice.source,
      operation_id: f.operationId, confirm: true, kind: f.choice.kind, location_code: f.choice.location,
      quantity: f.choice.exact ? f.scans.length : f.quantity,
      ...(f.choice.exact ? { lsus: f.scans } : { product_barcode: f.scans[0] }),
    };
  }
  const key = acquireDraftKey(store.scope, cycle.exception_cycle_id, f.lineId);
  storage.write(key, payload); // before sending
  store.update(cycle, (cur) => ({ acquiring: true, acquireError: null, acquireNotice: null, finder: cur.finder && { ...cur.finder, pending: payload } }));
  try {
    await axiosInstance.post(`/api/v1/wms/problem-center/pack-orders/${cycle.lasyncro_order_id}/lines/${f.lineId}/replacement`, payload);
    storage.remove(key);
    store.update(cycle, { acquiring: false, finder: null, preview: null, checked: null,
      acquireNotice: `Picked up ${payload.quantity} from ${payload.location_code}. Bring it to the packer.` });
    ctx.onChanged();
  } catch (err) {
    if (definitive(err)) {
      storage.remove(key);
      store.update(cycle, (cur) => ({ acquiring: false, acquireError: packCenterMessage(err),
        finder: cur.finder && { ...cur.finder, pending: null, operationId: uuid(), scans: [], scanValue: '' } }));
    } else {
      store.update(cycle, { acquiring: false, acquireError: 'The answer was lost. Keep the item together — Confirm pickup again sends the same request.' });
    }
  }
}

// ── body ──────────────────────────────────────────────────────────────────────
type Discovery = {
  outstanding_quantity: number;
  product: { title: string | null; sku: string | null; barcode: string | null };
  open_sources: { source_exception_id: string; exception_type: string; deficit: number; acquired: number; allowed_kinds: string[] }[];
  located_original: { source_exception_id: string; location_code: string | null; reserved_for_this_order: number; acquirable: boolean; identity: { verification: string } | null }[];
  candidates: { location_code: string; available_quantity: number; acquirable: boolean; ineligible_reason: string | null; identity: { verification: string; exact_lsu_required: boolean } }[];
};

function Finder({ ctx, cycle, w }: { ctx: PackCycleContext; cycle: PackCycle; w: CycleWork }) {
  const f = w.finder!;
  const { store } = ctx;
  const [data, setData] = useState<Discovery | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const locationRef = useRef<HTMLInputElement>(null);
  const itemRef = useRef<HTMLInputElement>(null);
  const frozen = !!f.pending || w.acquiring;

  useEffect(() => { // read-only discovery
    let active = true;
    setData(null); setLoadError(null);
    axiosInstance.get(`/api/v1/wms/problem-center/pack-orders/${cycle.lasyncro_order_id}/lines/${f.lineId}/replacement`,
      { params: { batch_id: cycle.pick_batch_id } })
      .then(({ data: d }) => { if (active) setData(d); }, (err) => { if (active) setLoadError(packCenterMessage(err)); });
    return () => { active = false; };
  }, [cycle.lasyncro_order_id, cycle.pick_batch_id, f.lineId]);

  const choiceKey = f.choice ? `${f.choice.source}:${f.choice.location}` : '';
  useEffect(() => { if (choiceKey && !frozen) locationRef.current?.focus(); }, [choiceKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const setF = (patch: Partial<typeof f>) => store.update(cycle, (cur) => ({ acquireError: null, finder: cur.finder && { ...cur.finder, ...patch } }));
  const choose = (source: string, kind: string, location: string, exact: boolean) =>
    setF({ choice: { source, kind, location, exact }, operationId: uuid(), locationScan: '', scanValue: '', scans: [], quantity: 1, pending: null });
  const locationOk = !!f.choice && f.locationScan.trim() === f.choice.location;
  const addScan = () => {
    const v = f.scanValue.trim();
    if (!v || !f.choice) return;
    setF({ scans: f.choice.exact ? (f.scans.includes(v) ? f.scans : [...f.scans, v]) : [v], scanValue: '' });
  };
  const replacementSource = data?.open_sources.find((s) => s.allowed_kinds.some((k) => k.startsWith('replacement_')) && s.deficit > s.acquired);
  const replacementKind = replacementSource?.allowed_kinds.find((k) => k.startsWith('replacement_'));

  return (
    <Block label="Find the item">
      {f.pending && <Note tone="warn">A pickup is waiting for confirmation. Keep the scanned item together.</Note>}
      {!data && !loadError && <Box sx={{ fontSize: 13, color: 'var(--ink-3)' }}>Looking for stock…</Box>}
      {loadError && <Note tone="error">{loadError}</Note>}
      {data && !f.choice && (
        <Box component="ul" aria-label="Where to find it" sx={{ m: 0, p: 0, listStyle: 'none', border: '1px solid var(--rule)', borderRadius: '8px', overflow: 'hidden' }}>
          {data.located_original.filter((o) => o.location_code).map((o) => (
            <Box component="li" key={`o-${o.source_exception_id}`} sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.5, py: 1, borderBottom: '1px solid var(--rule)' }}>
              <Box sx={{ flex: 1, fontSize: 13 }}><b>{o.location_code}</b> · original spot · {o.reserved_for_this_order} reserved for this order</Box>
              {o.acquirable && <ActionButton tone="secondary" onClick={() => choose(o.source_exception_id, 'located_original', o.location_code!, o.identity?.verification === 'scan_each_lsu')}>Use</ActionButton>}
            </Box>
          ))}
          {data.candidates.map((c) => (
            <Box component="li" key={c.location_code} sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.5, py: 1, borderBottom: '1px solid var(--rule)' }}>
              <Box sx={{ flex: 1, fontSize: 13, color: c.acquirable ? 'var(--ink)' : 'var(--ink-3)' }}>
                <b>{c.location_code}</b> · {c.available_quantity} available
                {!c.acquirable && c.ineligible_reason ? ` · can’t use (${c.ineligible_reason.replace(/_/g, ' ')})` : ''}
              </Box>
              {c.acquirable && replacementSource && replacementKind && (
                <ActionButton tone="secondary" onClick={() => choose(replacementSource.source_exception_id, replacementKind, c.location_code, c.identity.exact_lsu_required)}>Use</ActionButton>
              )}
            </Box>
          ))}
          {data.candidates.length === 0 && data.located_original.every((o) => !o.location_code) && (
            <Box component="li" sx={{ px: 1.5, py: 1, fontSize: 13, color: 'var(--ink-3)' }}>No usable stock found for this product.</Box>
          )}
        </Box>
      )}
      {f.choice && (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <Box component="label" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 12, color: 'var(--ink-3)' }}>
            1. Scan location {f.choice.location}
            <Box component="input" ref={locationRef} aria-label={`Scan location ${f.choice.location}`} value={f.locationScan} disabled={frozen}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setF({ locationScan: e.target.value })}
              onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') { e.preventDefault(); itemRef.current?.focus(); } }}
              sx={{ ...INPUT, borderColor: locationOk ? 'var(--confirm-border)' : 'var(--rule-2)' }} />
          </Box>
          <Box component="label" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 12, color: 'var(--ink-3)' }}>
            2. {f.choice.exact ? 'Scan each item label' : 'Scan the product barcode'}
            <Box component="input" ref={itemRef} aria-label={f.choice.exact ? 'Scan each item label' : 'Scan the product barcode'} value={f.scanValue}
              disabled={frozen || !locationOk}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => setF({ scanValue: e.target.value })}
              onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => { if (e.key === 'Enter') { e.preventDefault(); addScan(); } }}
              sx={INPUT} />
            <Box component="span" sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
              {f.scans.length > 0 ? (f.choice.exact ? `${f.scans.length} scanned: ${f.scans.join(', ')}` : `Scanned ${f.scans[0]}`) : 'Press Enter after each scan'}
            </Box>
          </Box>
          {!f.choice.exact && (
            <Box component="label" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 12, color: 'var(--ink-3)' }}>
              Quantity
              <Box component="input" type="number" min={1} aria-label="Quantity" value={f.quantity} disabled={frozen}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setF({ quantity: Math.max(1, Number(e.target.value) || 1) })} sx={{ ...INPUT, width: 96 }} />
            </Box>
          )}
        </Box>
      )}
    </Block>
  );
}

function FinderDialog({ ctx, cycle, w }: { ctx: PackCycleContext; cycle: PackCycle; w: CycleWork }) {
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('sm'));
  const f = w.finder!;
  const { store } = ctx;
  const ready = !!f.pending || (!!f.choice && f.locationScan.trim() === f.choice.location && f.scans.length > 0);
  // A pickup whose outcome is unknown (or in flight) cannot be dismissed — only resent identically.
  const closable = !f.pending && !w.acquiring;
  const close = () => { if (closable) store.update(cycle, { finder: null, acquireError: null }); };
  return (
    <Dialog open onClose={close} fullScreen={phone} fullWidth maxWidth="sm" aria-labelledby={`finder-${cycle.exception_cycle_id}`}
      data-testid="replacement-finder-dialog">
      <DialogTitle id={`finder-${cycle.exception_cycle_id}`}>{f.choice ? `Pick up from ${f.choice.location}` : 'Find the item'}</DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        <Finder ctx={ctx} cycle={cycle} w={w} />
        {w.acquireError && <Note tone="error">{w.acquireError}</Note>}
      </DialogContent>
      <DialogActions sx={{ gap: 1, px: 2, py: 1.5, flexWrap: 'wrap' }}>
        {closable && <TextLink onClick={close}>Cancel</TextLink>}
        <ActionButton tone="primary" size="lg" disabled={w.acquiring || !ready} onClick={() => void confirmPickup(ctx, cycle)}>
          {w.acquiring ? 'Confirming…' : f.pending ? 'Confirm pickup again' : 'Confirm pickup'}
        </ActionButton>
      </DialogActions>
    </Dialog>
  );
}

function Body({ ctx, cycle }: { ctx: PackCycleContext; cycle: PackCycle }) {
  const { store } = ctx;
  const w = useCycleWork(store, cycle);
  const stage = packStage(cycle, w);
  const regs = cycle.outbound_registrations ?? [];
  const needs = lineNeeds(cycle, w);
  const locked = w.busy || !!w.pendingConfirm || w.acquiring || !!w.finder?.pending;
  // Sufficient evidence (stage 'ready'): validate automatically, read-only, once per operation id.
  const autoReady = stage === 'ready' && !w.busy && !w.error;
  useEffect(() => {
    if (autoReady) autoCheckOnce(ctx, cycle, w.operationId);
  }, [autoReady, w.operationId]); // eslint-disable-line react-hooks/exhaustive-deps
  const setDisposition = (id: string, d: Disposition) => store.update(cycle, (cur) => ({
    dispositions: { ...cur.dispositions, [id]: d }, preview: null, checked: null, operationId: uuid(), error: null,
  }));

  if (stage === 'cancelled') {
    return <Block label="Recover the set-aside item">{regs.length === 0
      ? <Note>Use the order’s cancellation task to return its stock.</Note>
      : regs.map((r) => <CancelledUnit key={r.registration_id} ctx={ctx} cycle={cycle} registration={r} />)}</Block>;
  }
  if (stage === 'done') {
    return <Note tone="ok" testId="pack-cycle-done">Resolved. Order {packOrderRef(cycle)} is back in the Pack queue — the packer scans its items again.</Note>;
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }} data-testid={`pack-cycle-${cycle.exception_cycle_id}`}>
      <Block label={cycle.lines.length > 1 ? 'Affected items' : 'Affected item'}>
        {cycle.lines.map((l) => {
          const n = needs.find((x) => x.lineId === l.lasyncro_line_item_id)!;
          const showProgress = n.required > 0 || (l.replacement_acquired ?? 0) > 0;
          return (
            <Box key={l.lasyncro_line_item_id} sx={{ display: 'flex', alignItems: 'baseline', gap: 1, fontSize: 13 }}>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Box component="span" sx={{ fontWeight: 500, color: 'var(--ink)' }}>{lineName(l)}</Box>
                <Box component="span" sx={{ color: 'var(--ink-3)' }}>{l.sku ? ` · ${l.sku}` : ''} · {PACK_PROBLEM_LABEL[l.exception_type] ?? l.exception_type}</Box>
              </Box>
              {showProgress && (
                <Box component="span" data-testid={`replacement-progress-${l.lasyncro_line_item_id}`}
                  sx={{ flex: 'none', fontSize: 12, fontWeight: 500, color: n.missing === 0 ? 'var(--confirm-ink)' : 'var(--accent-text)' }}>
                  {n.missing === 0 ? <><Check size={12} aria-hidden /> </> : null}Replacement {l.replacement_acquired ?? 0}/{Math.max(n.required, l.replacement_acquired ?? 0)}
                </Box>
              )}
            </Box>
          );
        })}
      </Block>

      {regs.length > 0 && (
        <Block label="Item condition">
          {regs.map((r) => (
            <Box key={r.registration_id} role="radiogroup" aria-label={`Condition of ${r.lasyncro_unit_id}`} sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
              <Box sx={{ fontSize: 13, color: 'var(--ink-2)' }}>{r.lasyncro_unit_id} · in {r.problem_bin_location}</Box>
              <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1 }}>
                {(['usable', 'damaged'] as const).map((d) => {
                  const on = w.dispositions[r.registration_id] === d;
                  return (
                    <Box key={d} component="button" type="button" role="radio" aria-checked={on} disabled={locked}
                      onClick={() => setDisposition(r.registration_id, d)}
                      sx={{ height: 36, borderRadius: '8px', fontFamily: 'inherit', fontSize: 13, cursor: 'pointer',
                        border: `1px solid ${on ? 'var(--accent)' : 'var(--rule-2)'}`, bgcolor: on ? 'var(--accent-ghost)' : 'transparent',
                        color: on ? 'var(--accent-text)' : 'var(--ink-2)', fontWeight: on ? 600 : 500, '&:disabled': { opacity: 0.55, cursor: 'not-allowed' } }}>
                      {d === 'usable' ? 'Usable' : 'Damaged'}
                    </Box>
                  );
                })}
              </Box>
              <Box sx={{ fontSize: 12, color: 'var(--ink-3)' }}>Usable goes back in the order. Damaged is written off.</Box>
            </Box>
          ))}
        </Block>
      )}

      {stage === 'replace' && (
        <Note>
          {needs.filter((n) => n.missing > 0).map((n) => {
            const l = cycle.lines.find((x) => x.lasyncro_line_item_id === n.lineId)!;
            return <div key={n.lineId}>{n.missing} more {lineName(l)} needed.</div>;
          })}
        </Note>
      )}

      {stage === 'pickup' && w.finder && <FinderDialog ctx={ctx} cycle={cycle} w={w} />}
      {w.acquireNotice && stage !== 'pickup' && <Note tone="ok">{w.acquireNotice}</Note>}

      {(stage === 'review' || stage === 'confirm_uncertain') && w.preview && (
        <Block label="Resolution check">
          <Note tone={requiresManagement(w) && !ctx.canManage ? 'warn' : 'muted'}>
            {w.preview.outcome === 'full' ? 'The full order can be packed after Confirm.' : 'The order would ship with fewer items (owner/admin decision).'}
            {w.preview.targets.map((t) => {
              const l = cycle.lines.find((x) => x.lasyncro_line_item_id === t.lineId);
              return <div key={t.lineId}>{l ? lineName(l) : 'Item'}: pack {t.approvedTarget}{t.remainingDeficit > 0 ? ` · ${t.remainingDeficit} still short` : ''}</div>;
            })}
            {w.preview.dispositions.map((d) => (
              <div key={d.registrationId}>Set-aside item: {d.disposition === 'damaged' ? 'written off as damaged' : 'goes back in the order'}</div>
            ))}
          </Note>
          {w.preview.missingLossEvidenceRequired.map((source) => (
            <Box key={source} sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
              <Box component="label" sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
                Missing stock needs a reviewed recount
                <Box component="select" aria-label="Reviewed missing-stock recount" value={w.missingEvidence[source] ?? ''} disabled={locked || !ctx.canManage}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) => store.update(cycle, (cur) => ({
                    missingEvidence: { ...cur.missingEvidence, [source]: e.target.value }, preview: null, checked: null, operationId: uuid() }))}
                  sx={{ ...INPUT, mt: 0.5 }}>
                  <option value="">Choose a reviewed recount</option>
                  {(cycle.recount_candidates ?? []).filter((c) => c.source_exception_id === source).map((c) => (
                    <option key={c.recount_line_id} value={c.recount_line_id}>{c.location_code} · {Math.abs(c.variance)} missing · {new Date(c.counted_at).toLocaleDateString()}</option>
                  ))}
                </Box>
              </Box>
              <Box component="a" href="/wms?warehouseFocus=count" sx={{ fontSize: 12, color: 'var(--accent-text)' }}>Open warehouse recount</Box>
            </Box>
          ))}
        </Block>
      )}
    </Box>
  );
}

// ── footer: exactly one primary action for the current stage ───────────────────
function Footer({ ctx, cycle }: { ctx: PackCycleContext; cycle: PackCycle }) {
  const { store, canManage } = ctx;
  const w = useCycleWork(store, cycle);
  const stage = packStage(cycle, w);
  const regs = cycle.outbound_registrations ?? [];
  const waitingManager = !canManage && requiresManagement(w);
  const error = w.error ?? (stage === 'pickup' ? null : w.acquireError);
  const needs = lineNeeds(cycle, w);
  const firstShort = needs.find((n) => n.missing > 0);
  const isMissingLine = (lineId: string) => {
    const l = cycle.lines.find((x) => x.lasyncro_line_item_id === lineId);
    return !!l && (l.defect_units ?? []).length === 0 && !regs.some((r) => r.lasyncro_line_item_id === lineId);
  };

  let primary: ReactNode = null;
  let secondary: ReactNode = null;
  let hint: ReactNode = null;
  switch (stage) {
    case 'done':
      // 1337 (C): optional — the module already moved on to the next exception.
      secondary = <TextLink onClick={() => ctx.onReturnToPack(cycle.pick_batch_id)}>Open in Pack</TextLink>;
      break;
    case 'cancelled':
      hint = 'Scan the set-aside item above to record its recovery.';
      break;
    case 'confirm_uncertain':
      if (waitingManager) { hint = APPROVAL_REQUIRED; break; }
      hint = 'The last Confirm got no answer. Confirm again sends the same request; it cannot be applied twice.';
      primary = <ActionButton tone="primary" size="lg" disabled={w.busy} onClick={() => void confirmResolution(ctx, cycle)}>{w.busy ? 'Confirming…' : 'Confirm again'}</ActionButton>;
      break;
    case 'review': {
      const p = w.preview!;
      if (waitingManager) hint = APPROVAL_REQUIRED;
      else if (p.missingLossEvidenceRequired.length > 0) hint = 'Choose the reviewed recount, then check again.';
      else primary = <ActionButton tone="primary" size="lg" disabled={w.busy} onClick={() => void confirmResolution(ctx, cycle)}>{w.busy ? 'Confirming…' : 'Confirm'}</ActionButton>;
      if (!primary && p.missingLossEvidenceRequired.length > 0 && canManage) {
        primary = <ActionButton tone="primary" size="lg" disabled={w.busy || p.missingLossEvidenceRequired.some((s) => !w.missingEvidence[s])} onClick={() => void checkResolution(ctx, cycle)}>Check again</ActionButton>;
      }
      secondary = <TextLink disabled={w.busy} onClick={() => store.update(cycle, { preview: null, checked: null, operationId: uuid() })}>Change</TextLink>;
      break;
    }
    case 'pickup':
      // The pickup itself (and its error) lives in the Replacement Finder modal.
      hint = 'Finish the pickup in the Replacement Finder.';
      break;
    case 'condition':
      hint = 'Check the set-aside item and choose its condition.';
      primary = <ActionButton tone="primary" size="lg" disabled onClick={() => undefined}>Check resolution</ActionButton>;
      break;
    case 'replace':
      primary = <ActionButton tone="primary" size="lg" disabled={w.busy}
        onClick={() => store.update(cycle, { acquireError: null, acquireNotice: null, finder: { lineId: firstShort!.lineId, choice: null, operationId: uuid(), locationScan: '', scanValue: '', scans: [], quantity: 1, pending: null } })}>
        {isMissingLine(firstShort!.lineId) ? 'Find the item' : 'Find replacement'}<ArrowRight size={14} aria-hidden />
      </ActionButton>;
      if (isMissingLine(firstShort!.lineId)) {
        secondary = <TextLink disabled={w.busy} onClick={() => void checkResolution(ctx, cycle)}>Resolve without it</TextLink>;
      }
      break;
    case 'ready':
      // Runs automatically once; the button is the explicit retry after an error.
      primary = <ActionButton tone="primary" size="lg" disabled={w.busy} onClick={() => void checkResolution(ctx, cycle)}>
        {w.busy ? 'Checking…' : w.error ? 'Check again' : 'Check resolution'}
      </ActionButton>;
      break;
  }

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }} data-testid="pack-cycle-footer" data-stage={stage}>
      {error && <Note tone="error">{error}</Note>}
      {hint && <Box sx={{ fontSize: 13, lineHeight: 1.5, color: 'var(--ink-2)' }}>{hint}</Box>}
      {primary && <Box data-testid="pack-primary" sx={{ display: 'flex', flexDirection: 'column' }}>{primary}</Box>}
      {secondary}
    </Box>
  );
}

// ── cancelled order: set-aside unit recovery (existing endpoint) ───────────────
function CancelledUnit({ ctx, cycle, registration: r }: {
  ctx: PackCycleContext; cycle: PackCycle; registration: NonNullable<PackCycle['outbound_registrations']>[number];
}) {
  const key = `lasyncro:pack-cancelled-recovery:v2:${ctx.store.scope.shopId}:${ctx.store.scope.userId}:${r.registration_id}`;
  const [draft] = useState(() => storage.read<{ operation_id: string; disposition: Disposition }>(key));
  const operation = useRef(draft?.operation_id ?? uuid());
  const inFlight = useRef(false);
  const [scan, setScan] = useState('');
  const [disposition, setDisposition] = useState<Disposition>(draft?.disposition ?? 'usable');
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(!!draft);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const confirm = async () => {
    if (inFlight.current || scan.trim() !== r.lasyncro_unit_id) return;
    const body = { operation_id: operation.current, disposition };
    inFlight.current = true; setBusy(true); setError(null);
    try {
      storage.write(key, body);
      await axiosInstance.post(`/api/v1/wms/problem-center/pack-outbound/${r.registration_id}/recover-cancelled`, body);
      storage.remove(key);
      setDone(true); ctx.onChanged();
    } catch (err) {
      if (definitive(err)) storage.remove(key);
      setUncertain(!definitive(err)); setError(packCenterMessage(err));
    } finally { inFlight.current = false; setBusy(false); }
  };
  if (done) return <Note tone="ok">Recovery recorded. Follow the cancellation task to return usable stock.</Note>;
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }} data-cycle={cycle.exception_cycle_id}>
      <Box sx={{ fontSize: 13 }}>{r.lasyncro_unit_id} · in {r.problem_bin_location}</Box>
      <Box component="input" aria-label="Scan the set-aside item label" placeholder="Scan the item label" value={scan} disabled={busy}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setScan(e.target.value)} sx={INPUT} />
      <Box component="select" aria-label="Condition" value={disposition} disabled={busy || uncertain}
        onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setDisposition(e.target.value as Disposition)} sx={INPUT}>
        <option value="usable">Usable — return through cancellation recovery</option>
        {ctx.canManage && <option value="damaged">Damaged — write off (owner/admin)</option>}
      </Box>
      {uncertain && <Note tone="warn">The previous answer was lost. Confirm sends the same recovery again.</Note>}
      {error && <Note tone="error">{error}</Note>}
      <ActionButton tone="primary" disabled={busy || scan.trim() !== r.lasyncro_unit_id || (disposition === 'damaged' && !ctx.canManage)} onClick={() => void confirm()}>
        Confirm recovery
      </ActionButton>
    </Box>
  );
}

/** The host render-prop: body → module detail scroll, footer → module action bar. */
export function packCycleDetailParts(ctx: PackCycleContext, cycle: PackCycle): PackCycleDetailParts {
  return {
    body: <Body key={`b:${cycle.exception_cycle_id}`} ctx={ctx} cycle={cycle} />,
    footer: <Footer key={`f:${cycle.exception_cycle_id}`} ctx={ctx} cycle={cycle} />,
  };
}
