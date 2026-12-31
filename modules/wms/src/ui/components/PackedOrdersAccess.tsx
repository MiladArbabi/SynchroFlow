// modules/wms/src/ui/components/PackedOrdersAccess.tsx
import { orderReference } from '@lasyncro/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography } from '@mui/material';
import type { PackInvoicePrintOutcome } from '../pages/PackSessionPage.js';
import { ParcelMeasurementPrompt, type MissingMeasurement } from './ParcelMeasurementPrompt.js';

/**
 * SF-PACK-B2-1-IMPL-C2-PACKED-INVOICE-ACCESS-005 — Packed orders / invoice reprint.
 *
 * Read-only discovery of the tenant's packed (not yet shipped) orders from the server
 * (GET /wms/outbound/handoff-queue, wms:read) and an EXPLICIT per-order reprint of the order's
 * existing invoice job (GET /wms/orders/:id/invoice, same permission; never creates a job).
 *
 * - Nothing is fetched until the operator opens the list; nothing is ever printed automatically.
 * - It never opens, resumes or writes a Pack session, scan, label or commercial event.
 * - A failed discovery read shows its error with Retry; stale rows are never shown as authority.
 *
 * SF-PACK-B2-1-SAFE-CUTOVER-009 — label recovery per packed order (optional props):
 * - Opening a row's label panel, "Recheck" and returning to the window only READ the server's label status
 *   (GET …/label-purchase). A read never buys a label.
 * - "Generate label" appears only when the server says the order is eligible AND this user may buy
 *   (can_generate). The purchase route re-checks everything under its lock.
 * - "Check label status" calls the purchase-free reconciliation endpoint (carrier lookup only).
 * - A request whose answer is lost is never repeated automatically: the panel says the outcome is unknown and
 *   offers Recheck (a read).
 */
export interface PackedOrderSummary {
  lasyncro_order_id: string;
  external_order_id?: string | null;
  external_order_name?: string | null;
  packed_at?: string | null;
  /** S5.4: 'partially_shipped' = some packages already handed to the carrier. */
  dispatch_status?: 'packed' | 'partially_shipped';
  /** Commercially cancelled. A warning only: a departure that happened is still recorded. */
  order_cancelled?: boolean;
  /** S5.4: closed packages with their departure (null = still here). */
  parcels?: Array<{ parcel_id: string; sequence: number; departed_at: string | null; departure_source?: 'carrier' | 'operator' | null }>;
}

/** S5.2: one order's packages confirmed as handed to the carrier. */
export interface HandoverItem { lasyncro_order_id: string; parcel_ids: string[] }
export interface HandoverResult { lasyncro_order_id: string; ok: boolean; status?: string; error?: string; message?: string; remaining?: number }

export interface PackedLabelStatus {
  label: {
    status: 'existing' | 'eligible' | 'blocked' | 'in_progress' | 'reconciliation_required' | 'not_packed' | 'not_found';
    code?: string; message?: string; fix_in?: 'carrier_settings' | 'order' | 'none';
    tracking_number?: string | null; label_url?: string | null; shipment_tracking_id?: string | null; attempt_state?: string; lookup_allowed?: boolean;
    /** S3: LABEL_MEASUREMENTS_MISSING names the package and what is missing. */
    detail?: { parcel_id?: string; parcel_sequence?: number; missing?: MissingMeasurement[] };
  };
  can_generate?: boolean;
  can_edit_carrier_settings?: boolean;
  /** S4: this user may attach a label bought outside SynchroFlow (wms:label:reconcile). Advisory; the server re-checks. */
  can_attach_external?: boolean;
  /** S3 C03: one entry per package (parcel mode). */
  parcels?: Array<{ parcel_id: string; parcel_sequence: number; shipment_tracking_id?: string | null;
    label: { status: string; tracking_number?: string | null } }>;
}

export interface PackedOrdersAccessProps {
  requestedOrderId?: string | null;
  requestedParcelId?: string | null;
  onFetchPackedOrders: () => Promise<PackedOrderSummary[]>;
  /** Must be an explicit operator reprint of the existing invoice job. */
  onReprintInvoice: (orderId: string) => Promise<PackInvoicePrintOutcome | void>;
  /** Read-only label status (GET …/label-purchase). Never purchases. */
  onFetchLabelStatus?: (orderId: string) => Promise<PackedLabelStatus>;
  /** Explicit purchase request (POST …/generate-label); the server re-checks eligibility under its lock. */
  onGenerateLabel?: (orderId: string) => Promise<{ labelUrl?: string | null } | void>;
  /** Purchase-free reconciliation (POST …/label-purchase/reconcile): carrier lookup only. */
  onReconcileLabel?: (orderId: string) => Promise<unknown>;
  onOpenCarrierSettings?: () => void;
  /** S3: record the package's actual weight / size (asked only when unknown); then the label is requested. */
  onRecordParcelMeasurement?: (orderId: string, parcelId: string, m: { weight_g?: number; length_mm?: number; width_mm?: number; height_mm?: number }) => Promise<void>;
  /** S3 C04: print / open the label SynchroFlow stored for this shipment. Never buys. */
  onOpenLabel?: (orderId: string, shipmentTrackingId: string) => Promise<unknown>;
  /** S4: attach a label bought outside SynchroFlow to one package (POST …/parcels/:id/external-label). Never buys. */
  onAttachExternalLabel?: (orderId: string, parcelId: string, body: ExternalLabelInput) => Promise<unknown>;
  /** S5.2: authorized manual handover (POST /outbound/handover) — one package, an order, or several orders. */
  onConfirmHandover?: (items: HandoverItem[]) => Promise<HandoverResult[]>;
}

export interface ExternalLabelInput { tracking_number: string; carrier: string; tracking_url?: string | null; label_url?: string | null; reason: string }

/**
 * C2-006 — every returned order stays reachable (no truncation). Newest packed first by the
 * server's packed_at; ties break by order id; orders without a timestamp go last.
 */
const packedTime = (o: PackedOrderSummary) => {
  const t = o.packed_at ? Date.parse(o.packed_at) : NaN;
  return Number.isNaN(t) ? -Infinity : t;
};
const newestFirst = (a: PackedOrderSummary, b: PackedOrderSummary) => {
  const ta = packedTime(a);
  const tb = packedTime(b);
  if (ta !== tb) return tb > ta ? 1 : -1;
  return a.lasyncro_order_id < b.lasyncro_order_id ? -1 : a.lasyncro_order_id > b.lasyncro_order_id ? 1 : 0;
};
const normalize = (s: string) => s.trim().replace(/^#/, '').toLowerCase();
const matches = (o: PackedOrderSummary, q: string) =>
  normalize(o.external_order_name ?? '').includes(q) || normalize(o.external_order_id ?? '').includes(q) || o.lasyncro_order_id.toLowerCase().startsWith(q);

type RowState = 'requesting' | 'dispatched' | 'opened' | 'requested' | 'failed';
const ROW_TEXT: Record<RowState, string> = {
  requesting: 'Requesting invoice…',
  dispatched: 'Invoice sent to the printer. Paper printing is not confirmed.',
  opened: 'Invoice opened. Delivery to a printer is not confirmed.',
  requested: 'Invoice requested.',
  failed: 'The invoice could not be printed. It may not have reached the printer.',
};
const stateFor = (outcome: PackInvoicePrintOutcome | void): RowState =>
  !outcome || outcome.status === 'skipped' ? 'requested' : outcome.status;

type LabelPanel =
  | { phase: 'loading' }
  | { phase: 'ready'; data: PackedLabelStatus; notice?: string }
  | { phase: 'acting' ; data: PackedLabelStatus }
  | { phase: 'unknown'; message: string }
  | { phase: 'error'; message: string };

const UNCONFIRMED = 'Shipping label status unconfirmed — reconciliation required.';
const noResponse = (err: unknown) => !(err as { response?: unknown })?.response;
const serverMessage = (err: unknown) => {
  const e = err as { response?: { data?: { message?: string; error?: string } }; message?: string };
  return e?.response?.data?.message ?? e?.response?.data?.error ?? e?.message ?? 'Request failed';
};

const errorText = (err: unknown) => {
  const e = err as { response?: { data?: { error?: string } }; message?: string };
  return e?.response?.data?.error ?? e?.message ?? 'Request failed';
};

export default function PackedOrdersAccess({
  requestedOrderId,
  requestedParcelId,
  onFetchPackedOrders, onReprintInvoice, onFetchLabelStatus, onGenerateLabel, onReconcileLabel, onOpenCarrierSettings, onRecordParcelMeasurement,
  onOpenLabel,
  onAttachExternalLabel,
  onConfirmHandover,
}: PackedOrdersAccessProps) {
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<{ data: PackedOrderSummary[] | null; loading: boolean; error: string | null }>(
    { data: null, loading: false, error: null });
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [query, setQuery] = useState('');
  const requestRef = useRef(0);
  const requestedRef = useRef<string | null>(null);
  const inFlight = useRef(new Set<string>());

  const load = useCallback(async () => {
    const id = ++requestRef.current;
    setRead({ data: null, loading: true, error: null });
    try {
      const orders = await onFetchPackedOrders();
      if (id !== requestRef.current) return;
      const seen = new Set<string>();
      const unique = (orders ?? []).filter((o) => o?.lasyncro_order_id && !seen.has(o.lasyncro_order_id) && seen.add(o.lasyncro_order_id));
      setRead({ data: unique.sort(newestFirst), loading: false, error: null });
    } catch (err) {
      if (id !== requestRef.current) return;
      setRead({ data: null, loading: false, error: errorText(err) });
    }
  }, [onFetchPackedOrders]);
  useEffect(() => {
    if (!requestedOrderId || requestedRef.current === requestedOrderId) return;
    requestedRef.current = requestedOrderId;
    setOpen(true);
    setQuery(requestedOrderId);
    void load();
  }, [requestedOrderId, load]);

  const reprint = async (orderId: string) => {
    if (inFlight.current.has(orderId)) return; // double-click guard
    inFlight.current.add(orderId);
    setRows((r) => ({ ...r, [orderId]: 'requesting' }));
    try {
      const outcome = await onReprintInvoice(orderId);
      setRows((r) => ({ ...r, [orderId]: stateFor(outcome) }));
    } catch {
      setRows((r) => ({ ...r, [orderId]: 'failed' }));
    } finally {
      inFlight.current.delete(orderId);
    }
  };

  // ── label recovery (reads are the only automatic requests) ───────────────────
  const [labels, setLabels] = useState<Record<string, LabelPanel>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const labelReads = useRef<Record<string, number>>({});
  const labelActing = useRef(new Set<string>());
  const readLabel = useCallback(async (orderId: string, notice?: string) => {
    if (!onFetchLabelStatus) return;
    const id = (labelReads.current[orderId] ?? 0) + 1;
    labelReads.current[orderId] = id;
    setLabels((l) => ({ ...l, [orderId]: { phase: 'loading' } }));
    try {
      const data = await onFetchLabelStatus(orderId);
      if (labelReads.current[orderId] !== id) return;
      setLabels((l) => ({ ...l, [orderId]: { phase: 'ready', data, notice } }));
    } catch (err) {
      if (labelReads.current[orderId] !== id) return;
      setLabels((l) => ({ ...l, [orderId]: { phase: 'error', message: serverMessage(err) } }));
    }
  }, [onFetchLabelStatus]);

  // Returning to the window (e.g. from Settings → Carriers) re-reads every open label panel. Reads only.
  const labelsRef = useRef(labels);
  labelsRef.current = labels;
  useEffect(() => {
    if (!open || !onFetchLabelStatus) return undefined;
    const onFocus = () => {
      for (const [orderId, panel] of Object.entries(labelsRef.current)) {
        if (panel.phase !== 'acting' && !labelActing.current.has(orderId)) void readLabel(orderId);
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [open, onFetchLabelStatus, readLabel]);

  const act = async (orderId: string, data: PackedLabelStatus, kind: 'generate' | 'reconcile') => {
    const fn = kind === 'generate' ? onGenerateLabel : onReconcileLabel;
    if (!fn || labelActing.current.has(orderId)) return; // double-click guard
    labelActing.current.add(orderId);
    setLabels((l) => ({ ...l, [orderId]: { phase: 'acting', data } }));
    try {
      await fn(orderId); // C04: never opens the carrier URL; the refreshed row prints the stored document.
      await readLabel(orderId);
    } catch (err) {
      if (noResponse(err)) {
        // The server may or may not have acted. Never repeat automatically; only a read may follow.
        setLabels((l) => ({ ...l, [orderId]: { phase: 'unknown',
          message: 'The label request outcome is unknown. Recheck the label status before doing anything else — it never buys a label.' } }));
      } else {
        await readLabel(orderId, serverMessage(err));
      }
    } finally {
      labelActing.current.delete(orderId);
    }
  };

  // S4: attach a label bought elsewhere (one package). An explicit, single submit; the result is re-read.
  const [attachFor, setAttachFor] = useState<string | null>(null);
  const [attach, setAttach] = useState<ExternalLabelInput>({ tracking_number: '', carrier: '', tracking_url: '', label_url: '', reason: '' });
  const [attachError, setAttachError] = useState<string | null>(null);
  const attachBusy = useRef(false);
  // Packages that still have no label; each one gets its own attach action (one label per package).
  const attachTargets = (data: PackedLabelStatus): Array<{ parcel_id: string; parcel_sequence: number | null }> => {
    const ps = (data.parcels ?? []).filter((p) => !p.shipment_tracking_id && p.label.status !== 'existing');
    if (ps.length) return ps.map((p) => ({ parcel_id: p.parcel_id, parcel_sequence: (data.parcels ?? []).length > 1 ? p.parcel_sequence : null }));
    const only = data.label.detail?.parcel_id;
    return only ? [{ parcel_id: only, parcel_sequence: null }] : [];
  };
  const submitAttach = async (orderId: string, parcelId: string) => {
    if (!onAttachExternalLabel || attachBusy.current) return;
    attachBusy.current = true;
    setAttachError(null);
    try {
      await onAttachExternalLabel(orderId, parcelId, {
        tracking_number: attach.tracking_number.trim(), carrier: attach.carrier.trim(), reason: attach.reason.trim(),
        tracking_url: attach.tracking_url?.trim() || null, label_url: attach.label_url?.trim() || null });
      setAttachFor(null);
      setAttach({ tracking_number: '', carrier: '', tracking_url: '', label_url: '', reason: '' });
      await readLabel(orderId);
    } catch (err) {
      setAttachError(noResponse(err) ? 'The outcome is unknown. Recheck the label status before trying again.' : serverMessage(err));
    } finally {
      attachBusy.current = false;
    }
  };
  const attachControl = (orderId: string, title: string, data: PackedLabelStatus) => {
    const targets = data.can_attach_external && onAttachExternalLabel ? attachTargets(data) : [];
    if (!targets.length) return null;
    const open = targets.find((t) => attachFor === `${orderId}:${t.parcel_id}`);
    if (!open) {
      return (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          {targets.map((t) => {
            const which = t.parcel_sequence == null ? '' : `, package ${t.parcel_sequence}`;
            return <Button key={t.parcel_id} size="small" aria-label={`Attach a label bought elsewhere for ${title}${which}`}
              onClick={() => { setAttachFor(`${orderId}:${t.parcel_id}`); setAttachError(null); }}>
              {t.parcel_sequence == null ? 'Attach a label bought elsewhere' : `Attach a label bought elsewhere (package ${t.parcel_sequence})`}</Button>;
          })}
        </Box>
      );
    }
    const parcelId = open.parcel_id;
    const valid = attach.tracking_number.trim() && attach.carrier.trim() && attach.reason.trim()
      && (!attach.label_url?.trim() || /^https:\/\//i.test(attach.label_url.trim()))
      && (!attach.tracking_url?.trim() || /^https:\/\//i.test(attach.tracking_url.trim()));
    const field = (k: keyof ExternalLabelInput, label: string, required = false) => (
      <TextField size="small" label={label} required={required} value={attach[k] ?? ''} inputProps={{ 'aria-label': label }}
        onChange={(e) => setAttach((a) => ({ ...a, [k]: e.target.value }))} />
    );
    return (
      <Box data-testid="external-label-form" sx={{ display: 'grid', gap: 1, mt: 1 }}>
        {field('tracking_number', 'Tracking number', true)}
        {field('carrier', 'Carrier', true)}
        {field('tracking_url', 'Tracking link (https, optional)')}
        {field('label_url', 'Label PDF link (https, optional)')}
        {field('reason', 'Why it was bought elsewhere', true)}
        {attachError && <Typography role="alert" sx={{ fontSize: 12, color: 'var(--critical-ink)' }}>{attachError}</Typography>}
        <Box sx={{ display: 'flex', gap: 1 }}>
          <Button size="small" variant="contained" disabled={!valid} onClick={() => void submitAttach(orderId, parcelId)}>Attach label</Button>
          <Button size="small" onClick={() => setAttachFor(null)}>Cancel</Button>
        </Box>
      </Box>
    );
  };

  const renderLabel = (orderId: string, title: string) => {
    const panel = labels[orderId];
    if (!panel) return null;
    const recheck = (
      <Button size="small" onClick={() => void readLabel(orderId)} aria-label={`Recheck label status for ${title}`}>Recheck</Button>
    );
    if (panel.phase === 'loading') return <Typography role="status" sx={{ fontSize: 12 }}>Checking label status…</Typography>;
    if (panel.phase === 'error') return <Alert severity="error" action={recheck}>{`Label status could not be read: ${panel.message}`}</Alert>;
    if (panel.phase === 'unknown') return <Alert severity="warning" action={recheck}>{panel.message}</Alert>;
    const { data } = panel;
    const busy = panel.phase === 'acting';
    const l = data.label;
    const notice = panel.phase === 'ready' && panel.notice ? <Typography sx={{ fontSize: 12, color: 'var(--critical-ink)' }}>{panel.notice}</Typography> : null;
    const ready = (data.parcels ?? []).filter((p) => p.label.status === 'existing' && p.shipment_tracking_id);
    const printOne = (p: { shipment_tracking_id?: string | null }) => void onOpenLabel?.(orderId, p.shipment_tracking_id as string);
    // C03: every package label of the order; more than one is behind a single "Show" (progressive disclosure).
    const parcelLabels = ready.length === 0 || !onOpenLabel ? null : (
      <Box data-testid="packed-parcel-labels" sx={{ display: 'grid', gap: 0.5 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <Typography sx={{ fontSize: 12, flex: 1 }}>
            {ready.length === 1 && (data.parcels ?? []).length === 1
              ? `Label ready${ready[0].label.tracking_number ? ` · ${ready[0].label.tracking_number}` : ''}`
              : `${ready.length} of ${(data.parcels ?? []).length} package labels ready`}
          </Typography>
          {ready.length === 1 && (data.parcels ?? []).length === 1
            ? <Button size="small" variant="outlined" aria-label={`Print label for ${title}`} onClick={() => printOne(ready[0])}>Print label</Button>
            : <Button size="small" aria-expanded={!!expanded[orderId]} onClick={() => setExpanded((x) => ({ ...x, [orderId]: !x[orderId] }))}>
                {expanded[orderId] ? 'Hide' : 'Show'}</Button>}
        </Box>
        {expanded[orderId] && ready.length + (data.parcels ?? []).length > 1 && ready.map((p) => (
          <Box key={p.parcel_id} data-testid="packed-parcel-label" sx={{ display: 'flex', alignItems: 'center', gap: 1, pl: 1 }}>
            <Typography sx={{ fontSize: 12, flex: 1 }}>{`Package ${p.parcel_sequence}${p.label.tracking_number ? ` · ${p.label.tracking_number}` : ''}`}</Typography>
            <Button size="small" variant="outlined" aria-label={`Print label for ${title}, package ${p.parcel_sequence}`} onClick={() => printOne(p)}>Print</Button>
          </Box>
        ))}
      </Box>
    );
    if (l.status === 'existing' && parcelLabels) return parcelLabels;
    if (l.status === 'existing') {
      return (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <Typography sx={{ fontSize: 12, flex: 1 }}>{`Label ready${l.tracking_number ? ` · ${l.tracking_number}` : ''}`}</Typography>
          {l.shipment_tracking_id && onOpenLabel && (
            <Button size="small" variant="outlined" aria-label={`Print label for ${title}`}
              onClick={() => void onOpenLabel(orderId, l.shipment_tracking_id as string)}>Print label</Button>
          )}
        </Box>
      );
    }
    if (l.status === 'eligible') {
      return (
        <Box sx={{ display: 'grid', gap: 0.5 }}>
          {notice}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
            <Typography sx={{ fontSize: 12, flex: 1 }}>{data.can_generate ? 'No label yet. This order can get one.' : 'No label yet. You do not have permission to buy labels.'}</Typography>
            {data.can_generate && onGenerateLabel && (
              <Button size="small" variant="contained" disabled={busy} aria-label={`Generate label for ${title}`}
                onClick={() => void act(orderId, data, 'generate')}>{busy ? 'Requesting…' : 'Generate label'}</Button>
            )}
          </Box>
        </Box>
      );
    }
    if (l.status === 'blocked' && l.code === 'LABEL_PURCHASE_DISABLED') {
      // UX-CORRECTION-029: label buying is off for this deployment — neutral, and no action can change it here.
      return (
        <Box>
          <Typography role="status" data-testid="packed-label-external" sx={{ fontSize: 12, color: 'var(--ink-2)' }}>
            Shipping label: created outside SynchroFlow, in Shopify or your carrier&apos;s tool.
          </Typography>
          {parcelLabels}
          {attachControl(orderId, title, data)}
        </Box>
      );
    }
    if (l.status === 'blocked' && l.code === 'LABEL_MEASUREMENTS_MISSING' && l.detail?.parcel_id && Array.isArray(l.detail.missing)
        && data.can_generate && onGenerateLabel && onRecordParcelMeasurement) {
      const parcelId = l.detail.parcel_id;
      return (
        <Alert severity="warning" action={recheck}>
          {parcelLabels}
          {l.message}
          <ParcelMeasurementPrompt parcelSequence={Number(l.detail.parcel_sequence ?? 1)} missing={l.detail.missing}
            onSubmit={async (m) => { await onRecordParcelMeasurement(orderId, parcelId, m); await act(orderId, data, 'generate'); }} />
          {notice}
        </Alert>
      );
    }
    if (l.status === 'blocked') {
      const settings = l.fix_in === 'carrier_settings';
      return (
        <Alert severity={l.fix_in === 'none' ? 'warning' : 'error'} action={recheck}>
          {l.message}
          {settings && (data.can_edit_carrier_settings && onOpenCarrierSettings
            ? <Box component="span"> <Button size="small" onClick={onOpenCarrierSettings}>Open Carrier Settings</Button></Box>
            : ' Ask an owner or admin to update Carrier Settings.')}
          {notice}
          {parcelLabels}
          {attachControl(orderId, title, data)}
        </Alert>
      );
    }
    if (l.status === 'in_progress') {
      return <Alert severity="info" action={recheck}>A label purchase for this order is in progress. Recheck shortly — no second label is bought.</Alert>;
    }
    if (l.status === 'reconciliation_required') {
      return (
        <Alert severity="warning" action={l.lookup_allowed && onReconcileLabel ? (
          <Button size="small" color="inherit" disabled={busy} aria-label={`Check label status for ${title}`}
            onClick={() => void act(orderId, data, 'reconcile')}>{busy ? 'Checking…' : 'Check label status'}</Button>
        ) : recheck}>
          {UNCONFIRMED}
          {!l.lookup_allowed && ' An owner or admin must resolve this label purchase before another label can be bought.'}
          {notice}
        </Alert>
      );
    }
    return <Alert severity="info" action={recheck}>{l.status === 'not_packed' ? 'This order is no longer packed.' : 'Order not found.'}</Alert>;
  };

  // ── S5.2 manual handover ────────────────────────────────────────────────────
  const [handoverNote, setHandoverNote] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [bulkConfirm, setBulkConfirm] = useState(false);
  const handoverBusy = useRef(false);
  const waiting = (o: PackedOrderSummary) => (o.parcels ?? []).filter((p) => !p.departed_at);
  const handover = async (items: HandoverItem[]) => {
    if (!onConfirmHandover || handoverBusy.current || items.length === 0) return;
    handoverBusy.current = true;
    try {
      const results = await onConfirmHandover(items);
      setHandoverNote((n) => {
        const next = { ...n };
        for (const r of results) {
          next[r.lasyncro_order_id] = r.ok
            ? { ok: true, text: r.status === 'shipped' ? 'Handed to the carrier. All packages have left.'
              : `Handed to the carrier. ${r.remaining ?? 0} ${r.remaining === 1 ? 'package is' : 'packages are'} still here.` }
            : { ok: false, text: r.message ?? r.error ?? 'The handover was not recorded.' };
        }
        return next;
      });
    } catch (err) {
      const text = noResponse(err) ? 'The outcome is unknown. Refresh before trying again.' : serverMessage(err);
      setHandoverNote((n) => ({ ...n, ...Object.fromEntries(items.map((i) => [i.lasyncro_order_id, { ok: false, text }])) }));
    } finally {
      handoverBusy.current = false;
      setBulkConfirm(false);
      await load();
    }
  };
  const renderHandover = (o: PackedOrderSummary, title: string) => {
    const parcels = o.parcels ?? [];
    const left = waiting(o);
    const note = handoverNote[o.lasyncro_order_id];
    if (parcels.length === 0 && !note) return null;
    return (
      <Box data-testid="packed-handover" sx={{ display: 'grid', gap: 0.5 }}>
        {parcels.length > 1 && parcels.map((p) => (
          <Box key={p.parcel_id} data-testid="packed-parcel-departure" sx={{ display: 'flex', alignItems: 'center', gap: 1, pl: 1, ...(requestedParcelId === p.parcel_id ? { borderLeft: '3px solid var(--primary)' } : {}) }}>
            <Typography sx={{ fontSize: 12, flex: 1 }}>
              {`Package ${p.sequence} · ${p.departed_at ? `left ${new Date(p.departed_at).toLocaleString()}${p.departure_source === 'carrier' ? ' (carrier scan)' : ''}` : 'waiting for the carrier'}`}
            </Typography>
            {!p.departed_at && onConfirmHandover && (
              <Button size="small" aria-label={`Handed to carrier: ${title}, package ${p.sequence}`}
                onClick={() => void handover([{ lasyncro_order_id: o.lasyncro_order_id, parcel_ids: [p.parcel_id] }])}>Handed to carrier</Button>
            )}
          </Box>
        ))}
        {left.length > 0 && onConfirmHandover && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Typography sx={{ fontSize: 12, flex: 1, color: 'var(--ink-3)' }}>
              {o.dispatch_status === 'partially_shipped' ? 'Partly handed to the carrier.' : 'Not yet handed to the carrier.'}
            </Typography>
            <Button size="small" variant="outlined" aria-label={`Handed to carrier: ${title}${parcels.length > 1 ? ', all waiting packages' : ''}`}
              onClick={() => void handover([{ lasyncro_order_id: o.lasyncro_order_id, parcel_ids: left.map((p) => p.parcel_id) }])}>
              {parcels.length > 1 ? `Hand over all ${left.length}` : 'Handed to carrier'}</Button>
          </Box>
        )}
        {note && <Typography role={note.ok ? 'status' : 'alert'} sx={{ fontSize: 12, color: note.ok ? 'var(--ink-3)' : 'var(--critical-ink)' }}>{note.text}</Typography>}
      </Box>
    );
  };

  const close = () => { requestRef.current++; setOpen(false); setRows({}); setQuery(''); setLabels({}); labelReads.current = {}; setHandoverNote({}); setBulkConfirm(false); };
  const q = normalize(query);
  const shown = (q ? read.data?.filter((o) => matches(o, q)) : read.data) ?? [];

  return (
    <>
      <Box
        component="button"
        type="button"
        aria-haspopup="dialog"
        aria-label="Packed orders · Reprint invoice"
        onClick={() => { setOpen(true); void load(); }}
        sx={{ minHeight: 44, border: '1px solid', borderStyle: 'solid', borderColor: 'var(--rule-2)', borderRadius: '6px', bgcolor: 'var(--surface)', color: 'var(--ink)', font: 'inherit', fontSize: 13, fontWeight: 600, px: 1.5, py: 0.5, cursor: 'pointer', alignSelf: 'flex-start',
          '&:hover': { bgcolor: 'var(--bg-2)' }, '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: 2 } }}
      >
        Packed orders
      </Box>
      <Dialog open={open} onClose={close} fullWidth maxWidth="sm" aria-labelledby="packed-orders-title">
        <DialogTitle id="packed-orders-title">Packed orders</DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 13, color: 'var(--ink-3)', mb: 1.5 }}>
            Orders packed and waiting for carrier handoff. Reprinting uses the order&apos;s existing invoice; it does not reopen Pack.
          </Typography>
          {read.loading && <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}><CircularProgress size={16} /> Loading packed orders…</Box>}
          {read.error && (
            <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => void load()}>Retry</Button>}>
              {`Packed orders could not be loaded: ${read.error}`}
            </Alert>
          )}
          {read.data && read.data.length > 0 && (
            <TextField size="small" fullWidth label="Search order number" value={query}
              onChange={(e) => setQuery(e.target.value)} sx={{ mb: 1.5 }}
              helperText={`${read.data.length} packed ${read.data.length === 1 ? 'order' : 'orders'}, newest first`} />
          )}
          {read.data && read.data.length === 0 && <Typography sx={{ fontSize: 13 }}>No packed orders are waiting for handoff.</Typography>}
          {read.data && read.data.length > 0 && q && shown.length === 0 && (
            <Typography sx={{ fontSize: 13 }}>{`No packed order matches “${query.trim()}”.`}</Typography>
          )}
          {onConfirmHandover && shown.some((o) => waiting(o).length > 0) && (() => {
            const items = shown.filter((o) => waiting(o).length > 0)
              .map((o) => ({ lasyncro_order_id: o.lasyncro_order_id, parcel_ids: waiting(o).map((p) => p.parcel_id) }));
            const count = items.reduce((n, i) => n + i.parcel_ids.length, 0);
            const cancelled = shown.filter((o) => o.order_cancelled && waiting(o).length > 0)
              .map((o) => orderReference(o.external_order_name, o.external_order_id, o.lasyncro_order_id));
            return (
              <Box data-testid="bulk-handover" sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5, flexWrap: 'wrap' }}>
                {!bulkConfirm
                  ? <Button size="small" variant="outlined" onClick={() => setBulkConfirm(true)}>{`Carrier collected: hand over ${count} ${count === 1 ? 'package' : 'packages'}`}</Button>
                  : <>
                      <Typography sx={{ fontSize: 12, flex: 1 }}>{`Confirm the carrier collected ${count} ${count === 1 ? 'package' : 'packages'} from ${items.length} ${items.length === 1 ? 'order' : 'orders'} shown?`}</Typography>
                      {cancelled.length > 0 && (
                        <Alert severity="warning" sx={{ width: '100%' }}>{`Cancelled: ${cancelled.join(', ')}. Confirm only if the carrier really collected it.`}</Alert>
                      )}
                      <Button size="small" variant="contained" onClick={() => void handover(items)}>Confirm handover</Button>
                      <Button size="small" onClick={() => setBulkConfirm(false)}>Cancel</Button>
                    </>}
              </Box>
            );
          })()}
          {shown.length > 0 && (
            <Box component="ul" aria-label="Packed orders" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }}>
              {shown.map((o) => {
                const state = rows[o.lasyncro_order_id];
                const label = `Order ${orderReference(o.external_order_name, o.external_order_id, o.lasyncro_order_id)}`;
                return (
                  <Box component="li" key={o.lasyncro_order_id} data-order-id={o.lasyncro_order_id}
                    sx={{ border: '1px solid var(--rule)', borderRadius: '8px', p: 1.25, display: 'grid', gap: 0.5 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                      <Typography sx={{ fontSize: 14, fontWeight: 600, flex: 1, minWidth: 0 }}>{label}</Typography>
                      {o.packed_at && <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>{`Packed ${new Date(o.packed_at).toLocaleString()}`}</Typography>}
                      <Button size="small" variant="outlined" disabled={state === 'requesting'}
                        aria-label={`${state === 'failed' ? 'Retry invoice' : 'Reprint invoice'} for ${label}`}
                        onClick={() => void reprint(o.lasyncro_order_id)}>
                        {state === 'failed' ? 'Retry invoice' : 'Reprint invoice'}
                      </Button>
                      {onFetchLabelStatus && !labels[o.lasyncro_order_id] && (
                        <Button size="small" variant="outlined" aria-label={`Shipping label for ${label}`}
                          onClick={() => void readLabel(o.lasyncro_order_id)}>Shipping label</Button>
                      )}
                    </Box>
                    {o.order_cancelled && (
                      <Alert severity="warning">Order cancelled. Record a handover only if the package really left.</Alert>
                    )}
                    {renderLabel(o.lasyncro_order_id, label)}
                    {renderHandover(o, label)}
                    {state && <Typography role="status" sx={{ fontSize: 12, color: state === 'failed' ? 'var(--critical-ink)' : 'var(--ink-3)' }}>{ROW_TEXT[state]}</Typography>}
                  </Box>
                );
              })}
            </Box>
          )}
        </DialogContent>
        <DialogActions><Button onClick={close}>Close</Button></DialogActions>
      </Dialog>
    </>
  );
}
