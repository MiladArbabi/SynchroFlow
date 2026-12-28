import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Box, Button, Divider, ListSubheader, Menu, MenuItem, TextField, Typography, useMediaQuery } from '@mui/material';
import { useSearchParams } from 'react-router-dom';
import { axiosInstance } from 'api/axiosConfig';
import { ExportDrawer } from '../../components/ExportDrawer';
import { daysLeftText } from './ItemStockSection';
import { useProductsOperatorSummary } from './useProductsOperatorSummary';
import { VariantDetailModalHost } from '../ft2-pages/VariantDetailModalHost';
import { StockActions, stockItemName, stockLines, belowZeroLines, type StockFacts } from '../orders/StockShortage';

const views = { needs: 'Needs action', reorder: 'Reorder soon', incoming: 'On the way', low: 'Low', all: 'All' };
type View = keyof typeof views;
type Plan = 'forecast' | 'sourcing';
const noAccess = { forecast: false, sourcing: false, exports: false };
type StockPage = {
  /** Shown by the server: a plan without Reorder soon gets Low. */
  view?: View;
  rows: StockFacts[];
  counts: Record<Exclude<View, 'reorder'>, number> & { reorder?: number };
  total: number;
  page: number;
  limit: number;
};

// INV-04B: one choice per group; an item must match every chosen group.
const filterGroups: Array<{ plan: Plan; label: string; options: Record<string, string> }> = [
  { plan: 'forecast', label: 'Running out', options: {
    critical: 'Critical', soon: 'Reorder soon', data_missing: 'Data needed', healthy: 'Enough stock', no_sales: 'No recent sales' } },
  { plan: 'sourcing', label: 'Supplier', options: { no_supplier: 'No supplier yet', no_history: 'Never ordered' } },
  { plan: 'sourcing', label: 'Purchasing', options: { not_started: 'Not started', planned: 'Planned', draft: 'In draft', ordered: 'Ordered' } },
];
const sorts: Array<{ key: string; label: string; plan: Plan | null }> = [
  { key: 'name', label: 'Name A–Z', plan: null },
  { key: 'priority', label: 'Most urgent first', plan: 'forecast' },
  { key: 'oldest', label: 'Oldest order first', plan: 'sourcing' },
  { key: 'short', label: 'Most to order first', plan: 'sourcing' },
  { key: 'soonest', label: 'Runs out first', plan: 'forecast' },
];

const button = { minHeight: 44, minWidth: 44, textTransform: 'none', color: 'var(--ink-2)' } as const;
const tool = { ...button, border: '1px solid var(--rule)', borderRadius: '6px', px: 1.5 } as const;
const menuItem = { minHeight: 44, fontSize: 14 } as const;
const range = { preset: 'past_30_days', from: null, to: null } as const;

/** Whole-shop figures, read only when opened. A figure that is not known says so, never 0. */
function StockTotals() {
  const query = useProductsOperatorSummary(range);
  if (query.isLoading) return <Typography role="status" sx={{ fontSize: 13 }}>Loading totals…</Typography>;
  const state = query.data?.inventoryState;
  if (query.isError || !state) return (
    <Box role="alert" sx={{ fontSize: 13 }}>Totals could not be loaded.
      <Button sx={button} onClick={() => void query.refetch()}>Try again</Button>
    </Box>
  );
  const blocked = query.data?.sellability?.blockedReasons;
  const figures: Array<[string, number | null | undefined]> = [
    ['On hand', state.onHandUnits], ['Available', state.availableUnits], ['Reserved', state.reservedUnits],
    ['Items not received', blocked?.noInventory], ['Items below zero', blocked?.phantom], ['Items without a pick location', state.noValidPickLocationCount],
  ];
  return (
    <Box component="dl" sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 3, rowGap: 1, m: 0 }}>
      {figures.map(([label, value]) => (
        <Box key={label}>
          <Typography component="dt" sx={{ fontSize: 12, color: 'var(--ink-3)' }}>{label}</Typography>
          <Typography component="dd" sx={{ m: 0, fontSize: 16, fontWeight: 500 }}>{value?.toLocaleString() ?? 'Unknown'}</Typography>
        </Box>
      ))}
    </Box>
  );
}

/** `has`: what this plan and role show here. The server applies the same rules to the data. */
export default function StockWorkspace({ has = noAccess }: { has?: Record<Plan | 'exports', boolean> }) {
  const [params, setParams] = useSearchParams();
  const phone = useMediaQuery('(max-width: 599.95px)');
  const [totalsOpen, setTotalsOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [filterAnchor, setFilterAnchor] = useState<HTMLElement | null>(null);
  const [sortAnchor, setSortAnchor] = useState<HTMLElement | null>(null);

  const requested = params.get('view');
  const known: View = requested && Object.prototype.hasOwnProperty.call(views, requested) ? requested as View : 'needs';
  const view: View = known === 'reorder' && !has.forecast ? 'low' : known;
  const groups = filterGroups.filter((group) => has[group.plan]);
  const chosen = (params.get('filter') ?? '').split(',');
  const filters = groups.flatMap((group) => chosen.filter((key) => Object.prototype.hasOwnProperty.call(group.options, key)).slice(0, 1));
  const filter = filters.join(',');
  const choices = sorts.filter(({ plan }) => plan === null || has[plan]);
  // Without a choice, Reorder soon starts with what runs out first in the order of work.
  const usual = view === 'reorder' ? 'priority' : 'name';
  const sort = choices.find(({ key }) => key === params.get('sort'))?.key ?? usual;
  const search = params.get('search') ?? '';
  const page = Math.max(1, Number(params.get('page')) || 1);
  const variantId = params.get('variant');
  const change = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    if (!('page' in changes) && !('variant' in changes)) next.delete('page');
    setParams(next, { replace: true });
  };
  const update = (key: string, value: string) => change({ [key]: value });
  const pick = (group: typeof filterGroups[number], key: string) => update('filter', [
    ...filters.filter((other) => !Object.prototype.hasOwnProperty.call(group.options, other)), ...(filters.includes(key) ? [] : [key]),
  ].join(','));
  const extra = { ...(filter ? { filter } : {}), ...(sort !== usual ? { sort } : {}) };
  const query = useQuery<StockPage>({
    queryKey: ['products', 'stock', view, search, page, filter, sort],
    queryFn: async ({ signal }) => {
      const { data } = await axiosInstance.get('/api/v1/modules/products/stock', {
        params: { view, search, page, ...extra }, signal,
      });
      if (!Array.isArray(data?.rows) || !data.counts) throw new Error('Incomplete stock page');
      return data;
    },
    retry: false,
  });
  const result = query.data;
  // Working out who runs out covers the whole shop, so other views ask for this one count apart.
  const reorder = useQuery<number>({
    queryKey: ['products', 'stock', 'reorder-count', search, filter],
    enabled: has.forecast && Boolean(result) && result?.counts.reorder === undefined,
    placeholderData: keepPreviousData,
    retry: false,
    queryFn: async ({ signal }) => {
      const { data } = await axiosInstance.get('/api/v1/modules/products/stock', {
        params: { view: 'reorder', search, page: 1, limit: 1, ...(filter ? { filter } : {}) }, signal,
      });
      if (typeof data?.counts?.reorder !== 'number') throw new Error('Incomplete stock count');
      return data.counts.reorder;
    },
  });
  const count = (key: View) => key === 'reorder' ? result?.counts.reorder ?? reorder.data : result?.counts[key];
  const pages = result ? Math.ceil((count(view) ?? 0) / result.limit) : 0;
  // Another item is not part of the order this address came from.
  const open = (id: string) => change({ variant: id, orderId: '', treatmentKey: '' });
  const exportButton = has.exports && <Button sx={tool} onClick={() => setExporting(true)}>Export</Button>;
  return (
    <Box sx={{ height: '100%', minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column',
      p: { xs: 1.5, md: 3 }, gap: 1, boxSizing: 'border-box', color: 'var(--ink)' }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Typography component="h1" sx={{ fontSize: 22, fontWeight: 500, mr: 'auto' }}>Stock</Typography>
        <Button sx={tool} aria-expanded={totalsOpen} aria-controls="stock-totals" onClick={() => setTotalsOpen(!totalsOpen)}>Totals</Button>
        {!phone && exportButton}
      </Box>
      <Box id="stock-totals" role="region" aria-label="Totals" hidden={!totalsOpen} sx={totalsOpen
        ? { p: 1.5, border: '1px solid var(--rule)', borderRadius: '8px', display: 'grid', gap: 1, justifyItems: 'start' } : { display: 'none' }}>
        {totalsOpen && <><StockTotals />{phone && exportButton}</>}
      </Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
        <Box role="group" aria-label="Stock views" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
          {(Object.keys(views) as View[]).filter(key => key !== 'reorder' || has.forecast).map(key => (
            <Button key={key} aria-pressed={view === key} onClick={() => update('view', key)}
              sx={{ ...button, bgcolor: view === key ? 'var(--accent-ghost)' : 'transparent' }}>
              {views[key]} {count(key) ?? ''}
            </Button>
          ))}
        </Box>
        <TextField type="search" size="small" placeholder="Search item or SKU" value={search}
          inputProps={{ 'aria-label': 'Search item or SKU', maxLength: 200 }}
          onChange={event => update('search', event.target.value)}
          sx={{ flex: '1 1 220px', minWidth: 0, '& input': { minHeight: 44, boxSizing: 'border-box' } }} />
        {groups.length > 0 && <>
          <Button sx={tool} aria-haspopup="menu" aria-expanded={filterAnchor !== null} onClick={event => setFilterAnchor(event.currentTarget)}>
            {filters.length ? `Filter · ${filters.length}` : 'Filter'}
          </Button>
          <Button sx={tool} aria-haspopup="menu" aria-expanded={sortAnchor !== null}
            aria-label={`Sort: ${sorts.find(({ key }) => key === sort)?.label}`} onClick={event => setSortAnchor(event.currentTarget)}>Sort</Button>
          <Menu anchorEl={filterAnchor} open={filterAnchor !== null} onClose={() => setFilterAnchor(null)} MenuListProps={{ 'aria-label': 'Filter' }}>
            {groups.flatMap(group => [
              <ListSubheader key={group.label} sx={{ lineHeight: '32px', fontSize: 12 }}>{group.label}</ListSubheader>,
              ...Object.entries(group.options).map(([key, label]) => (
                <MenuItem key={key} role="menuitemradio" aria-checked={filters.includes(key)} selected={filters.includes(key)}
                  sx={menuItem} onClick={() => pick(group, key)}>{label}</MenuItem>
              )),
            ])}
            <Divider />
            <MenuItem sx={menuItem} disabled={!filters.length} onClick={() => { update('filter', ''); setFilterAnchor(null); }}>Clear filters</MenuItem>
          </Menu>
          <Menu anchorEl={sortAnchor} open={sortAnchor !== null} onClose={() => setSortAnchor(null)} MenuListProps={{ 'aria-label': 'Sort' }}>
            {choices.map(({ key, label }) => (
              <MenuItem key={key} role="menuitemradio" aria-checked={sort === key} selected={sort === key} sx={menuItem}
                onClick={() => { update('sort', key === usual ? '' : key); setSortAnchor(null); }}>{label}</MenuItem>
            ))}
          </Menu>
        </>}
      </Box>
      <Box role="region" aria-label="Stock items" sx={{ flex: 1, minHeight: 0, overflowY: 'auto',
        overflowWrap: 'anywhere', borderTop: '1px solid var(--rule)' }}>
        {query.isLoading && <Typography role="status">Loading stock…</Typography>}
        {query.isError && <Box role="alert">Stock could not be loaded.
          <Button sx={button} onClick={() => void query.refetch()}>Try again</Button>
        </Box>}
        {!query.isError && result?.rows.length === 0 && (
          <Typography sx={{ py: 2 }}>{search.trim() || filters.length ? 'No matching items.' : result.total === 0
            ? 'No items yet.' : view === 'needs' ? 'Nothing needs attention.' : 'No items in this view.'}</Typography>
        )}
        {!query.isError && result?.rows.map(item => {
          const supply = item.supply;
          const complete = Boolean(item.nextStep && Array.isArray(supply?.deliveries)
            && Array.isArray(supply?.belowZero) && Number.isFinite(supply?.available)
            && Number.isFinite(supply?.needed) && Number.isFinite(supply?.short));
          return (
            <Box key={item.variantId} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center',
              gap: 1.5, py: 1.5, borderBottom: '1px solid var(--rule)', '& button': { minHeight: 44, minWidth: 44 } }}>
              <Box sx={{ flex: '1 1 200px', minWidth: 0 }}>
                <Button sx={{ ...button, textAlign: 'left', px: 0, fontWeight: 600 }} onClick={() => open(item.variantId)}>
                  {stockItemName(item)}
                </Button>
                <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>{item.identity.sku}</Typography>
              </Box>
              <Box sx={{ flex: '2 1 250px', minWidth: 0 }}>
                <Typography sx={{ fontSize: 14 }}>Available {supply?.available ?? 'Unknown'} · Needed {supply?.needed ?? 'Unknown'}
                  {complete && supply.short > 0 && ` · ${supply.short} short`}
                </Typography>
                {complete && [
                  ...stockLines(item), ...belowZeroLines(item),
                  ...(item.hasSupplier === false && (item.nextStep.main?.type === 'order' || item.nextStep.order) ? ['No supplier yet'] : []),
                  ...(typeof item.forecast?.daysLeft === 'number' ? [daysLeftText(item.forecast.daysLeft)] : []),
                ].map(line => (
                  <Typography key={line} sx={{ fontSize: 13, color: 'var(--ink-3)' }}>{line}</Typography>
                ))}
              </Box>
              {complete && <StockActions item={item} part="row" onOpenItem={open} onRefused={() => void query.refetch()} />}
            </Box>
          );
        })}
      </Box>
      {result && pages > 1 && <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <Button sx={button} disabled={result.page === 1} onClick={() => update('page', String(result.page - 1))}>Previous</Button>
        <Typography>Page {result.page} of {pages}</Typography>
        <Button sx={button} disabled={result.page >= pages} onClick={() => update('page', String(result.page + 1))}>Next</Button>
      </Box>}
      <VariantDetailModalHost stockOnly variantId={variantId} orderId={params.get('orderId') ?? undefined}
        treatmentKey={params.get('treatmentKey') ?? undefined} onClose={() => open('')} />
      {has.exports && <ExportDrawer open={exporting} onClose={() => setExporting(false)} reportIds={['products']} />}
    </Box>
  );
}
