// INV-02: one item's figures and next step. Endpoint: GET /modules/products/items/:variantId/stock
import { useQuery } from '@tanstack/react-query';
import { axiosInstance } from 'api/axiosConfig';
import type { StockFacts } from '../orders/StockShortage';

export type ItemStock = StockFacts & {
  waitingOrders: Array<{ orderId: string; reference: string; needed: number }>;
  /** Set by the server when this person may compare and plan suppliers. */
  canChooseSupplier?: true;
  countBins?: string[];
};

export function useItemStock(variantId: string | null, orderId?: string) {
  return useQuery<ItemStock>({
    queryKey: ['products', 'item-stock', variantId, orderId ?? null],
    enabled: variantId !== null,
    // Figures are decided on: always read them again when the panel opens.
    staleTime: 0,
    queryFn: async () => {
      const { data } = await axiosInstance.get(`/api/v1/modules/products/items/${encodeURIComponent(variantId!)}/stock`,
        orderId ? { params: { orderId } } : undefined);
      if (!data?.item?.supply || !data.item.nextStep) throw new Error('Item stock response is incomplete');
      return data.item;
    },
  });
}
