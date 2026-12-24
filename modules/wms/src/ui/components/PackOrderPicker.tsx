// modules/wms/src/ui/components/PackOrderPicker.tsx
import { orderReference } from '@lasyncro/shared';
import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Typography, Dialog, DialogTitle, DialogContent, DialogActions, TextField, MenuItem } from '@mui/material';
import type { PackQueueOrder, PackSession } from '../packSession.js';
import { packErrorMessage } from '../packSession.js';
import type { PackOrder } from '../pages/PackSessionPage.js';

/**
 * SF-PACK-GENERIC-ENTRY-01 — Pack entry by ORDER SELECTION.
 *
 * Rendered under the existing Pack batch scanner (LSU / invoice entry is
 * unchanged). A Pack job containing only generic products has no LSU to scan,
 * so the operator selects an eligible order and the SERVER opens it
 * (onOpenOrder → POST /batch/:batchId/pack/orders/:orderId/open). A product
 * barcode alone never selects an order.
 *
 * - Only orders the server reports packable and not yet complete are
 *   selectable; held and packed orders are shown with their state.
 * - resumeOrderId (from the URL) re-opens the persisted order once on mount —
 *   refresh recovery; the server answers with authoritative progress.
 * - A refusal keeps the operator here with the server's reason.
 */
export interface PackOrderPickerProps {
  batchId: string;
  onFetchOrders: (batchId: string) => Promise<PackOrder[]>;
  onOpenOrder: (orderId: string) => Promise<void>;
  resumeOrderId?: string | null;
  disabled?: boolean;
  onFetchQueue?: () => Promise<PackQueueOrder[]>;
  onTakeover?: (orderId: string, expectedSessionId: string) => Promise<PackSession>;
  onAuthorize?: (orderId: string, expectedSessionId: string, operatorId: number, reason: string) => Promise<void>;
  canAssign?: boolean;
  onFetchAssignees?: () => Promise<Array<{ user_id: number; first_name: string | null; last_name: string | null; role: string }>>;
}

const errorMessage = packErrorMessage;

function orderState(order: PackOrder): 'selectable' | 'packed' | 'held' {
  if (order.pack_evidence_complete || ['packed', 'shipped', 'partially_shipped'].includes(order.warehouse_status)) {
    return 'packed';
  }
  if (order.packable === false) return 'held';
  return 'selectable';
}

export default function PackOrderPicker({ batchId, onFetchOrders, onOpenOrder, resumeOrderId, disabled = false,
  onFetchQueue, onTakeover, onAuthorize, canAssign, onFetchAssignees }: PackOrderPickerProps) {
  // Each endpoint owns its data, settlement and error. Success of one read
  // cannot acknowledge a failure of the other, and retained rows are never authority while unavailable.
  const [ordersRead, setOrdersRead] = useState<{
    batchId: string; data: PackOrder[] | null; loading: boolean; error: string | null;
  }>({ batchId, data: null, loading: true, error: null });
  const [queueRead, setQueueRead] = useState<{
    batchId: string; data: PackQueueOrder[] | null; loading: boolean; error: string | null;
  }>({ batchId, data: null, loading: Boolean(onFetchQueue), error: null });
  const [ordersVersion, setOrdersVersion] = useState(0);
  const ordersRequestRef = useRef(0);
  const queueRequestRef = useRef(0);
  const orders = ordersRead.batchId === batchId ? ordersRead.data : null;
  const queue = queueRead.batchId === batchId ? queueRead.data : null;
  const ordersError = ordersRead.batchId === batchId ? ordersRead.error : null;
  const queueError = onFetchQueue && queueRead.batchId === batchId ? queueRead.error : null;
  const ordersLoading = ordersRead.batchId !== batchId || ordersRead.loading;
  const queueLoading = Boolean(onFetchQueue) && (queueRead.batchId !== batchId || queueRead.loading);
  const readsReady = orders !== null && !ordersLoading && !ordersError
    && (!onFetchQueue || (queue !== null && !queueLoading && !queueError));
  const [openError, setOpenError] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const resumedRef = useRef(false);
  const autoOpenedRef = useRef(false);
  const actionBusyRef = useRef(false);
  const [authorizing, setAuthorizing] = useState<PackQueueOrder | null>(null);
  const [assignees, setAssignees] = useState<Array<{ user_id: number; first_name: string | null; last_name: string | null }>>([]);
  const [operatorId, setOperatorId] = useState('');
  const [reason, setReason] = useState('');
  const [queueVersion, setQueueVersion] = useState(0);
  useEffect(() => {
    if (!onFetchQueue) return;
    let cancelled = false;
    let pending = false;
    const load = async () => {
      if (pending) return;
      pending = true;
      const requestId = ++queueRequestRef.current;
      setQueueRead((previous) => ({ batchId,
        data: previous.batchId === batchId ? previous.data : null,
        error: previous.batchId === batchId ? previous.error : null, loading: true }));
      try {
        const rows = await onFetchQueue();
        if (!cancelled && requestId === queueRequestRef.current) setQueueRead({ batchId,
          data: rows.filter((o) => o.pick_batch_id === batchId && ['picked', 'packing'].includes(o.warehouse_status)),
          loading: false, error: null });
      } catch (err) {
        if (!cancelled && requestId === queueRequestRef.current) setQueueRead((previous) => ({ ...previous,
          loading: false, error: errorMessage(err) }));
      } finally { pending = false; }
    };
    void load();
    const timer = setInterval(() => { if (!actionBusyRef.current) void load(); }, 15_000);
    return () => { cancelled = true; ++queueRequestRef.current; clearInterval(timer); };
  }, [batchId, onFetchQueue, queueVersion]);

  useEffect(() => {
    let cancelled = false;
    const requestId = ++ordersRequestRef.current;
    setOrdersRead((previous) => ({ batchId,
      data: previous.batchId === batchId ? previous.data : null,
      error: previous.batchId === batchId ? previous.error : null, loading: true }));
    onFetchOrders(batchId)
      .then((rows) => {
        if (!cancelled && requestId === ordersRequestRef.current) setOrdersRead({ batchId,
          data: rows ?? [], loading: false, error: null });
      })
      .catch((err) => {
        if (!cancelled && requestId === ordersRequestRef.current) setOrdersRead((previous) => ({ ...previous,
          loading: false, error: errorMessage(err) }));
      });
    return () => { cancelled = true; ++ordersRequestRef.current; };
  }, [batchId, onFetchOrders, ordersVersion]);

  const open = async (orderId: string) => {
    if (actionBusyRef.current || !readsReady) return;
    actionBusyRef.current = true;
    setOpenError(null);
    setOpeningId(orderId);
    try {
      await onOpenOrder(orderId);
    } catch (err) {
      setOpenError(errorMessage(err));
      setQueueVersion((v) => v + 1);
    } finally {
      actionBusyRef.current = false;
      setOpeningId(null);
    }
  };

  // One derivation of a row's availability, shared by the list and single-order entry.
  const availability = (order: PackOrder) => {
    const row = queue?.find((q) => q.lasyncro_order_id === order.lasyncro_order_id);
    const peer = row?.session_state === 'held_by_other' || row?.session_state === 'takeover_eligible';
    const state = row ? (row.packable && row.pack_state === 'ready' ? 'selectable' : 'held') : orderState(order);
    const decisionOnly = state === 'held' && !!row;
    return { row, peer, state, decisionOnly, canOpen: !peer && (state === 'selectable' || decisionOnly) };
  };

  // S8.4 D03: a single-order batch opens Pack directly — once, through the same guarded open(). Held, packed,
  // decision-only and peer-held orders stay explicit; a resume target wins; a refusal stays here with its reason.
  useEffect(() => {
    if (autoOpenedRef.current || resumeOrderId || disabled || !readsReady || !orders || orders.length !== 1) return;
    const only = orders[0];
    const a = availability(only);
    if (onFetchQueue && !a.row) return;
    if (a.peer || a.state !== 'selectable') return;
    autoOpenedRef.current = true;
    void open(only.lasyncro_order_id);
  }, [readsReady, orders, queue, resumeOrderId, disabled]); // eslint-disable-line react-hooks/exhaustive-deps

  // Refresh recovery: re-open the persisted order exactly once.
  useEffect(() => {
    if (!resumeOrderId || resumedRef.current || !readsReady) return;
    resumedRef.current = true;
    void open(resumeOrderId);
  }, [resumeOrderId, readsReady]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Box sx={{ mt: 2.5 }}>
      <Typography sx={{ fontSize: 12, fontWeight: 600, color: 'var(--ink-3)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
        Or choose an order
      </Typography>
      {openError && (
        <Alert severity="error" sx={{ mt: 1, py: 0.5, fontSize: 13, borderRadius: '8px' }}>{openError}</Alert>
      )}
      {ordersError && (
        <Alert severity="warning" sx={{ mt: 1, py: 0.5, fontSize: 13, borderRadius: '8px' }}
          action={<Button disabled={ordersLoading} onClick={() => setOrdersVersion((v) => v + 1)}>Retry orders</Button>}>
          {ordersError}
        </Alert>
      )}
      {queueError && (
        <Alert severity="warning" sx={{ mt: 1, py: 0.5, fontSize: 13, borderRadius: '8px' }}
          action={<Button disabled={queueLoading} onClick={() => setQueueVersion((v) => v + 1)}>Retry queue</Button>}>
          {queueError}
        </Alert>
      )}
      {ordersLoading && !ordersError && <CircularProgress size={16} sx={{ mt: 1.5, color: 'var(--accent-text)' }} />}
      {queueLoading && !queueError && <Typography role="status">Loading order sessions…</Typography>}
      {(orders || queue) && !readsReady && <Typography role="status" sx={{ mt: 1, fontSize: 13, color: 'var(--ink-3)' }}>
        {ordersError || queueError ? 'Order availability is unavailable. Retry the failed request before starting work.' : 'Checking order availability…'}
      </Typography>}
      {orders && (
        <Box component="ul" aria-label="Orders in this batch" sx={{ listStyle: 'none', p: 0, m: 0, mt: 1 }}>
          {orders.filter((o) => !onFetchQueue || queue?.some((q) => q.lasyncro_order_id === o.lasyncro_order_id)).map((order) => {
            const { row, peer, state, decisionOnly, canOpen } = availability(order);
            const units = order.line_items.reduce((n, li) => n + li.quantity, 0);
            const needsLsu = order.line_items.some((li) => (li.lsu_outstanding_quantity ?? (li.has_tracked_unit ? 1 : 0)) > 0);
            const reference = orderReference(order.external_order_name, order.external_order_id, order.lasyncro_order_id);
            const label = `Order ${reference}`;
            return (
              <Box component="li" key={order.lasyncro_order_id} aria-label={label}
                sx={{
                  display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: { xs: 'wrap', sm: 'nowrap' },
                  bgcolor: 'var(--surface)', border: '1px solid var(--line)', borderRadius: '10px',
                  px: 1.5, py: 1.25, mb: 1,
                }}>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography sx={{ fontSize: 14, fontWeight: 600, color: 'var(--ink)', fontFamily: 'monospace' }}>
                    {reference}
                  </Typography>
                  <Typography noWrap sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
                    {units} {units === 1 ? 'unit' : 'units'}
                    {/* GH-1341 — variant identity, consistent with Pick and Receive. */}
                    {order.line_items[0] ? ` · ${order.line_items[0].product_title}${order.line_items[0].variant_title && order.line_items[0].variant_title !== 'Default Title' ? ` · ${order.line_items[0].variant_title}` : ''}` : ''}
                    {order.line_items.length > 1 ? ` +${order.line_items.length - 1} more` : ''}
                    {state === 'selectable' ? (needsLsu ? ' · scan unit labels' : ' · scan product barcode') : ''}
                  </Typography>
                </Box>
                {state === 'packed' && (
                  <Typography sx={{ fontSize: 12, fontWeight: 600, color: 'var(--success-ink, var(--ink-3))' }}>Packed</Typography>
                )}
                {state === 'held' && !peer && (
                  <Typography sx={{ fontSize: 12, color: 'var(--warning-ink, var(--ink-3))' }}>
                    {row?.pack_state === 'held' ? 'Held — needs an owner decision' : 'Needs an owner decision'}
                  </Typography>
                )}
                {canOpen && (
                  <Button
                    size="small" variant="contained"
                    aria-label={`${decisionOnly ? 'Review' : row?.session_state === 'mine' ? 'Resume' : 'Pack'} order ${reference}`}
                    disabled={disabled || !readsReady || openingId !== null}
                    onClick={() => void open(order.lasyncro_order_id)}
                    sx={{
                      bgcolor: 'var(--accent)', color: 'var(--accent-ink)', borderRadius: '6px', fontWeight: 600,
                      minWidth: 88, width: { xs: '100%', sm: 'auto' },
                      '&:hover': { bgcolor: 'var(--accent)', opacity: 0.88 },
                    }}>
                    {openingId === order.lasyncro_order_id ? <CircularProgress size={14} /> : decisionOnly ? 'Review decision' : row?.session_state === 'mine' ? 'Resume' : 'Pack'}
                  </Button>
                )}
                {peer && row && <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', width: { xs: '100%', sm: 'auto' } }}>
                  <Typography sx={{ fontSize: 12 }}>Being packed by operator {row.session?.operator_id}</Typography>
                  {row.session_state === 'takeover_eligible' && <Button size="small" disabled={disabled || !readsReady || openingId !== null || !onTakeover}
                    onClick={async () => {
                      if (actionBusyRef.current || !readsReady) return;
                      // Legacy projection has no token: explicit /open converts first. Never guess one.
                      if (!row.session?.id) { await open(row.lasyncro_order_id); return; }
                      actionBusyRef.current = true; setOpeningId(row.lasyncro_order_id); setOpenError(null);
                      try { await onTakeover?.(row.lasyncro_order_id, row.session.id); await onOpenOrder(row.lasyncro_order_id); }
                      catch (err) { setOpenError(errorMessage(err)); setQueueVersion((v) => v + 1); }
                      finally { actionBusyRef.current = false; setOpeningId(null); }
                    }}>Take over order</Button>}
                  {canAssign && onAuthorize && onFetchAssignees && <Button size="small" disabled={disabled || !readsReady || openingId !== null}
                    onClick={async () => {
                      if (!row.session?.id) { await open(row.lasyncro_order_id); return; }
                      try { setAssignees(await onFetchAssignees()); setAuthorizing(row); setOperatorId(''); setReason(''); }
                      catch (err) { setOpenError(errorMessage(err)); }
                    }}>Authorize operator</Button>}
                </Box>}
              </Box>
            );
          })}
          {readsReady && (onFetchQueue ? queue?.length === 0 : orders.length === 0) && (
            <Typography component="li" sx={{ fontSize: 13, color: 'var(--ink-3)' }}>No orders in this batch.</Typography>
          )}
        </Box>
      )}
      <Dialog open={authorizing !== null} onClose={() => { if (!actionBusyRef.current) setAuthorizing(null); }} fullWidth maxWidth="xs">
        <DialogTitle>Authorize a named operator</DialogTitle>
        <DialogContent>
          <Typography sx={{ mb: 2 }}>The current holder keeps the session until the named operator explicitly takes over and confirms custody.</Typography>
          <TextField select fullWidth label="Operator" value={operatorId} onChange={(e) => setOperatorId(e.target.value)}>
            {assignees.map((a) => <MenuItem key={a.user_id} value={String(a.user_id)}>{[a.first_name, a.last_name].filter(Boolean).join(' ') || `Operator ${a.user_id}`}</MenuItem>)}
          </TextField>
          <TextField fullWidth label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} sx={{ mt: 2 }} />
        </DialogContent>
        <DialogActions>
          <Button disabled={openingId !== null} onClick={() => setAuthorizing(null)}>Cancel</Button>
          <Button disabled={!readsReady || !operatorId || reason.trim().length < 3 || openingId !== null} onClick={async () => {
            if (actionBusyRef.current || !readsReady || !authorizing?.session?.id || !onAuthorize) return;
            actionBusyRef.current = true; setOpeningId(authorizing.lasyncro_order_id);
            try { await onAuthorize(authorizing.lasyncro_order_id, authorizing.session.id, Number(operatorId), reason.trim()); setAuthorizing(null); setQueueVersion((v) => v + 1); }
            catch (err) { setOpenError(errorMessage(err)); }
            finally { actionBusyRef.current = false; setOpeningId(null); }
          }}>Authorize takeover</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}
