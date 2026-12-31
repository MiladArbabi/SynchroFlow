// INV-04B: who to buy an item from. Moved here from the Sourcing screen; the
// ranking, the quantities and the plan checks stay on the server.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link as RouterLink, useNavigate } from 'react-router-dom';
import { Box, Button, CircularProgress, FormControlLabel, Link, Radio, RadioGroup, TextField, Typography } from '@mui/material';
import { isAxiosError } from 'axios';
import { axiosInstance } from 'api/axiosConfig';
import { AssignSupplierDialog, type SourcingRecommendation, type Supplier } from '@lasyncro/suppliers-portal';
import { mainSx, orderAddress, secondSx, stockItemName, touchSx } from '../orders/StockShortage';
import type { ItemStock } from './useItemStock';

const quiet = { fontSize: 12, color: 'var(--ink-3)' } as const;
const percent = (value: string | null) => value === null ? null : `on time ${Math.round(Number(value))}%`;

type Recommendations = { recommendations: SourcingRecommendation[]; originating_order_id?: string | null };

/** The quantity the main button would buy, or null when nothing says how many. */
export function purchaseStep({ nextStep }: Pick<ItemStock, 'nextStep'>): { quantity: number | null } | null {
  if (nextStep.main?.type === 'order') return { quantity: nextStep.main.quantity };
  return nextStep.order ? { quantity: nextStep.order.quantity } : null;
}

export function ItemSuppliersSection({ item, step, orderId, treatmentKey, onClose }: {
  item: ItemStock;
  step: { quantity: number | null };
  /** The order the merchant came from. The server checks that it waits for this item. */
  orderId?: string;
  /** What that order showed. Kept with the plan for later comparison, never decided on. */
  treatmentKey?: string;
  onClose: () => void;
}) {
  const { variantId, supply, forecast } = item;
  const navigate = useNavigate();
  const client = useQueryClient();
  const [chosen, setChosen] = useState<number | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);

  const query = useQuery<Recommendations>({
    queryKey: ['products', 'item-suppliers', variantId, orderId ?? null],
    staleTime: 0,
    retry: false,
    queryFn: async () => {
      const { data } = await axiosInstance.get(`/api/v1/suppliers/sourcing-recommendations/${encodeURIComponent(variantId)}`,
        orderId ? { params: { orderId } } : undefined);
      if (!Array.isArray(data?.recommendations)) throw new Error('Incomplete supplier response');
      return data;
    },
  });
  const suppliers = useQuery<Supplier[]>({
    queryKey: ['suppliers-portal', 'suppliers', 'list'],
    enabled: assigning,
    queryFn: async () => (await axiosInstance.get('/api/v1/suppliers')).data.suppliers ?? [],
  });

  const ranked = query.data?.recommendations ?? [];
  const supplier = ranked.find((s) => s.id === chosen) ?? ranked[0] ?? null;
  const text = typed ?? (step.quantity ? String(step.quantity) : '');
  const quantity = /^[1-9]\d{0,8}$/.test(text.trim()) ? Number(text) : null;
  const suggested = step.quantity ?? forecast?.suggested;
  const reason = supply.uncounted ? null : supply.short > 0 ? `${step.quantity ?? supply.short} for waiting orders`
    : forecast && suggested ? `${suggested} suggested${forecast.coverageDays ? ` for about ${forecast.coverageDays} days` : ''}` : null;

  const refresh = () => Promise.all([
    client.invalidateQueries({ queryKey: ['products'] }),
    client.invalidateQueries({ queryKey: ['suppliers-portal'] }),
    client.invalidateQueries({ queryKey: ['order-detail'] }),
  ]);
  const addToPlan = async () => {
    if (!supplier || !quantity || saving) return;
    setSaving(true);
    setError(null);
    const origin = query.data?.originating_order_id ?? null;
    try {
      await axiosInstance.post('/api/v1/suppliers/reorder-requests', {
        lasyncro_variant_id: variantId, supplier_id: supplier.id, qty_requested: quantity, source: orderId ? 'alert' : 'manual',
        ...(origin ? { originating_order_id: origin, ...(treatmentKey ? { shown_treatment_key: treatmentKey } : {}) } : {}),
      });
      // The panel then says what is planned, and offers to open it.
      await refresh();
    } catch (cause) {
      setError((isAxiosError<{ error?: string }>(cause) && cause.response?.data?.error) || 'Could not add to the plan. Try again.');
    } finally {
      setSaving(false);
    }
  };

  /** Units still missing for this supplier's minimum, with what is planned there already. */
  const toMinimum = (s: SourcingRecommendation) => s.moq === null ? 0 : Math.max(0, s.moq - s.pooled_qty - (quantity ?? 0));
  const detail = (s: SourcingRecommendation) => [
    s.is_preferred && (s.preference_priority === 2 ? 'Backup' : 'Preferred'), percent(s.on_time_rate),
    s.fill_rate !== null && `delivers ${Math.round(Number(s.fill_rate))}% of ordered units`,
    s.lead_time_days !== null && `${s.lead_time_days} ${s.lead_time_days === 1 ? 'day' : 'days'}`,
  ].filter(Boolean).join(' · ');

  return (
    <Box role="region" aria-label="Suppliers" sx={{ p: 1.75, mb: 1.5, border: '0.5px solid var(--rule)', borderRadius: '8px', minWidth: 0, overflowWrap: 'anywhere' }}>
      <Typography sx={{ fontSize: 13, fontWeight: 500, mb: 0.75 }}>Suppliers</Typography>
      {query.isLoading && <Box role="status" aria-label="Loading suppliers"><CircularProgress size={18} /></Box>}
      {query.isError && !query.isFetching && (
        <Box role="alert" sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', fontSize: 13 }}>
          Suppliers could not be loaded. You can still order.
          <Button size="small" onClick={() => void query.refetch()} sx={{ ...touchSx, textTransform: 'none' }}>Try again</Button>
        </Box>
      )}
      {query.data && ranked.length === 0 && <Typography sx={{ fontSize: 13 }}>No supplier yet</Typography>}
      {supplier && (
        <RadioGroup aria-label="Supplier" value={supplier.id} onChange={(event) => setChosen(Number(event.target.value))}>
          {ranked.map((s) => (
            <FormControlLabel key={s.id} value={s.id} control={<Radio size="small" />} sx={{ alignItems: 'flex-start', mr: 0, mb: 0.5, minHeight: 44 }}
              label={<Box sx={{ pt: 0.75 }}>
                <Typography component="span" sx={{ fontSize: 13.5, fontWeight: 500 }}>{s.name}</Typography>
                {detail(s) && <Typography sx={quiet}>{detail(s)}</Typography>}
                {toMinimum(s) > 0 && <Typography sx={quiet}>{toMinimum(s)} more to reach their minimum of {s.moq}</Typography>}
              </Box>} />
          ))}
        </RadioGroup>
      )}
      {supplier && supplier.lead_time_days === null && (
        <Link component={RouterLink} to={`/suppliers-portal/suppliers?supplier=${supplier.id}`} onClick={onClose}
          sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, fontSize: 13 }}>
          Set a delivery time for {supplier.name} to get a suggestion
        </Link>
      )}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', mt: 1 }}>
        <TextField size="small" label="Quantity" value={text} onChange={(event) => setTyped(event.target.value)}
          error={text !== '' && quantity === null} inputProps={{ inputMode: 'numeric', 'aria-label': 'Quantity' }}
          sx={{ width: 110, '& input': { minHeight: 44, boxSizing: 'border-box' } }} />
        {reason && <Typography sx={quiet}>{reason}</Typography>}
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', mt: 1, '& .MuiButton-root': { minHeight: 44, flex: { xs: '1 1 100%', sm: '0 0 auto' } } }}>
        <Button variant={item.nextStep.main?.type === 'order' ? 'contained' : 'outlined'} disabled={text !== '' && quantity === null}
          sx={item.nextStep.main?.type === 'order' ? mainSx : secondSx}
          onClick={() => { onClose(); navigate(orderAddress(item, quantity, supplier?.id)); }}>
          {quantity ? `Order ${quantity}` : 'Order'}
        </Button>
        {supplier && <Button variant="outlined" disabled={!quantity || saving} sx={secondSx} onClick={() => void addToPlan()}>
          {saving ? 'Adding…' : 'Add to plan'}
        </Button>}
        <Button sx={{ ...secondSx, ml: { sm: 'auto' } }} onClick={() => setAssigning(true)}>Assign supplier</Button>
      </Box>
      {error && <Typography role="alert" sx={{ fontSize: 12.5, mt: 1, color: 'var(--critical-text)' }}>{error}</Typography>}
      <AssignSupplierDialog open={assigning} suppliers={suppliers.data ?? []} onClose={() => setAssigning(false)}
        target={{ lasyncro_variant_id: variantId, title: stockItemName(item), sku: item.identity.sku, product_id: null, product_type: null }}
        onSubmit={async (input) => {
          await axiosInstance.post('/api/v1/suppliers/preferences', input);
          await refresh();
        }} />
    </Box>
  );
}
