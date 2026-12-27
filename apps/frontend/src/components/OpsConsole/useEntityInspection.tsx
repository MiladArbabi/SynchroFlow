// MI-D21 — the one canonical in-place entity inspection grammar, shared by
// TopNav Global Search and the Ops Console HISTORY order-entity action.
// Selectively recovered from the GlobalQuickScan / useEntityInspection
// pattern (c4633d7e7, unverified backup — not merged or restored).
import { type ReactNode, useCallback, useMemo, useState } from 'react';
import { EntityDetailModal } from '@lasyncro/shared/ui';

import { OrderDetailModalBody } from '../../pages/orders/OrderDetailModalBody';
import { useOrderItemPanel } from '../../pages/orders/useOrderItemPanel';
import { BatchDetailModalBody } from '../../pages/ft2-pages/BatchDetailModalBody';
import { VariantDetailModalHost } from '../../pages/ft2-pages/VariantDetailModalHost';
import { usePickBatches } from '../../pages/wms/usePickBatches';
import { useBulkSetPriority } from '../../pages/wms/useOrderPool';

export type InspectableEntity = { type: 'order' | 'batch' | 'variant'; id: string };

export function useEntityInspection() {
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(null);
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null);
  const [modalTitle, setModalTitle] = useState('');
  const [modalSubtitle, setModalSubtitle] = useState<string | undefined>();
  const [modalFooter, setModalFooter] = useState<ReactNode>(null);
  const pickBatchesQuery = usePickBatches({ enabled: Boolean(selectedBatchId) });
  const selectedBatch = useMemo(
    () => pickBatchesQuery.data?.batches.find((batch) => batch.pick_batch_id === selectedBatchId) ?? null,
    [pickBatchesQuery.data?.batches, selectedBatchId],
  );
  const bulkSetPriority = useBulkSetPriority();
  const onPriorityFlag = useCallback(
    async (orderIds: string[], _flagged: boolean) => {
      await bulkSetPriority.mutateAsync(orderIds);
    },
    [bulkSetPriority],
  );
  // BATCH-DETAIL-HANDOFF-01: Order Detail opened from Batch Detail keeps the
  // batch as its parent; X ends the whole flow, Back clears only the order.
  const handleCloseOrderDetail = useCallback(() => {
    setSelectedOrderId(null);
    setSelectedBatchId(null);
    setModalTitle('');
    setModalSubtitle(undefined);
    setModalFooter(null);
  }, []);
  const itemPanel = useOrderItemPanel(selectedOrderId, modalTitle, handleCloseOrderDetail);
  const handleBackToBatch = useCallback(() => {
    setSelectedOrderId(null);
    setModalTitle('');
    setModalSubtitle(undefined);
    setModalFooter(null);
  }, []);
  const orderParentNavigation = useMemo(
    () =>
      selectedBatchId
        ? { label: `Batch ${selectedBatchId.slice(0, 8).toUpperCase()}`, onNavigate: handleBackToBatch }
        : undefined,
    [selectedBatchId, handleBackToBatch],
  );

  /** Only one entity surface is ever driven at a time. */
  const inspect = useCallback((entity: InspectableEntity) => {
    setSelectedOrderId(entity.type === 'order' ? entity.id : null);
    setSelectedBatchId(entity.type === 'batch' ? entity.id : null);
    setSelectedVariantId(entity.type === 'variant' ? entity.id : null);
  }, []);

  const modal = (
    <>
      {/* Batch Detail is suppressed (not stacked) while its member Order
          Detail is showing; selectedBatchId is retained for Back. */}
      <EntityDetailModal
        entityId={selectedOrderId ? null : selectedBatchId}
        onClose={() => setSelectedBatchId(null)}
        title={`Batch ${selectedBatchId?.slice(0, 8).toUpperCase() ?? ''}`}
        subtitle={
          selectedBatch
            ? `${selectedBatch.status.replace(/_/g, ' ')} · ${selectedBatch.release_trigger ?? 'standard'} release`
            : undefined
        }
      >
        {selectedBatch && (
          <BatchDetailModalBody batch={selectedBatch} onNavigateToOrder={setSelectedOrderId} />
        )}
      </EntityDetailModal>

      <EntityDetailModal
        entityId={itemPanel.itemOpen ? null : selectedOrderId}
        onClose={handleCloseOrderDetail}
        title={modalTitle}
        subtitle={modalSubtitle}
        maxWidth="md"
        footerActions={modalFooter}
        parentNavigation={orderParentNavigation}
      >
        {selectedOrderId && (
          <OrderDetailModalBody
            orderId={selectedOrderId}
            onOpenItem={itemPanel.openItem}
            returnedFromItem={itemPanel.returnedFrom}
            onTitleReady={setModalTitle}
            onSubtitleReady={setModalSubtitle}
            onNavigateToOrder={setSelectedOrderId}
            onFooterReady={setModalFooter}
            onPriorityFlag={onPriorityFlag}
            onClose={handleCloseOrderDetail}
          />
        )}
      </EntityDetailModal>
      {itemPanel.itemPanel}

      <VariantDetailModalHost variantId={selectedVariantId} onClose={() => setSelectedVariantId(null)} />
    </>
  );

  return {
    inspect,
    active: Boolean(selectedOrderId || selectedBatchId || selectedVariantId),
    modal,
  };
}
