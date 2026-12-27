// apps/frontend/src/pages/overview/OverviewMapOrders.tsx
import { Box, Typography } from '@mui/material';
import { getBlockerReason, useConstrainedOrders, type ConstrainedOrder } from 'pages/orders/useConstrainedOrders';
import type { PoolOrder } from 'pages/wms/useOrderPool';

const SHOWN = 5;

/** An order goes by its synced Shopify number, else its Shopify id, never by a laSyncro id. */
type ShopifyIdentity = { external_order_id: string | null; external_order_name?: string | null };

/** The first orders behind a notice on the Overview map. Order Flow owns the full list and the work on it. */
function MapOrderList<T extends ShopifyIdentity>({ label, orders, empty = 'No orders to show here.', detail, onOpenOrderFlow }: {
  label: string; orders: readonly T[]; empty?: string; detail: (order: T) => string; onOpenOrderFlow: () => void;
}) {
  const message = orders.length === 0 ? empty : null;
  return (
    <Box component="section" aria-label={label} sx={{ boxSizing: 'border-box', px: 1.5, py: 1, border: '1px solid var(--rule-2)', borderRadius: '10px', bgcolor: 'var(--surface)' }}>
      {message ? <Typography role="status" sx={{ fontSize: 12, color: 'var(--ink-3)' }}>{message}</Typography> : (
        <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
          {orders.slice(0, SHOWN).map((order, i) => (
            <Box component="li" key={order.external_order_id ?? order.external_order_name ?? `unsynced-${i}`} sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, fontSize: 12, lineHeight: '20px' }}>
              <Box component="span" sx={{ fontWeight: 600, color: 'var(--ink)' }}>{order.external_order_name || order.external_order_id || 'No Shopify number'}</Box>
              <Box component="span" sx={{ minWidth: 0, color: 'var(--ink-3)', textAlign: 'right' }}>{detail(order)}</Box>
            </Box>
          ))}
        </Box>
      )}
      <Box component="button" type="button" onClick={onOpenOrderFlow} sx={{ mt: 0.5, p: 0, minHeight: 24, border: 0, bgcolor: 'transparent', font: 'inherit', fontSize: 12, fontWeight: 600, color: 'var(--accent-text)', cursor: 'pointer',
        '&:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '2px' } }}>Open order flow →</Box>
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
  return { query, orders, unavailable, notice: unavailable ? 'Blocked orders: total unavailable' : full ? `${orders.length}+ blocked orders` : undefined };
}

export function OverviewBlockedOrders({ orders, onOpenOrderFlow }: { orders: readonly ConstrainedOrder[]; onOpenOrderFlow: () => void }) {
  return <MapOrderList label="Blocked orders" orders={orders} empty="The number of blocked orders isn’t available." detail={getBlockerReason} onOpenOrderFlow={onOpenOrderFlow} />;
}

/** Orders that can be released now, from the order pool the page has already loaded. */
export function OverviewReadyOrders({ orders, onOpenOrderFlow }: { orders: readonly PoolOrder[]; onOpenOrderFlow: () => void }) {
  return <MapOrderList label="Order Pool" orders={orders} detail={order => `${order.unit_count} ${order.unit_count === 1 ? 'unit' : 'units'}`} onOpenOrderFlow={onOpenOrderFlow} />;
}
