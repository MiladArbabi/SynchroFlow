// INV-02: opens the item panel from an open order. The order window steps aside
// while the item is shown (never two windows) and Back returns to it.
import { useCallback, useEffect, useState } from 'react';
import { VariantDetailModalHost } from '../ft2-pages/VariantDetailModalHost';

type Opened = { orderId: string; variantId: string; treatmentKey?: string };

export function useOrderItemPanel(orderId: string | null, orderTitle: string, closeOrder: () => void) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [returned, setReturned] = useState<Opened | null>(null);
  useEffect(() => {
    if (orderId === null) { setOpened(null); setReturned(null); }
  }, [orderId]);
  const openItem = useCallback((variantId: string, treatmentKey?: string) => {
    if (!orderId) return;
    setReturned(null);
    setOpened({ orderId, variantId, treatmentKey });
  }, [orderId]);
  const item = opened?.orderId === orderId ? opened : null;

  return {
    openItem,
    /** Give the order window entityId null while this is true. */
    itemOpen: item !== null,
    /** The item the merchant came back from, to continue there. */
    returnedFrom: returned?.orderId === orderId ? returned?.variantId : undefined,
    itemPanel: (
      <VariantDetailModalHost variantId={item?.variantId ?? null} orderId={item?.orderId} treatmentKey={item?.treatmentKey}
        onClose={() => { setOpened(null); closeOrder(); }}
        parentNavigation={item ? { label: orderTitle || 'Order', onNavigate: () => { setReturned(item); setOpened(null); } } : undefined} />
    ),
  };
}
