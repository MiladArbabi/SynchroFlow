// modules/wms/src/ui/components/PackedOrdersAccess.tsx
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography } from '@mui/material';
import type { PackInvoicePrintOutcome } from '../pages/PackSessionPage.js';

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
  packed_at?: string | null;
}

export interface PackedLabelStatus {
  label: {
    status: 'existing' | 'eligible' | 'blocked' | 'in_progress' | 'reconciliation_required' | 'not_packed' | 'not_found';
    code?: string; message?: string; fix_in?: 'carrier_settings' | 'order' | 'none';
    tracking_number?: string | null; label_url?: string | null; attempt_state?: string; lookup_allowed?: boolean;
  };
  can_generate?: boolean;
  can_edit_carrier_settings?: boolean;
}

export interface PackedOrdersAccessProps {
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
}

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
  normalize(o.external_order_id ?? '').includes(q) || o.lasyncro_order_id.toLowerCase().startsWith(q);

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
  onFetchPackedOrders, onReprintInvoice, onFetchLabelStatus, onGenerateLabel, onReconcileLabel, onOpenCarrierSettings,
}: PackedOrdersAccessProps) {
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<{ data: PackedOrderSummary[] | null; loading: boolean; error: string | null }>(
    { data: null, loading: false, error: null });
  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [query, setQuery] = useState('');
  const requestRef = useRef(0);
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
      const out = await fn(orderId);
      const url = (out as { labelUrl?: string | null } | undefined)?.labelUrl;
      if (kind === 'generate' && url) window.open(url, '_blank', 'noopener,noreferrer');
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
    if (l.status === 'existing') {
      return (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <Typography sx={{ fontSize: 12, flex: 1 }}>{`Label ready${l.tracking_number ? ` · ${l.tracking_number}` : ''}`}</Typography>
          {l.label_url && (
            <Button size="small" variant="outlined" aria-label={`Open label for ${title}`}
              onClick={() => window.open(l.label_url as string, '_blank', 'noopener,noreferrer')}>Open label</Button>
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
        <Typography role="status" data-testid="packed-label-external" sx={{ fontSize: 12, color: 'var(--ink-2)' }}>
          Shipping label: created outside SynchroFlow, in Shopify or your carrier&apos;s tool.
        </Typography>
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

  const close = () => { requestRef.current++; setOpen(false); setRows({}); setQuery(''); setLabels({}); labelReads.current = {}; };
  const q = normalize(query);
  const shown = (q ? read.data?.filter((o) => matches(o, q)) : read.data) ?? [];

  return (
    <>
      <Box
        component="button"
        type="button"
        onClick={() => { setOpen(true); void load(); }}
        sx={{ border: 0, bgcolor: 'transparent', color: 'var(--accent-text)', font: 'inherit', fontSize: 12, fontWeight: 600, p: 0, mb: 1, cursor: 'pointer', alignSelf: 'flex-start' }}
      >
        Packed orders · Reprint invoice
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
          {shown.length > 0 && (
            <Box component="ul" aria-label="Packed orders" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }}>
              {shown.map((o) => {
                const state = rows[o.lasyncro_order_id];
                const label = o.external_order_id ? `Order ${o.external_order_id}` : `Order ${o.lasyncro_order_id.slice(0, 8).toUpperCase()}`;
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
                    {renderLabel(o.lasyncro_order_id, label)}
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
