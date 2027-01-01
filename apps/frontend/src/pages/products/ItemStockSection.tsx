// INV-02: the stock part of the item panel. Figures, wording and actions are
// the ones the order uses (StockShortage); this file only lays them out.
import { Box, Button, CircularProgress, Typography } from '@mui/material';
import { NOT_COUNTED, StockActions, belowZeroLines, stockLines, touchSx, type StockFacts } from '../orders/StockShortage';
import type { useItemStock } from './useItemStock';
import { ItemSuppliersSection, purchaseStep } from './ItemSuppliersSection';

const card = { p: 1.75, mb: 1.5, border: '0.5px solid var(--rule)', borderRadius: '8px', minWidth: 0 } as const;
const heading = { fontSize: 13, fontWeight: 500, mb: 0.75 } as const;
const quiet = { fontSize: 12, color: 'var(--ink-3)' } as const;

function Figure({ label, value }: { label: string; value: number | string }) {
  return (
    <Box>
      <Typography component="dt" sx={quiet}>{label}</Typography>
      <Typography component="dd" sx={{ m: 0, fontSize: 18, fontWeight: 500 }}>{value}</Typography>
    </Box>
  );
}

const CONFIDENCE: Record<string, string> = { high: 'high confidence', medium: 'medium confidence', low: 'low confidence' };

/** INV-04B: what the forecast says, only the parts it knows. */
function forecastLines({ forecast, supply, nextStep }: StockFacts): string[] {
  if (!forecast) return [];
  if (forecast.urgency === 'no_velocity') return ['No recent sales'];
  const { daysLeft, soldPerDay, confidence, leadTimeDays, coverageDays } = forecast;
  // To reorder now: say what the button buys, which also counts what was bought already.
  const reorder = supply.short === 0 && (forecast.urgency === 'critical' || forecast.urgency === 'warning');
  const suggested = reorder ? purchaseStep({ nextStep })?.quantity : forecast.suggested;
  return [
    [daysLeft !== null && daysLeftText(daysLeft),
      soldPerDay !== null && `sells ${Math.round(soldPerDay * 10) / 10 || 'less than 0.1'} a day${CONFIDENCE[confidence] ? ` (${CONFIDENCE[confidence]})` : ''}`],
    [Boolean(suggested) && `${suggested} suggested${coverageDays ? ` for about ${coverageDays} days` : ''}`,
      leadTimeDays !== null && `delivery takes ${leadTimeDays} ${leadTimeDays === 1 ? 'day' : 'days'}`],
  ].map((parts) => parts.filter(Boolean).join(' · ')).filter(Boolean);
}
export const daysLeftText = (days: number) => `About ${days} ${days === 1 ? 'day' : 'days'} left`;

export function ItemStockSection({ query, onClose, orderId, treatmentKey }: {
  query: ReturnType<typeof useItemStock>;
  onClose: () => void;
  orderId?: string;
  treatmentKey?: string;
}) {
  const item = query.data;
  if (!item) {
    return (
      <Box role="region" aria-label="Stock" sx={card}>
        <Typography sx={heading}>Stock</Typography>
        {query.isError && !query.isFetching ? (
          <Box role="alert" sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
            <Typography sx={{ fontSize: 13 }}>Stock could not be loaded.</Typography>
            <Button size="small" onClick={() => void query.refetch()} sx={{ ...touchSx, textTransform: 'none' }}>Try again</Button>
          </Box>
        ) : <Box role="status" aria-label="Loading stock"><CircularProgress size={18} /></Box>}
      </Box>
    );
  }
  const { supply, stockRecord, waitingOrders } = item;
  const shown = waitingOrders.slice(0, 2);
  const more = waitingOrders.length - shown.length;
  const belowZero = belowZeroLines(item);
  const purchase = item.canChooseSupplier ? purchaseStep(item) : null;
  return (<>
    <Box role="region" aria-label="Stock" sx={card}>
      <Typography sx={heading}>
        {supply.short > 0 && !supply.uncounted ? `${supply.available > 0 ? 'Not enough stock' : 'Out of stock'}: ${supply.short} short` : 'Stock'}
      </Typography>
      {query.isRefetchError && (
        <Typography role="alert" sx={{ fontSize: 12, mb: 0.75 }}>Stock could not be updated. These figures may be old.</Typography>
      )}
      <Box component="dl" sx={{ display: 'flex', gap: 3, flexWrap: 'wrap', m: 0, mb: 0.75 }}>
        <Figure label="Available" value={supply.uncounted ? NOT_COUNTED : supply.available} />
        <Figure label="Needed" value={supply.needed} />
        <Figure label="Arrived" value={supply.arrived} />
        <Figure label="On the way" value={supply.onTheWay} />
      </Box>
      {stockLines(item).map((line) => <Typography key={line} sx={quiet}>{line}</Typography>)}
      {shown.length > 0 && (
        <Typography sx={{ ...quiet, overflowWrap: 'anywhere' }}>
          Waiting orders: {shown.map((o) => `${o.reference} needs ${o.needed}`).join(', ')}{more > 0 ? `, +${more}` : ''}
        </Typography>
      )}
      {forecastLines(item).map((line) => <Typography key={line} sx={quiet}>{line}</Typography>)}
      <Box sx={{ mt: 1 }}><StockActions item={item} part="supply" hideOrder={purchase !== null} onClose={onClose} /></Box>
      {(stockRecord || belowZero.length > 0) && (
        <Box role="group" aria-label="Stock record" sx={{ mt: 1.25, pt: 1.25, borderTop: '0.5px solid var(--rule)' }}>
          <Typography sx={heading}>Stock record</Typography>
          {belowZero.map((line) => <Typography key={line} sx={quiet}>{line}</Typography>)}
          {stockRecord?.type === 'opening_count' && <Typography sx={quiet}>The opening count has not reached this item yet.</Typography>}
          {stockRecord?.type === 'count_in_bin' && <Typography sx={quiet}>No stock is recorded for this item. If you found some, count the bin it is in.</Typography>}
          <StockActions item={item} part="record" countBins={item.countBins} onClose={onClose} onRefused={() => void query.refetch()} />
        </Box>
      )}
    </Box>
    {purchase && <ItemSuppliersSection item={item} step={purchase} orderId={orderId} treatmentKey={treatmentKey} onClose={onClose} />}
  </>);
}
