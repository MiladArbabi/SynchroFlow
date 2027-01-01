// INV-01: stock figures and the next step for an item that is short.
// The server decides the figures and the step (stockSupply.service.ts); this
// file only words them and opens the right screen.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Alert, Autocomplete, Box, Button, TextField, Typography } from '@mui/material';
import type { InventoryAssistItem, StockMainStep } from './useOrderDetail';
import { countRefusal, type CountRefusal } from './countRefusalCopy';
import { needsDeliveryCheck, onTheWayLine } from './stockDeliveryCopy';
import { PulseActionRow, type PulseState } from '@lasyncro/shared/ui';
import { createRecountTask, type CreateRecountTaskInput } from '../wms/recountSetupApi';

export type StockItem = InventoryAssistItem & Required<Pick<InventoryAssistItem, 'supply' | 'nextStep'>>;
/** What the figures and actions need; the order and the item panel both have it. */
export type StockFacts = Pick<StockItem, 'variantId' | 'identity' | 'supply' | 'nextStep' | 'stockRecord'> & {
  /** INV-04B: only with demand.forecasting. A value the forecast does not know is null. */
  forecast?: {
    urgency: string; daysLeft: number | null; soldPerDay: number | null; confidence: string;
    leadTimeDays: number | null; suggested: number | null; coverageDays: number | null;
  };
  /** INV-04B: only with purchasing.sourcing. */
  hasSupplier?: boolean;
};

/** The purchase order form with this item filled in. No quantity: the form asks for it. */
export const orderAddress = (item: StockFacts, quantity: number | null, supplierId?: number) => `/suppliers-portal?${new URLSearchParams({
  action: 'create-po', variantId: item.variantId, description: stockItemName(item), ...(item.identity.sku ? { sku: item.identity.sku } : {}),
  ...(quantity ? { qty: String(quantity) } : {}), ...(supplierId ? { supplierId: String(supplierId) } : {}),
})}`;

/** Older responses carry no stock figures. */
export function hasStockFigures(item: InventoryAssistItem | undefined): item is StockItem {
  return Boolean(item?.supply && item.nextStep);
}

export function stockItemName(item: Pick<InventoryAssistItem, 'identity'>): string {
  const { productTitle, variantTitle, sku } = item.identity;
  const variant = variantTitle && variantTitle !== 'Default Title' && variantTitle !== productTitle ? variantTitle : null;
  return [productTitle, variant].filter(Boolean).join(', ') || sku || 'Item';
}

/** Everything about getting stock that is not one of the main figures. */
export function stockLines({ supply, nextStep }: StockFacts): string[] {
  const bin = supply.problemBin;
  return [
    supply.arrived > 0 && `${supply.arrived} arrived, not received yet`,
    onTheWayLine(supply.deliveries),
    supply.toPutAway > 0 && `${supply.toPutAway} to put away`,
    bin && bin.quantity > 0 && `${bin.quantity} in Problem Bin, may be usable`,
    bin && bin.quantity === 0 && bin.unverified && 'Problem Bin may hold some of this item',
    Boolean(supply.draft) && `${supply.draft} in draft, not ordered yet`,
    Boolean(supply.planned) && `${supply.planned} planned, not ordered yet`,
    nextStep.waiting === 'older_orders_first' && 'Older orders come first',
    nextStep.waiting === 'waiting_for_stock' && 'Waiting for stock',
    nextStep.waiting === 'stock_covers_orders' && 'Stock available',
    nextStep.waiting === 'ready_to_release' && 'Ready to release',
  ].filter((line): line is string => typeof line === 'string');
}

/** An item the opening count has not reached is unknown, never 0. */
export const NOT_COUNTED = 'Not counted yet';

export const belowZeroLines = ({ supply }: StockFacts): string[] =>
  supply.belowZero.map((b) => `Below zero: ${b.quantity} in ${b.locationCode}`);

export function StockFigures({ item, onOpenItem, focusName = false }: {
  item: StockItem;
  /** INV-02: opens the item panel from this order. */
  onOpenItem?: (variantId: string) => void;
  /** Back from the item panel: continue where the merchant left. */
  focusName?: boolean;
}) {
  const { supply, variantId, identity } = item;
  const lines = [...stockLines(item), ...belowZeroLines(item)];
  const nameRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (focusName) nameRef.current?.focus(); }, [focusName]);

  return (
    <Box data-testid={`inv-assist-item-${variantId}`} sx={{ px: 1.25, py: 0.75, borderRadius: '8px', bgcolor: 'var(--bg-2)' }}>
      <Typography sx={{ fontSize: 12, fontWeight: 500, color: 'var(--ink-2)', overflowWrap: 'anywhere' }}>
        {onOpenItem ? (
          <Box component="button" type="button" ref={nameRef} onClick={() => onOpenItem(variantId)}
            sx={{ p: 0, border: 0, bgcolor: 'transparent', font: 'inherit', color: 'var(--accent-text)', cursor: 'pointer', textAlign: 'left',
              '@media (pointer: coarse)': { minHeight: 44 } }}>
            {stockItemName(item)}
          </Box>
        ) : stockItemName(item)}{identity.sku ? ` · ${identity.sku}` : ''}
      </Typography>
      <Typography sx={{ fontSize: 11.5, color: 'var(--ink-2)' }}>
        This order needs <span data-testid={`inv-assist-need-${variantId}`}>{item.blockerEvidence.orderRemainingQty}</span>
        {' · '}Available <span data-testid={`inv-assist-available-${variantId}`}>{supply.uncounted ? NOT_COUNTED : supply.available}</span>
        {' · '}Needed by all waiting orders {supply.needed}
        {!supply.uncounted && <>{' · '}Short <span data-testid={`inv-assist-short-${variantId}`}>{supply.short}</span></>}
      </Typography>
      {lines.map((line) => (
        <Typography key={line} sx={{ fontSize: 11.5, color: 'var(--ink-3)' }}>{line}</Typography>
      ))}
    </Box>
  );
}

/** Fingers need 44px; a mouse keeps the compact size. */
export const touchSx = { '@media (pointer: coarse)': { minHeight: 44, minWidth: 44 } } as const;
export const mainSx = {
  ...touchSx,
  bgcolor: 'var(--accent)', color: 'var(--accent-ink)', borderRadius: '6px', fontWeight: 600, textTransform: 'none',
  '&:hover': { bgcolor: 'var(--accent)', opacity: 0.88 },
} as const;
export const secondSx = { ...touchSx, color: 'var(--ink-2)', borderColor: 'var(--rule)', borderRadius: '6px', textTransform: 'none' } as const;

export function StockActions({ item, onClose, onOpenItem, countBins, onRefused, part = 'all', hideOrder = false }: {
  item: StockFacts;
  onClose?: () => void;
  onOpenItem?: (variantId: string) => void;
  /** Bins to choose from when the item has no recorded stock. */
  countBins?: string[];
  /** A count was refused: the figures on screen may be old. */
  onRefused?: () => void;
  /** The panel shows getting stock and the stock record apart. */
  part?: 'all' | 'supply' | 'record' | 'row';
  /** INV-04B: the Suppliers part of the panel has the order button. */
  hideOrder?: boolean;
}) {
  const navigate = useNavigate();
  const { supply, nextStep, stockRecord, variantId } = item;
  const [counting, setCounting] = useState(false);
  const [refusal, setRefusal] = useState<CountRefusal | null>(null);
  const [choosingBin, setChoosingBin] = useState(false);
  const [bin, setBin] = useState<string | null>(null);
  const countingRef = useRef(false);

  const go = (to: string) => { onClose?.(); navigate(to); };
  const openOrder = (quantity: number | null) => go(orderAddress(item, quantity));
  const startCount = async (input: CreateRecountTaskInput) => {
    if (countingRef.current) return;
    countingRef.current = true;
    setCounting(true);
    setRefusal(null);
    try {
      const taskId = await createRecountTask(input);
      go(taskId ? `/warehouse/operations?countTaskId=${encodeURIComponent(taskId)}` : '/warehouse/operations');
    } catch (error) {
      setRefusal(countRefusal(error, Boolean(supply.problemBin)));
      onRefused?.();
    } finally {
      countingRef.current = false;
      setCounting(false);
    }
  };

  const present = (step: StockMainStep): { label: string; run: () => void } | null => {
    switch (step.type) {
      case 'order': return { label: step.quantity ? `Order ${step.quantity}` : 'Order', run: () => openOrder(step.quantity) };
      case 'receive': return { label: 'Receive', run: () => go(step.poId
        ? `/suppliers-portal?action=receive&poId=${encodeURIComponent(step.poId)}` : '/warehouse/operations') };
      case 'check_problem_bin': return { label: 'Check Problem Bin', run: () => go(step.taskId
        ? `/warehouse/problem-center?taskId=${encodeURIComponent(step.taskId)}` : '/warehouse/problem-center') };
      case 'on_the_way': {
        const delivery = supply.deliveries.find((d) => d.poId === step.poId);
        return step.poId && needsDeliveryCheck(delivery)
          ? { label: 'Open PO', run: () => go(`/suppliers-portal?po=${encodeURIComponent(step.poId!)}`) } : null;
      }
      case 'open_draft': return { label: 'Open draft', run: () => go(step.poId
        ? `/suppliers-portal?po=${encodeURIComponent(step.poId)}` : '/suppliers-portal') };
      case 'open_plan': return { label: 'Open plan', run: () => go(`/suppliers-portal?plan=${encodeURIComponent(variantId)}`) };
      case 'open_count': return { label: 'Open count', run: () => go(`/warehouse/operations?countTaskId=${encodeURIComponent(step.countTaskId)}`) };
      case 'review_count': return { label: 'Review count', run: () => go(`/warehouse/operations?reviewCountId=${encodeURIComponent(step.countTaskId)}`) };
      case 'count': return { label: counting ? 'Starting count…' : 'Count', run: () => void startCount({ scope: 'variant_set', variant_ids: [variantId] }) };
      case 'opening_count': return { label: 'Count', run: () => go('/warehouse/operations') };
      case 'count_in_bin':
        if (countBins) return { label: 'Count bin', run: () => setChoosingBin(true) };
        return onOpenItem ? { label: 'Count bin', run: () => onOpenItem(variantId) } : null;
    }
  };

  const main = part !== 'record' && nextStep.main && !(hideOrder && nextStep.main.type === 'order') ? present(nextStep.main) : null;
  const recordIsMain = nextStep.main !== null && nextStep.main.type === stockRecord?.type;
  const record = part !== 'supply' && stockRecord && !recordIsMain && (part !== 'row' || !nextStep.main)
    ? present(stockRecord) : null;
  const order = part !== 'record' && part !== 'row' && !hideOrder ? nextStep.order : null;
  if (!main && !record && !order) return null;

  // UX-COMPLIANCE-01: an action inside a table row is the shared action row. Its
  // icon says only what the server said: short or running out, or a count warning.
  const row = part === 'row' ? main ?? record : null;
  const state: PulseState = counting ? 'loading'
    : (!supply.uncounted && supply.short > 0) || item.forecast?.urgency === 'critical' ? 'critical'
    : item.forecast?.urgency === 'soon' || (!main && stockRecord?.warning) ? 'attention' : 'action';

  return (
    <Box role="group" aria-label={stockItemName(item)} sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
      {part === 'all' && <Typography sx={{ fontSize: 11.5, fontWeight: 500, color: 'var(--ink-2)' }}>{stockItemName(item)}</Typography>}
      {row && <Box sx={{ flex: 1, minWidth: 0, maxWidth: 240, '& > [data-pulse-state]': { mt: 0 }, '& > button': { '@media (pointer: coarse)': { minHeight: 44 } } }}>
        <PulseActionRow state={state} label={row.label} onClick={row.run} />
      </Box>}
      {part !== 'row' && main && <Button variant="contained" disabled={counting} onClick={main.run} sx={mainSx}>{main.label}</Button>}
      {order && <Button variant="outlined" onClick={() => openOrder(order.quantity)} sx={secondSx}>{order.quantity ? `Order ${order.quantity}` : 'Order'}</Button>}
      {part !== 'row' && record && !choosingBin && <Button variant={stockRecord?.warning ? 'outlined' : 'text'} color={stockRecord?.warning ? 'warning' : 'inherit'}
        disabled={counting} onClick={record.run} sx={{ ...touchSx, textTransform: 'none' }}>{record.label}</Button>}
      {part !== 'row' && main && Boolean(nextStep.stillShort) && nextStep.main?.type !== 'order' && (
        <Typography sx={{ fontSize: 11.5, color: 'var(--ink-3)' }}>Still short {nextStep.stillShort}</Typography>
      )}
      {record && choosingBin && countBins && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap', width: '100%', pt: 1 }}>
          <Autocomplete size="small" options={countBins} value={bin} openOnFocus disabled={counting} sx={{
            width: 240, maxWidth: '100%',
            '@media (pointer: coarse)': {
              '& .MuiInputBase-root': { minHeight: 44, pr: '92px !important' },
              '& .MuiAutocomplete-popupIndicator, & .MuiAutocomplete-clearIndicator': { width: 44, height: 44 },
              '& .MuiAutocomplete-endAdornment': { top: '50%', transform: 'translateY(-50%)' },
            },
          }}
            onChange={(_event, value) => { setBin(value); setRefusal(null); }} noOptionsText="No bin found"
            renderInput={(params) => <TextField {...params} autoFocus label="Where did you find it?" />} />
          <Button variant="outlined" disabled={!bin || counting} sx={secondSx}
            onClick={() => bin && void startCount({ scope: 'location', location_code: bin, discovered_variant_ids: [variantId] })}>
            {counting ? 'Starting count…' : 'Start bin count'}
          </Button>
          <Button disabled={counting} sx={{ ...touchSx, textTransform: 'none', color: 'var(--ink-3)' }}
            onClick={() => { setChoosingBin(false); setBin(null); setRefusal(null); }}>Cancel</Button>
          <Typography sx={{ fontSize: 11.5, color: 'var(--ink-3)', width: '100%' }}>
            This counts every item in {bin ?? 'the bin'}, not only this one. Stock changes only after the count is approved.
          </Typography>
        </Box>
      )}
      {refusal && (
        <Alert severity="error" sx={{ py: 0 }} action={refusal.link && (
          <Button size="small" color="inherit" sx={{ ...touchSx, textTransform: 'none' }} onClick={() => go(refusal.link!.to)}>{refusal.link.label}</Button>
        )}>{refusal.message}</Alert>
      )}
    </Box>
  );
}
