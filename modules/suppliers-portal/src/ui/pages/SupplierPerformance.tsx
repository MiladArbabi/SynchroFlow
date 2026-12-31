// Release D, D3 — supplier performance inside the Suppliers workspace.
// Return figures come from GET /api/v1/modules/returns/correlation and the
// delivery figures from the supplier record; nothing is recalculated here.
import { useState } from 'react';
import { Box, Collapse } from '@mui/material';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { ActionButton, InlineNotice, MetricGrid, StatusPill } from '@lasyncro/shared/ui';

/** The eyebrow used for section headings in the Problem Center detail pane. */
export const SECTION_HEADING = { m: 0, fontSize: 11, fontWeight: 500, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--ink-4)' } as const;

export type SupplierReturnTotal = {
  supplier_id: number | null;
  units_returned: number;
  units_refunded?: number;
  units_received: number;
  return_rate_pct: number | null;
};

export type SupplierReturnBatch = SupplierReturnTotal & {
  lasyncro_variant_id: string;
  variant_title: string | null;
  sku: string | null;
  receive_job_id: string | null;
  batch_received_at: string | null;
};

export type SupplierReturnsState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'locked'; message: string }
  | { status: 'ready'; batches: SupplierReturnBatch[]; suppliers: SupplierReturnTotal[] };

/** The API returns at most this many deliveries, highest return rate first. */
const BATCH_LIMIT = 50;

const NOT_ENOUGH = 'Not enough data';

const known = (value: number | string | null | undefined): number | null =>
  value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);

const percent = (value: number | string | null | undefined) => {
  const n = known(value);
  return n == null ? NOT_ENOUGH : `${Math.round(n * 10) / 10}%`;
};

/** The threshold the returns screen has used: at least 15% and at least 1.5× the average of known rates. */
export function suspectBatches(batches: SupplierReturnBatch[]): SupplierReturnBatch[] {
  const rates = batches.map((b) => known(b.return_rate_pct)).filter((r): r is number => r != null);
  const from = Math.max(15, rates.length ? (1.5 * rates.reduce((sum, r) => sum + r, 0)) / rates.length : 0);
  return batches.filter((b) => (known(b.return_rate_pct) ?? -1) >= from);
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** Returns that no listed supplier carries, said once under the list. */
export function UnlistedReturns({ returns, supplierIds }: { returns?: SupplierReturnsState; supplierIds: number[] }) {
  if (returns?.status !== 'ready') return null;
  const unknown = returns.suppliers.find((s) => s.supplier_id === null);
  const removed = returns.suppliers.filter((s) => s.supplier_id !== null && !supplierIds.includes(s.supplier_id)).length;
  if (!unknown && !removed) return null;
  return (
    <Box sx={{ flexShrink: 0, px: 2.25, py: 1, borderTop: '1px solid var(--rule)', fontSize: 12, fontWeight: 300, color: 'var(--ink-4)' }}>
      {unknown && <Box>{`${unknown.units_returned} returned and ${unknown.units_refunded ?? 0} refunded units have no known supplier.`}</Box>}
      {removed > 0 && <Box>{`${count(removed, 'removed supplier')} with returns ${removed === 1 ? 'is' : 'are'} not listed.`}</Box>}
    </Box>
  );
}

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' });

type Props = {
  supplier: {
    id: number;
    on_time_rate: number | null;
    fill_rate: number | null;
    defect_rate: number | null;
    avg_delivery_days?: number | string | null;
    open_po_count: number;
    total_pos: number;
  };
  returns?: SupplierReturnsState;
  /** Why delivery figures are not shown; absent when the plan includes them. */
  deliveryLock?: string;
  deliveryPending?: boolean;
};

export function SupplierPerformance({ supplier, returns, deliveryLock, deliveryPending }: Props) {
  const [open, setOpen] = useState(false);
  const days = known(supplier.avg_delivery_days);
  const total = returns?.status === 'ready' ? returns.suppliers.find((s) => s.supplier_id === supplier.id) : undefined;
  const batches = returns?.status === 'ready' ? returns.batches.filter((b) => b.supplier_id === supplier.id) : [];
  const suspects = returns?.status === 'ready'
    ? suspectBatches(returns.batches).filter((b) => b.supplier_id === supplier.id) : [];
  const note = { fontSize: 13, fontWeight: 300, color: 'var(--ink-3)' } as const;
  const metric = (label: string, value: string) => ({ label, value, unknown: value === NOT_ENOUGH });
  const delivery = deliveryPending || deliveryLock ? [] : [
    metric('On time', percent(supplier.on_time_rate)),
    metric('Fill rate', percent(supplier.fill_rate)),
    metric('Defect rate', percent(supplier.defect_rate)),
    metric('Average delivery', days == null ? NOT_ENOUGH : `${Math.round(days * 10) / 10} ${days === 1 ? 'day' : 'days'}`),
  ];
  // Without a known delivery rate, "0 suspect" would read as a clean record.
  const judged = batches.some((b) => known(b.return_rate_pct) != null);
  const returnMetrics = returns?.status === 'ready' ? [
    metric('Return rate', percent(total?.return_rate_pct)),
    metric('Suspect batches', judged ? String(suspects.length) : NOT_ENOUGH),
  ] : [];

  return (
    <Box component="section" aria-labelledby="supplier-performance-heading" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box component="h3" id="supplier-performance-heading" sx={SECTION_HEADING}>Performance</Box>
      {delivery.length + returnMetrics.length > 0 && <MetricGrid metrics={[...delivery, ...returnMetrics]} />}
      {returns?.status === 'ready' && <Box sx={{ ...note, fontSize: 12 }}>
        {total
          ? `${total.units_returned} returned of ${total.units_received} received${total.units_refunded != null ? ` · ${total.units_refunded} refunded` : ''}`
          : 'No returns or refunds recorded.'}
      </Box>}

      {deliveryPending ? <Box sx={note}>Loading performance…</Box> : deliveryLock ? <InlineNotice tone="info">{deliveryLock}</InlineNotice> : null}
      {returns?.status === 'loading' && <Box sx={note}>Loading returns…</Box>}
      {returns?.status === 'error' && <InlineNotice tone="error">Return data could not be loaded.</InlineNotice>}
      {returns?.status === 'locked' && <InlineNotice tone="info">{returns.message}</InlineNotice>}
      {batches.length > 0 && <>
        <Box sx={{ alignSelf: 'flex-start' }}>
          <ActionButton tone="secondary" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            Returns by delivery ({batches.length})
            {open ? <ChevronUp size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />}
          </ActionButton>
        </Box>
        <Collapse in={open} unmountOnExit>
          {suspects.length > 0 && <Box sx={{ ...note, fontSize: 12, mb: 1 }}>Suspect: return rate at least 15% and at least 1.5× your average.</Box>}
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, border: '1px solid var(--rule)', borderRadius: '8px', overflow: 'hidden' }}>
            {batches.map((b) => (
              <Box component="li" key={`${b.lasyncro_variant_id}-${b.receive_job_id}`}
                sx={{ display: 'flex', flexDirection: 'column', gap: '5px', px: 1.5, py: 1.25, borderBottom: '1px solid var(--rule)', '&:last-child': { borderBottom: 'none' }, '&:hover': { bgcolor: 'var(--row-hover)' } }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, minWidth: 0 }}>
                  <Box sx={{ flex: 1, minWidth: 0, fontSize: 14, fontWeight: 500, lineHeight: 1.3, color: 'var(--ink)' }}>{b.variant_title ?? b.sku ?? 'Unknown product'}</Box>
                  <Box sx={{ fontSize: 13, fontWeight: 500, fontVariantNumeric: 'tabular-nums', color: 'var(--ink)' }}>{percent(b.return_rate_pct)}</Box>
                  {suspects.includes(b) && <StatusPill tone="critical">Suspect</StatusPill>}
                </Box>
                <Box sx={{ fontSize: 12, lineHeight: 1.4, color: 'var(--ink-3)' }}>
                  {[b.sku, b.batch_received_at ? `received ${fmtDate(b.batch_received_at)}` : b.receive_job_id ? 'receipt date unknown' : 'delivery unknown',
                    `${b.units_returned} returned${b.units_refunded != null ? `, ${b.units_refunded} refunded` : ''}${b.receive_job_id ? ` of ${b.units_received}` : ''}`].filter(Boolean).join(' · ')}
                </Box>
              </Box>
            ))}
          </Box>
          {returns?.status === 'ready' && returns.batches.length >= BATCH_LIMIT && <Box sx={{ ...note, mt: 1, fontSize: 12 }}>
            {`Only the ${BATCH_LIMIT} deliveries with the highest return rate are listed, across all suppliers.`}
          </Box>}
        </Collapse>
      </>}
    </Box>
  );
}
