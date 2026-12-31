// INV-04B: planned orders beside the purchase orders they become, and the items
// a supplier is preferred for. Moved here from the Sourcing screen. The server
// decides what blocks a plan (`gates`) and checks again when a draft is made.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Link, Typography } from '@mui/material';
import { ActionButton, InlineNotice } from '@lasyncro/shared/ui';
import { SECTION_HEADING } from './SupplierPerformance.js';
import type { PreferenceRow, ReorderRequest, SupplierAccumulation } from './SuppliersPortalModuleFT2.js';

const quiet = { fontSize: 12.5, color: 'var(--ink-3)' } as const;
const units = (n: number) => `${n} ${n === 1 ? 'unit' : 'units'}`;
const message = (error: unknown, fallback: string) =>
  (error as { response?: { data?: { error?: string } } })?.response?.data?.error ?? fallback;

function itemName(product: string | null | undefined, variant: string | null | undefined, sku?: string | null): string {
  const part = variant && variant !== 'Default Title' && variant !== product ? variant : null;
  return [product, part].filter(Boolean).join(', ') || sku || 'Unknown item';
}
const plannedName = (r: ReorderRequest) => itemName(r.product_title, r.title, r.sku);

export function plannedMatches(plan: SupplierAccumulation, search: string): boolean {
  const query = search.trim().toLowerCase();
  return [plan.supplier_name, ...plan.requests.flatMap((r) => [plannedName(r), r.sku])]
    .some((value) => value?.toLowerCase().includes(query));
}

const progress = (plan: SupplierAccumulation) => plan.moq ? `${plan.total_qty} of ${plan.moq} units (minimum)` : units(plan.total_qty);

export function PlannedOrderRow({ plan, selected, disabled, onSelect }: {
  plan: SupplierAccumulation; selected: boolean; disabled: boolean; onSelect: (supplierId: number) => void;
}) {
  return (
    <Box component="button" type="button" data-testid={`planned-row-${plan.supplier_id}`} aria-current={selected ? 'true' : undefined}
      disabled={disabled} onClick={() => onSelect(plan.supplier_id)}
      sx={{ all: 'unset', boxSizing: 'border-box', display: 'grid', gap: '3px', mx: '6px', pl: '31px', pr: '14px', py: '8px', minHeight: 44,
        borderRadius: '8px', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1, overflowWrap: 'anywhere',
        bgcolor: selected ? 'var(--accent-ghost)' : 'transparent', boxShadow: selected ? 'inset 0 0 0 1px var(--accent-border)' : 'none',
        '&:hover': selected || disabled ? undefined : { bgcolor: 'var(--bg-2)' },
        '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '-2px' } }}>
      <Box component="span" sx={{ fontSize: 13.5, fontWeight: 500, color: 'var(--ink)' }}>{plan.supplier_name}</Box>
      <Box component="span" sx={{ fontSize: 12, color: 'var(--ink-3)' }}>
        {plan.moq ? `${plan.total_qty} of ${plan.moq}` : units(plan.total_qty)} · {plan.requests.length} {plan.requests.length === 1 ? 'item' : 'items'}
      </Box>
    </Box>
  );
}

export function PlannedOrderDetail({ plan, narrow, onCreateDraft, onRemove, onOpenItem }: {
  plan: SupplierAccumulation;
  narrow: boolean;
  onCreateDraft: (supplierId: number, belowMinimum: boolean) => Promise<void>;
  onRemove: (requestId: string) => Promise<void>;
  onOpenItem?: (variantId: string) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  // A second click can land before the button is drawn disabled.
  const busyRef = useRef(false);
  const run = async (what: string, action: () => Promise<void>, fallback: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(what);
    setError(null);
    try { await action(); } catch (cause) {
      setError(message(cause, cause instanceof Error && !('response' in cause) ? cause.message : fallback));
    } finally { busyRef.current = false; setBusy(null); }
  };
  const create = (belowMinimum: boolean) => run('draft', () => onCreateDraft(plan.supplier_id, belowMinimum), 'Could not create the draft. Try again.');
  const missing = plan.moq ? Math.max(0, plan.moq - plan.total_qty) : 0;
  const noSku = plan.requests.filter((r) => !r.sku);
  const blocked: ReactNode[] = [
    !plan.gates.lead_time_set && <Link key="time" component={RouterLink} to={`/suppliers-portal/suppliers?supplier=${plan.supplier_id}`}
      sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>Set a delivery time for {plan.supplier_name} to order</Link>,
    !plan.gates.all_lines_have_sku && <Link key="sku" component={RouterLink} to="/inventory/items?filter=missing-sku"
      sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
      Add a SKU to order{noSku.length ? `: ${noSku.map(plannedName).join(', ')}` : ''}</Link>,
  ].filter(Boolean);

  return (
    <Box component="section" aria-label={`Planned: ${plan.supplier_name}`} sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0,
      minHeight: 0, overflowY: narrow ? 'visible' : 'auto', p: narrow ? '16px' : '20px 28px', border: '1px solid var(--rule)', borderRadius: '14px',
      bgcolor: 'var(--surface)', overflowWrap: 'anywhere', '& .MuiButton-root': { minHeight: 44, textTransform: 'none' } }}>
      <Box>
        <Typography component="h2" sx={{ fontSize: 22, fontWeight: 500, lineHeight: 1.2 }}>Planned: {plan.supplier_name}</Typography>
        <Typography sx={quiet}>Not ordered yet</Typography>
      </Box>
      <Box>
        <Typography sx={{ fontSize: 14 }}>{progress(plan)}</Typography>
        {Boolean(plan.moq) && <Box role="progressbar" aria-label="Units planned toward the minimum" aria-valuemin={0} aria-valuemax={plan.moq!}
          aria-valuenow={Math.min(plan.total_qty, plan.moq!)} sx={{ height: 6, mt: 0.75, borderRadius: 3, bgcolor: 'var(--bg-3)', overflow: 'hidden' }}>
          <Box sx={{ height: '100%', width: `${Math.min(100, (plan.total_qty / plan.moq!) * 100)}%`, bgcolor: 'var(--accent)' }} />
        </Box>}
      </Box>
      <Box component="ul" aria-label="Planned items" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {plan.requests.map((r) => (
          <Box component="li" key={r.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', py: 0.75, borderTop: '1px solid var(--rule)' }}>
            <Box sx={{ flex: '1 1 160px', minWidth: 0 }}>
              {onOpenItem ? <Button onClick={() => onOpenItem(r.lasyncro_variant_id)} sx={{ px: 0, textAlign: 'left' }}>{plannedName(r)}</Button>
                : <Typography sx={{ fontSize: 14 }}>{plannedName(r)}</Typography>}
              <Typography sx={quiet}>{r.sku ?? 'No SKU'}</Typography>
            </Box>
            <Typography sx={{ fontSize: 14 }}>{units(r.qty_requested)}</Typography>
            <Button color="inherit" disabled={busy !== null} aria-label={`Remove ${plannedName(r)}`}
              onClick={() => void run(r.id, () => onRemove(r.id), 'Could not remove the item. Try again.')}>
              {busy === r.id ? 'Removing…' : 'Remove'}
            </Button>
          </Box>
        ))}
      </Box>
      {missing > 0 && <Typography sx={quiet}>{missing} more to reach the minimum</Typography>}
      {blocked.length > 0 && <Box sx={{ display: 'grid', justifyItems: 'start', fontSize: 13 }}>{blocked}</Box>}
      {error && <Alert severity="error">{error}</Alert>}
      <Box sx={{ display: 'flex', justifyContent: 'flex-end' }}>
        <Button variant="contained" disabled={blocked.length > 0 || busy !== null} onClick={() => plan.gates.moq_met ? void create(false) : setConfirming(true)}
          sx={{ width: narrow ? '100%' : 'auto', '&:not(.Mui-disabled)': { bgcolor: 'var(--accent)', color: 'var(--accent-ink)', '&:hover': { bgcolor: 'var(--accent-hover)' } } }}>
          {busy === 'draft' ? 'Creating…' : 'Create draft'}
        </Button>
      </Box>
      <Dialog open={confirming} onClose={() => setConfirming(false)} fullWidth maxWidth="xs">
        <DialogTitle>Order below minimum?</DialogTitle>
        <DialogContent>
          <Typography sx={{ fontSize: 13.5 }}>{plan.supplier_name} asks for at least {units(plan.moq ?? 0)}. You have {plan.total_qty} planned.</Typography>
          <Typography sx={{ ...quiet, mt: 1 }}>The draft will say that it is below the minimum.</Typography>
        </DialogContent>
        <DialogActions sx={{ '& .MuiButton-root': { minHeight: 44, textTransform: 'none' } }}>
          <Button onClick={() => setConfirming(false)}>Cancel</Button>
          <Button onClick={() => { setConfirming(false); void create(true); }}>Order anyway</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

const preferenceName = (p: PreferenceRow) => p.scope_type === 'product_type' ? `All "${p.scope_id}"`
  : p.scope_type === 'product' ? `${p.product_title ?? 'Unknown item'}, all variants` : itemName(p.product_title, p.variant_title, p.sku);

export function PreferredFor({ supplierId, onFetch, onDelete }: {
  supplierId: number; onFetch: () => Promise<PreferenceRow[]>; onDelete: (id: string) => Promise<void>;
}) {
  const [rows, setRows] = useState<PreferenceRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    setFailed(false);
    onFetch().then((all) => { if (current) setRows(all); }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [onFetch, attempt]);
  const own = rows?.filter((p) => p.supplier_id === supplierId) ?? [];
  const remove = async (id: string) => {
    setRemoving(id);
    setError(null);
    try {
      await onDelete(id);
      setRows((all) => all?.filter((p) => p.id !== id) ?? null);
    } catch (cause) { setError(message(cause, 'Could not remove it. Try again.')); } finally { setRemoving(null); }
  };
  return (
    <Box component="section" aria-labelledby="supplier-preferred-heading" sx={{ display: 'grid', gap: 0.5 }}>
      <Box component="h3" id="supplier-preferred-heading" sx={SECTION_HEADING}>Preferred for</Box>
      {failed ? <InlineNotice tone="error" action={<ActionButton tone="secondary" onClick={() => setAttempt(attempt + 1)}>Try again</ActionButton>}>Preferences could not be loaded.</InlineNotice>
        : rows === null ? <Typography role="status" sx={quiet}>Loading…</Typography>
          : own.length === 0 ? <Typography sx={quiet}>No items. Assign a supplier from an item in Stock.</Typography>
            : own.map((p) => (
              <Box key={p.id} sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                <Typography sx={{ flex: '1 1 160px', minWidth: 0, fontSize: 13, color: 'var(--ink)' }}>{preferenceName(p)}</Typography>
                <Typography sx={quiet}>{p.priority === 2 ? 'Backup' : 'First choice'}</Typography>
                <ActionButton tone="secondary" size="adaptive" disabled={removing !== null} aria-label={`Remove ${preferenceName(p)}`} onClick={() => void remove(p.id)}>
                  {removing === p.id ? 'Removing…' : 'Remove'}
                </ActionButton>
              </Box>
            ))}
      {error && <InlineNotice tone="error">{error}</InlineNotice>}
    </Box>
  );
}
