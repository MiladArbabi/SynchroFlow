// Canonical Items ledger. The legacy filename remains an import compatibility boundary.
import { useContext, useEffect, useState, type ReactNode } from 'react';
import { Box, Button, Typography, Dialog, DialogTitle, DialogContent } from '@mui/material';
import { useSearchParams } from 'react-router-dom';
import useConfig from 'hooks/useConfig';
import { FilterChipGroup, InlineNotice, ListPagination, ListSearchField, OperationalContextShell, PulseActionRow, PulseGroup, PulsePanel, type Metric, SortHeader, nextSort, sortRows, type ListSort } from '@lasyncro/shared/ui';
import type { FT2DateRange } from '@lasyncro/ui-ft2';
import { useProductsCatalog, type CatalogVariant } from '../products/useProductsCatalog';
import { VariantDetailModalHost } from './VariantDetailModalHost';
import { CsvUploadRow } from '../../components/CostEntryPanel';
import { AuthContext } from 'contexts/AuthContext';
import { CARD_RADIUS, PAGE_FRAME, PAGE_TITLE } from '@lasyncro/shared/ui/pageFrame';

export function itemCostState(item: CatalogVariant) {
  return item.cost_state ?? (item.unit_cost === undefined ? 'unavailable' : item.unit_cost === null || item.unit_cost <= 0 ? 'missing' : 'present');
}
export function itemSignals(item: CatalogVariant): string[] {
  return [!item.sku?.trim() && 'Missing SKU', item.scan_identity_issue && 'Identity issue',
    itemCostState(item) === 'missing' && 'Missing cost', !item.has_inventory_record && 'Not received']
    .filter((value): value is string => Boolean(value));
}
const panel = { border: '0.5px solid var(--rule)', borderRadius: CARD_RADIUS, bgcolor: 'var(--surface)', minWidth: 0 };
const control = { fontFamily: 'inherit', fontSize: 12, textTransform: 'none' as const, color: 'var(--ink-2)' };

/** Same rule as the low-stock alert: active, with recorded stock, 3 or fewer available. */
function isLowStock(item: CatalogVariant): boolean {
  return item.status === 'active' && item.has_inventory_record && item.available_quantity != null && item.available_quantity <= 3;
}

/** The amount as recorded: no currency is claimed for it. */
/** Columns whose value every loaded item carries. "Signal" is a set of flags and does not sort. */
const COLUMN_VALUES = {
  item: (v: CatalogVariant) => v.variant_title && v.variant_title !== 'Default Title' ? v.variant_title : v.product_title,
  identity: (v: CatalogVariant) => v.sku,
  'on-hand': (v: CatalogVariant) => v.has_inventory_record ? v.on_hand_quantity : null,
  available: (v: CatalogVariant) => v.has_inventory_record ? v.available_quantity : null,
  cost: (v: CatalogVariant) => itemCostState(v) === 'present' ? v.unit_cost : null,
};
type Column = keyof typeof COLUMN_VALUES;
const formatCost = (cost: number | null | undefined) =>
  typeof cost === 'number' ? cost.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';

export default function ProductsCatalogPage(_props: { range: FT2DateRange; onChange: (range: FT2DateRange) => void }) {
  const { state: { isOpsConsoleOpen } } = useConfig();
  const query = useProductsCatalog();
  // Owner-ratified: unit cost, missing-cost triage and cost import are owner/admin only.
  // Fails closed: no auth context means no financial visibility.
  const role = useContext(AuthContext)?.user?.role;
  const canViewFinancials = role === 'owner' || role === 'admin';
  const [params, setParams] = useSearchParams();
  const [importOpen, setImportOpen] = useState(false);
  const variants = query.data?.variants ?? [];
  const variantId = params.get('variant');
  const search = params.get('search') ?? '';
  const requestedFilter = params.get('filter') ?? 'all';
  const filter = !canViewFinancials && requestedFilter === 'missing-cost' ? 'all' : requestedFilter;
  const update = (key: string, value: string, resetPage = false) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value); else next.delete(key);
    if (resetPage) next.delete('page');
    setParams(next, { replace: true });
  };
  const closeDetail = () => update('variant', '');
  useEffect(() => {
    if (variantId && query.isSuccess && !variants.some(v => v.lasyncro_variant_id === variantId)) {
      const next = new URLSearchParams(params); next.delete('variant'); setParams(next, { replace: true });
    }
  }, [variantId, query.isSuccess, query.data, params, setParams]);
  const matchesFilter = (item: CatalogVariant) => {
    if (filter === 'missing-cost') return itemCostState(item) === 'missing';
    if (filter === 'not-received') return !item.has_inventory_record;
    if (filter === 'low-stock') return isLowStock(item);
    if (filter === 'missing-sku') return !item.sku?.trim();
    if (filter === 'identity-issues') return item.scan_identity_issue === true;
    return true;
  };
  const filtered = variants.filter(v => matchesFilter(v) &&
    [v.product_title, v.variant_title, v.sku, v.barcode, v.lasyncro_barcode].some(value => value?.toLowerCase().includes(search.toLowerCase())));
  const sortKey = params.get('sort') as Column | null;
  const sort: ListSort<Column> | null = sortKey && Object.prototype.hasOwnProperty.call(COLUMN_VALUES, sortKey) && (sortKey !== 'cost' || canViewFinancials)
    ? { key: sortKey, dir: params.get('dir') === 'desc' ? 'desc' : 'asc' } : null;
  // The catalogue is loaded whole, so this orders every item, not one page.
  const ordered = sort ? sortRows(filtered, COLUMN_VALUES[sort.key], sort.dir) : filtered;
  const sortBy = (key: Column) => {
    const next = nextSort(sort, key);
    const search_ = new URLSearchParams(params);
    search_.set('sort', next.key); search_.set('dir', next.dir); search_.delete('page');
    setParams(search_, { replace: true });
  };
  const columns: [string, Column | null][] = [['Item', 'item'], ['Identity', 'identity'], ['On hand', 'on-hand'], ['Available', 'available'],
    ...(canViewFinancials ? [['Unit cost', 'cost'] as [string, Column]] : []), ['Signal', null]];
  const pages = Math.max(1, Math.ceil(filtered.length / 10));
  const requestedPage = Number(params.get('page'));
  const page = Math.min(pages, Math.max(1, Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 1));
  const choices = [['all', 'All'], ['identity-issues', 'Identity issues'], ['missing-cost', 'Missing cost'], ['not-received', 'Not received'], ['low-stock', 'Low stock'], ['missing-sku', 'Missing SKU']]
    .filter(([key]) => canViewFinancials || key !== 'missing-cost');
  // Shared Pulse container: static figures, and one row per issue that opens
  // the ledger on the items it names. Unknown is never zero.
  const metric = (label: string, value: number): Metric => ({ label, value: query.isSuccess ? value : '—' });
  const issue = (label: string, selection: string, count: number) => query.isSuccess && count > 0
    ? [<PulseActionRow key={selection} state="attention" label={label} onClick={() => update('filter', selection, true)} />] : [];
  const scanIssues = variants.filter(v => v.scan_identity_issue === true).length;
  const missingSku = variants.filter(v => !v.sku?.trim()).length;
  const missingCost = variants.filter(v => itemCostState(v) === 'missing').length;
  const notReceived = variants.filter(v => !v.has_inventory_record).length;
  const stateGroups: { label: string; metrics: Metric[]; rows?: ReactNode[] }[] = [
    { label: 'Catalog', metrics: [
      metric('Items', variants.length),
      metric('Products', new Set(variants.map(v => v.lasyncro_product_id)).size),
    ] },
    { label: 'Identity', metrics: [metric('Scan identity issues', scanIssues), metric('Missing SKU', missingSku)],
      rows: [...issue('Review scan identity issues', 'identity-issues', scanIssues), ...issue('Review missing SKUs', 'missing-sku', missingSku)] },
    { label: 'Setup', metrics: [...(canViewFinancials ? [metric('Missing cost', missingCost)] : []), metric('Not received', notReceived)],
      rows: [...(canViewFinancials ? issue('Review missing costs', 'missing-cost', missingCost) : []), ...issue('Review items not received', 'not-received', notReceived)] },
  ];
  return <>
    {/* Viewport-bounded from lg, as Outbound: only the rows scroll. */}
    <Box sx={{ bgcolor: 'var(--bg)', minHeight: '100%', height: { lg: '100%' }, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      <Box sx={{ ...PAGE_FRAME, flex: { lg: 1 }, minHeight: { lg: 0 }, display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
        <Typography component="h1" sx={{ ...PAGE_TITLE, mr: 'auto' }}>Items</Typography>
        {canViewFinancials && <Button variant="outlined" sx={{ textTransform: 'none', minHeight: 32, '@media (pointer: coarse)': { minHeight: 44 } }} onClick={() => setImportOpen(true)}>Upload items</Button>}
      </Box>
      <Box sx={{ display: 'flex', flexDirection: 'column', flex: { lg: 1 }, minHeight: { lg: 0 },
        '& > [data-operational-context-shell]': { flex: { lg: 1 }, minHeight: { lg: 0 }, gridTemplateRows: { lg: 'minmax(0, 1fr)' } },
        '& [data-shell-track]': { minHeight: { lg: 0 } } }}>
      <OperationalContextShell suppressRail={isOpsConsoleOpen} primary={
        <Box sx={{ minWidth: 0, height: { lg: '100%' }, display: 'flex', flexDirection: 'column' }}>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mb: 2, flexShrink: 0 }}>
            <FilterChipGroup label="Item filters" options={choices.map(([key, label]) => ({ key, label }))} active={filter} onSelect={key => update('filter', key, true)} />
            <Box sx={{ flex: '1 1 200px', minWidth: 0 }}>
              <ListSearchField fill label="Search item, SKU, barcode" value={search} onChange={value => update('search', value, true)} />
            </Box>
          </Box>
        <Box role="region" aria-label="Items ledger" sx={{ ...panel, flex: { lg: 1 }, minHeight: 360, display: 'flex', flexDirection: 'column' }}>
          <Box sx={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
            {query.isLoading ? <Typography sx={{ p: 2 }}>Loading catalog…</Typography> : query.isError ?
              <Box sx={{ p: 1.5 }}><InlineNotice tone="error" action={<Button onClick={() => void query.refetch()}>Retry</Button>}>Items are temporarily unavailable.</InlineNotice></Box> :
              <Box component="table" sx={{ width: '100%', tableLayout: 'fixed', borderCollapse: 'collapse', fontSize: 12, '& th, & td': { p: '3px 8px', textAlign: 'left', overflowWrap: 'anywhere', borderBottom: '0.5px solid var(--rule)' }, '& th': { py: '2px', fontWeight: 500, color: 'var(--ink-3)', bgcolor: 'var(--surface)', position: 'sticky', top: 0, zIndex: 1 },
                // Narrow screens: each item is its own block with every figure labelled.
                '@media (max-width: 599.95px)': { display: 'block', '& colgroup': { display: 'none' }, '& thead, & thead tr': { display: 'flex', flexWrap: 'wrap', columnGap: 1 }, '& th': { border: 0, position: 'static' }, '& tbody': { display: 'block' },
                  '& tr': { display: 'grid', gridTemplateColumns: '1fr 1fr', p: '6px 4px', borderBottom: '0.5px solid var(--rule)' },
                  '& td': { border: 0 }, '& td:first-of-type': { gridColumn: '1 / -1' },
                  '& td[data-label]::before': { content: 'attr(data-label) ": "', color: 'var(--ink-3)' } } }}>
                <colgroup><col style={{ width: '25%' }} /><col style={{ width: '23%' }} /><col style={{ width: '11%' }} /><col style={{ width: '11%' }} />{canViewFinancials && <col style={{ width: '13%' }} />}<col style={{ width: '17%' }} /></colgroup>
                <thead><tr>{columns.map(([label, key]) => <th key={label} scope="col" aria-sort={key && sort?.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  {key ? <SortHeader label={label} active={sort?.key === key} dir={sort?.dir ?? 'asc'} onClick={() => sortBy(key)} /> : label}
                </th>)}</tr></thead>
                <tbody>{ordered.slice((page - 1) * 10, page * 10).map(v => <tr key={v.lasyncro_variant_id}>
                  <td><Button sx={{ ...control, p: 0, minHeight: 40, lineHeight: 1.35, textAlign: 'left', display: 'flex', gap: 1, justifyContent: 'flex-start', width: '100%', '@media (pointer: coarse)': { minHeight: 44 } }} onClick={() => update('variant', v.lasyncro_variant_id)}>
                    {v.image_url && <img src={v.image_url} alt="" width={28} height={28} style={{ objectFit: 'cover', borderRadius: 4 }} />}
                    <span><span style={{ display: 'block' }}>{v.variant_title && v.variant_title !== 'Default Title' ? v.variant_title : v.product_title ?? 'Unknown item'}</span><span style={{ display: 'block', fontSize: 11, color: 'var(--ink-3)' }}>{v.product_title}</span></span>
                  </Button></td>
                  <td data-label="Identity">{v.sku || 'No SKU'}<Typography sx={{ fontSize: 11, lineHeight: 1.35, color: 'var(--ink-3)' }}>{[v.barcode, v.lasyncro_barcode].filter(Boolean).join(' · ')}</Typography></td>
                  <td data-label="On hand">{v.has_inventory_record ? v.on_hand_quantity ?? '—' : '—'}</td><td data-label="Available">{v.has_inventory_record ? v.available_quantity ?? '—' : '—'}</td>
                  {canViewFinancials && <td data-label="Unit cost">{itemCostState(v) === 'present' ? formatCost(v.unit_cost) : itemCostState(v) === 'missing' ? 'Missing' : '—'}</td>}<td data-label="Signal"><Box component="span" sx={{ fontSize: 12, color: itemSignals(v).length ? 'var(--warning-ink)' : 'var(--ink-4)' }}>{itemSignals(v).join(' · ') || '—'}</Box></td>
                </tr>)}</tbody>
              </Box>}
            {query.isSuccess && !filtered.length && <Typography sx={{ p: 2 }}>{variants.length ? 'No matching items.' : 'No items yet.'}</Typography>}
          </Box>
          {query.isSuccess && (
            <ListPagination page={page} perPage={10} total={filtered.length} noun="items" onPage={next => update('page', String(next))} />
          )}
        </Box>
        </Box>
      } rail={
        <PulsePanel title="Item state">
          {stateGroups.map(group => <PulseGroup key={group.label} label={group.label} metrics={group.metrics} rows={group.rows} />)}
        </PulsePanel>
      } />
      </Box>
      </Box>
    </Box>
    <Dialog open={canViewFinancials && importOpen} onClose={() => setImportOpen(false)} maxWidth="sm" fullWidth><DialogTitle>Import costs CSV</DialogTitle><DialogContent>{importOpen && <CsvUploadRow />}<Button onClick={() => setImportOpen(false)}>Close</Button></DialogContent></Dialog>
    <VariantDetailModalHost variantId={variantId} onClose={closeDetail} />
  </>;
}
