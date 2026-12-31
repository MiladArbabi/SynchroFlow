// apps/frontend/src/pages/overview/OverviewMapOrders.tsx
import { Box, Typography } from '@mui/material';
import { getBlockerReason, useConstrainedOrders, type ConstrainedOrder } from 'pages/orders/useConstrainedOrders';
import type { PoolOrder } from 'pages/wms/useOrderPool';
import { useRecoverableShortages, type RecoverableShortage } from 'pages/wms/useRecoverableShortages';
import type { CancelledAwaitingPickupOrder } from 'pages/wms/useWmsLiveActivity';

const SHOWN = 5;

/** CV-3: only the affected entries pulse, gently and in the attention colour behind the text, which stays readable. */
const PULSE = {
  position: 'relative', px: 0.75, borderRadius: '4px', '& > *': { position: 'relative' },
  '&::before': { content: '""', position: 'absolute', inset: 0, borderRadius: '4px', bgcolor: 'var(--critical-ink)', opacity: 0.14, animation: 'cancelledPulse 2.4s ease-in-out infinite' },
  '@keyframes cancelledPulse': { '0%, 100%': { opacity: 0.18 }, '50%': { opacity: 0.05 } },
  '@media (prefers-reduced-motion: reduce)': { '&::before': { animation: 'none' } },
} as const;

/** An order goes by its synced Shopify number, else its Shopify id, never by a laSyncro id. */
type ShopifyIdentity = { external_order_id: string | null; external_order_name?: string | null };

function MapListAction({ label, onOpen }: { label: string; onOpen: () => void }) {
  return <Box component="button" type="button" onClick={onOpen} sx={{ display: 'block', mt: 0.5, p: 0, minHeight: 24, border: 0, bgcolor: 'transparent', font: 'inherit', fontSize: 12, fontWeight: 600, color: 'var(--accent-text)', cursor: 'pointer',
    '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' } }}>{label}</Box>;
}

/** The first orders behind a notice on the Overview map. The page it opens owns the full list and the work on it. */
function MapOrderList<T extends ShopifyIdentity>({ label, orders, empty = 'No orders to show here.', detail, more, pulse = false, open = 'Open order flow →', onOpenOrderFlow, also }: {
  label: string; orders: readonly T[]; empty?: string; detail: (order: T) => string; more?: string; pulse?: boolean; open?: string; onOpenOrderFlow: () => void;
  also?: { label: string; onOpen: () => void };
}) {
  const message = orders.length === 0 ? empty : null;
  return (
    <Box component="section" aria-label={label} sx={{ boxSizing: 'border-box', px: 1.5, py: 1, border: '1px solid var(--rule-2)', borderRadius: '10px', bgcolor: 'var(--surface)' }}>
      {message ? <Typography role="status" sx={{ fontSize: 12, color: 'var(--ink-3)' }}>{message}</Typography> : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {orders.slice(0, SHOWN).map((order, i) => (
            <Box component="li" key={order.external_order_id ?? order.external_order_name ?? `unsynced-${i}`} {...(pulse ? { 'data-cancelled-pulse': '' } : {})}
              sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, fontSize: 12, lineHeight: '20px', ...(pulse ? PULSE : {}) }}>
              <Box component="span" sx={{ fontWeight: 600, color: 'var(--ink)' }}>{order.external_order_name || order.external_order_id || 'No Shopify number'}</Box>
              <Box component="span" sx={{ minWidth: 0, color: 'var(--ink-3)', textAlign: 'right' }}>{detail(order)}</Box>
            </Box>
          ))}
        </Box>
      )}
      {more && <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>{more}</Typography>}
      {[{ label: open, onOpen: onOpenOrderFlow }, ...(also ? [also] : [])].map(action => (
        <MapListAction key={action.label} {...action} />
      ))}
    </Box>
  );
}

/** The most the endpoint returns at once. A full answer may leave orders out, so its number is then only a minimum. */
const REQUESTED = 100;

/**
 * MAP-01 B3: the one population behind both the number of blocked orders on the map and the list it opens. Like the list of
 * Order Flow: every order with an active blocker, in a batch or not, except orders that only a returned parcel holds (Returns owns those).
 * The endpoint returns a row per open decision, so an order can come back several times; it counts once, at its first place.
 */
export function useOverviewBlockedOrders(enabled: boolean) {
  // As often as the order pool, whose own blocked_count leaves out batched orders and counts returned parcels.
  const query = useConstrainedOrders({ limit: REQUESTED, enabled, refetchInterval: 30_000 });
  const rows = (enabled ? query.data?.data : undefined) ?? [];
  const seen = new Set<string>();
  const orders = rows.filter(order =>
    !(order.constraint_type === 'operational' && order.block_type === 'returned_undelivered') || (order.other_blocker_types?.length ?? 0) > 0)
    .filter(order => !seen.has(order.order_id) && seen.add(order.order_id));
  // Whether orders may be missing depends on the rows received, not on how many orders they hold.
  const full = rows.length >= REQUESTED;
  const unavailable = full && orders.length === 0;
  return { query, orders, unavailable, notice: unavailable ? 'Blocked orders · Unavailable' : full ? `${orders.length}+ blocked orders` : undefined };
}

const waitsForStock = (order: ConstrainedOrder) => order.constraint_type === 'inventory' || (order.other_blocker_types?.includes('inventory') ?? false);

const itemName = ({ product_title, variant_title, sku }: RecoverableShortage) =>
  [product_title, variant_title !== 'Default Title' && variant_title !== product_title && variant_title].filter(Boolean).join(', ') || sku || 'Item';

/**
 * P5-B S4: units in Problem Center that match what blocked orders miss. One figure per item, never repeated on an order,
 * because orders short the same item share it. It informs; Problem Center decides what happens to the units.
 */
function OverviewRecoverableStock({ onOpenProblemCenter }: { onOpenProblemCenter: () => void }) {
  const { data, failed } = useRecoverableShortages(true);
  const items = data?.items ?? [];
  const unknown = items.length === 0 && (failed || data?.complete === false);
  if (items.length === 0 && !unknown) return null;
  return (
    <Box component="section" aria-label="Units in Problem Center" sx={{ boxSizing: 'border-box', px: 1.5, py: 1, border: '1px solid var(--rule-2)', borderRadius: '10px', bgcolor: 'var(--surface)' }}>
      {unknown ? <Typography role="status" sx={{ fontSize: 12, color: 'var(--ink-3)' }}>Units in Problem Center: {failed ? 'Unavailable' : 'Not all cases checked'}</Typography> : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 0.5 }}>
          {items.slice(0, SHOWN).map(item => (
            <Box component="li" key={item.variant_id} sx={{ fontSize: 12, lineHeight: '18px', color: 'var(--ink-3)', overflowWrap: 'anywhere' }}>
              <Box component="span" sx={{ display: 'block', fontWeight: 600, color: 'var(--ink)' }}>{itemName(item)}</Box>
              <Box component="span" sx={{ display: 'block' }}>
                {item.short === null ? 'Shortage: not counted' : `Short ${item.short}`}{item.blocked_orders > 1 && `, shared by ${item.blocked_orders} blocked orders`}
              </Box>
              <Box component="span" sx={{ display: 'block', color: 'var(--ink-2)' }}>
                {data?.complete === false && 'At least '}{item.recoverable_units} {item.recoverable_units === 1 ? 'unit' : 'units'} in Problem Center, not yet available
              </Box>
            </Box>
          ))}
        </Box>
      )}
      {items.length > SHOWN && <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>{items.length - SHOWN} more {items.length - SHOWN === 1 ? 'item' : 'items'}</Typography>}
      {failed && items.length > 0 && <Typography sx={{ fontSize: 12, color: 'var(--ink-3)' }}>Last loaded. The latest figures couldn’t be read.</Typography>}
      {data && <MapListAction label="Open Problem Center →" onOpen={onOpenProblemCenter} />}
    </Box>
  );
}

export function OverviewBlockedOrders({ orders, onOpenOrderFlow, onOpenProblemCenter }: { orders: readonly ConstrainedOrder[]; onOpenOrderFlow: () => void; onOpenProblemCenter: () => void }) {
  return (
    <Box sx={{ display: 'grid', gap: 1 }}>
      <MapOrderList label="Blocked orders" orders={orders} empty="Blocked orders · Unavailable" detail={getBlockerReason} onOpenOrderFlow={onOpenOrderFlow} />
      {orders.some(waitsForStock) && <OverviewRecoverableStock onOpenProblemCenter={onOpenProblemCenter} />}
    </Box>
  );
}

/** Orders that can be released now, from the order pool the page has already loaded. */
export function OverviewReadyOrders({ orders, onOpenOrderFlow }: { orders: readonly PoolOrder[]; onOpenOrderFlow: () => void }) {
  return <MapOrderList label="Order Pool" orders={orders} detail={order => `${order.unit_count} ${order.unit_count === 1 ? 'unit' : 'units'}`} onOpenOrderFlow={onOpenOrderFlow} />;
}

/** CV-2: recorded membership only. Without parcel records it is the order in its batch, and no parcel is made up. */
const grouping = ({ pick_batch_id, parcels }: CancelledAwaitingPickupOrder) => [
  pick_batch_id && `Batch ${pick_batch_id.slice(0, 8).toUpperCase()}`,
  parcels.length > 0 && `${parcels.length === 1 ? 'Parcel' : 'Parcels'} ${parcels.map(parcel => parcel.sequence).join(', ')}`,
].filter(Boolean).join(' · ') || 'Order';

/**
 * Cancelled orders of which something packed still waits for the carrier (CV-1). It informs; Outbound owns what happens next.
 * Outbound lists whole orders and partly departed ones under different filters, so each kind that is here gets its own way in.
 */
export function OverviewCancelledPickups({ total, partlyDeparted, orders, onOpenOutbound }: { total: number; partlyDeparted: number; orders: readonly CancelledAwaitingPickupOrder[]; onOpenOutbound: (state: 'ready_to_dispatch' | 'partially_dispatched') => void }) {
  const hidden = total - Math.min(orders.length, SHOWN);
  const mixed = partlyDeparted > 0 && partlyDeparted < total;
  return <MapOrderList label="Cancelled orders awaiting pickup" orders={orders} detail={grouping} pulse more={hidden > 0 ? `${hidden} more in Outbound` : undefined} open={mixed ? 'Awaiting handover →' : 'Open outbound →'}
    onOpenOrderFlow={() => onOpenOutbound(partlyDeparted > 0 && !mixed ? 'partially_dispatched' : 'ready_to_dispatch')}
    also={mixed ? { label: 'Partially dispatched →', onOpen: () => onOpenOutbound('partially_dispatched') } : undefined} />;
}
