import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Box, Button, Typography } from '@mui/material';
import useConfig from 'hooks/useConfig';
import { useSearchParams } from 'react-router-dom';
import { axiosInstance } from 'api/axiosConfig';
import { FilterChipGroup, InlineNotice, ListPagination, ListSearchField, OperationalContextShell, PulseActionRow, PulseGroup, PulsePanel, SortHeader, TABLE_DENSITY } from '@lasyncro/shared/ui';
import { daysLeftText } from './ItemStockSection';
import { useProductsOperatorSummary } from './useProductsOperatorSummary';
import { VariantDetailModalHost } from '../ft2-pages/VariantDetailModalHost';
import { NOT_COUNTED, StockActions, stockItemName, stockLines, belowZeroLines, type StockFacts } from '../orders/StockShortage';
import { PAGE_FRAME, PAGE_TITLE } from '@lasyncro/shared/ui/pageFrame';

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
const range = { preset: 'past_30_days', from: null, to: null } as const;

/** One track per column; the header and every row share it. */
const COLUMNS = { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) minmax(0, 1.5fr) minmax(0, 1fr)' };

/** Whole-shop figures in the shared Pulse. A figure that is not known says so, never 0. */
function InventoryPulse() {
  const query = useProductsOperatorSummary(range);
  const state = query.data?.inventoryState;
  const blocked = query.data?.sellability?.blockedReasons;
  const metric = (label: string, value: number | null | undefined) => value === null || value === undefined
    ? { label, value: 'Unavailable', unknown: true } : { label, value: value.toLocaleString() };
  return (
    <PulsePanel title="Inventory state">
      {query.isLoading ? <PulseActionRow state="loading" label="Loading totals…" />
        : query.isError || !state ? (
          <InlineNotice tone="error" action={<Button sx={button} onClick={() => void query.refetch()}>Try again</Button>}>
            Totals could not be loaded.
          </InlineNotice>
        ) : <>
          <PulseGroup label="Units" metrics={[metric('On hand', state.onHandUnits), metric('Available', state.availableUnits), metric('Reserved', state.reservedUnits)]} />
          <PulseGroup label="Items" metrics={[metric('Items not received', blocked?.noInventory), metric('Items below zero', blocked?.phantom),
            metric('Items without a pick location', state.noValidPickLocationCount)]} />
        </>}
    </PulsePanel>
  );
}

/** `has`: what this plan and role show here. The server applies the same rules to the data. */
export default function StockWorkspace({ has = noAccess }: { has?: Record<Plan | 'exports', boolean> }) {
  const [params, setParams] = useSearchParams();
  const { state: { isOpsConsoleOpen } } = useConfig();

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
    // Earlier rows stay on screen while the next ones load; they cannot be acted on.
    placeholderData: keepPreviousData,
    retry: false,
  });
  const result = query.data;
  const stale = query.isPlaceholderData;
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
  // Another item is not part of the order this address came from.
  const open = (id: string) => change({ variant: id, orderId: '', treatmentKey: '' });
  return (
    // Outbound's list geometry: viewport-bounded from lg, only the rows scroll.
    <Box sx={{ bgcolor: 'var(--bg)', color: 'var(--ink)', minHeight: '100%', height: { lg: '100%' }, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
      <Box sx={{ ...PAGE_FRAME, flex: { lg: 1 }, minHeight: { lg: 0 }, display: 'flex', flexDirection: 'column' }}>
      {/* As tall as the Items title row, which holds a button, so both tables start level. */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5, flexShrink: 0, minHeight: '36.5px', '@media (pointer: coarse)': { minHeight: 44 } }}>
        <Typography component="h1" sx={{ ...PAGE_TITLE, mr: 'auto' }}>Stock</Typography>
      </Box>
      <Box sx={{ display: 'flex', flexDirection: 'column', flex: { lg: 1 }, minHeight: { lg: 0 },
        '& > [data-operational-context-shell]': { flex: { lg: 1 }, minHeight: { lg: 0 }, gridTemplateRows: { lg: 'minmax(0, 1fr)' } },
        '& [data-shell-track]': { minHeight: { lg: 0 } } }}>
      <OperationalContextShell suppressRail={isOpsConsoleOpen} rail={<InventoryPulse />} primary={
        <Box sx={{ minWidth: 0, height: { lg: '100%' }, display: 'flex', flexDirection: 'column' }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', mb: 2, flexShrink: 0 }}>
        <FilterChipGroup label="Stock views" active={view} onSelect={key => update('view', key)}
          options={(Object.keys(views) as View[]).filter(key => key !== 'reorder' || has.forecast)
            .map(key => ({ key, label: `${views[key]} ${count(key) ?? ''}`.trim() }))} />
        <Box sx={{ flex: '1 1 220px', minWidth: 0 }}>
          <ListSearchField fill label="Search item or SKU" maxLength={200} value={search} onChange={value => update('search', value)} />
        </Box>
        {/* A filter arrives only by link; it is named here and removed with one press. */}
        {filters.length > 0 && (
          <FilterChipGroup label="Applied filters" active={new Set(filters)}
            options={filters.map(key => ({ key, label: `${groups.map(group => group.options[key]).find(Boolean)} ×` }))}
            onSelect={key => update('filter', filters.filter(other => other !== key).join(','))} />
        )}
      </Box>
        <Box sx={{ ...TABLE_DENSITY.panel, overflow: 'hidden', flex: { lg: 1 }, minHeight: { lg: 0 }, display: 'flex', flexDirection: 'column' }}>
        {/* A heading sorts only where the server has that order for the whole list. */}
        <Box sx={{ display: { xs: 'flex', sm: 'grid' }, flexWrap: 'wrap', gridTemplateColumns: COLUMNS, alignItems: 'center', columnGap: 2, px: TABLE_DENSITY.cellPx, py: TABLE_DENSITY.headerPy, borderBottom: TABLE_DENSITY.rule, flexShrink: 0 }}>
          {([['Item', 'name', 'asc'], ['Stock', 'short', 'desc'], ['Next step', 'priority', 'desc']] as const).map(([label, key, dir]) => (
            choices.some(choice => choice.key === key) ? (
              <SortHeader key={key} label={label} active={sort === key} dir={dir} onClick={() => update('sort', key === usual ? '' : key)} />
            ) : (
              <Typography key={key} sx={{ fontSize: 11, fontWeight: 500, letterSpacing: { xs: 0, lg: '0.06em' }, textTransform: 'uppercase', color: 'var(--ink-3)', minHeight: 32, display: 'flex', alignItems: 'center' }}>{label}</Typography>
            )
          ))}
        </Box>
      <Box role="region" aria-label="Stock items" sx={{ flex: 1, minHeight: 0, overflowY: 'auto', overflowWrap: 'anywhere', '& > [role=status], & > p': { px: TABLE_DENSITY.cellPx } }}>
        {query.isLoading && <Typography role="status">Loading stock…</Typography>}
        {query.isError && <InlineNotice tone="error" spacing={{ mt: 1 }}
          action={<Button sx={button} onClick={() => void query.refetch()}>Try again</Button>}>Stock could not be loaded.</InlineNotice>}
        {stale && <Typography role="status" sx={{ py: 0.75, fontSize: 12.5, color: 'var(--ink-3)' }}>Showing earlier results while loading…</Typography>}
        {!query.isError && result?.rows.length === 0 && (
          <Typography sx={{ py: 2 }}>{search.trim() || filters.length ? 'No matching items.' : result.total === 0
            ? 'No items yet.' : view === 'needs' ? 'Nothing needs attention.' : 'No items in this view.'}</Typography>
        )}
        {/* A disabled fieldset turns off every control of the earlier rows. */}
        <Box component="fieldset" disabled={stale} sx={{ border: 0, m: 0, p: 0, minWidth: 0, opacity: stale ? 0.55 : 1 }}>
        {!query.isError && result?.rows.map(item => {
          const supply = item.supply;
          const complete = Boolean(item.nextStep && Array.isArray(supply?.deliveries)
            && Array.isArray(supply?.belowZero) && Number.isFinite(supply?.available)
            && Number.isFinite(supply?.needed) && Number.isFinite(supply?.short));
          return (
            <Box key={item.variantId} sx={{ display: 'grid', gridTemplateColumns: COLUMNS, alignItems: 'center',
              columnGap: 2, rowGap: 0.5, py: TABLE_DENSITY.cellPy, px: TABLE_DENSITY.cellPx, borderBottom: TABLE_DENSITY.rule, fontSize: TABLE_DENSITY.fontSize }}>
              <Button sx={{ ...button, p: 0, minWidth: 0, width: '100%', minHeight: TABLE_DENSITY.contentHeight, fontSize: TABLE_DENSITY.fontSize, lineHeight: TABLE_DENSITY.lineHeight,
                textAlign: 'left', justifyContent: 'flex-start', '@media (pointer: coarse)': { minHeight: TABLE_DENSITY.touchHeight } }} onClick={() => open(item.variantId)}>
                <span>
                  <span style={{ display: 'block' }}>{stockItemName(item)}</span>
                  <span style={{ display: 'block', fontSize: TABLE_DENSITY.secondarySize, color: 'var(--ink-3)' }}>{item.identity.sku}</span>
                </span>
              </Button>
              <Box sx={{ minWidth: 0 }}>
                <Typography sx={{ fontSize: TABLE_DENSITY.fontSize, lineHeight: TABLE_DENSITY.lineHeight }}>{supply?.uncounted ? NOT_COUNTED : `Available ${supply?.available ?? 'Unavailable'}`} · Needed {supply?.needed ?? 'Unavailable'}
                  {complete && !supply.uncounted && supply.short > 0 && ` · ${supply.short} short`}
                </Typography>
                {/* Every further fact, on one wrapping line. */}
                {complete && (
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1.5 }}>
                    {[
                      ...stockLines(item), ...belowZeroLines(item),
                      ...(item.nextStep.stillShort && item.nextStep.main && item.nextStep.main.type !== 'order' ? [`Still short ${item.nextStep.stillShort}`] : []),
                      ...(item.hasSupplier === false && (item.nextStep.main?.type === 'order' || item.nextStep.order) ? ['No supplier yet'] : []),
                      ...(typeof item.forecast?.daysLeft === 'number' ? [daysLeftText(item.forecast.daysLeft)] : []),
                    ].map(line => (
                      <Typography key={line} sx={{ fontSize: TABLE_DENSITY.secondarySize, lineHeight: TABLE_DENSITY.lineHeight, color: 'var(--ink-3)' }}>{line}</Typography>
                    ))}
                  </Box>
                )}
              </Box>
              {complete && <StockActions item={item} part="row" onOpenItem={open} onRefused={() => void query.refetch()} />}
            </Box>
          );
        })}
        </Box>
      </Box>
      {result && !query.isError && (count(view) ?? 0) > result.limit && (
        <ListPagination page={result.page} perPage={result.limit} total={count(view) ?? 0} noun="items"
          onPage={next => { if (!stale) update('page', String(next)); }} />
      )}
        </Box>
        </Box>
      } />
      </Box>
      </Box>
      <VariantDetailModalHost stockOnly variantId={variantId} orderId={params.get('orderId') ?? undefined}
        treatmentKey={params.get('treatmentKey') ?? undefined} onClose={() => open('')} />
    </Box>
  );
}
