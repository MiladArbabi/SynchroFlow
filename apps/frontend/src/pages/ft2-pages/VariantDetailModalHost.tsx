import { EntityDetailModal } from '@lasyncro/shared/ui';
import { useState } from 'react';
import UnitLabelingWorkflow from './UnitLabelingWorkflow';

import { useProductsCatalog } from '../products/useProductsCatalog';
import type { ReactNode } from 'react';
import { Box, Typography } from '@mui/material';
import { OrderDetailModalBody } from '../orders/OrderDetailModalBody';
import { PhysicalUnitSection, VariantDetailModalBody, type PhysicalUnitDetail } from './VariantDetailModalBody';

/**
 * Canonical Product detail content without its own modal shell, for entry
 * points that already own a modal (Quick Scan, Scan Info).
 */
export function VariantDetailContent({ variantId, physicalUnit, readOnly }: {
  variantId: string; physicalUnit?: PhysicalUnitDetail; readOnly?: boolean;
}) {
  const catalogQuery = useProductsCatalog();
  const variant = catalogQuery.data?.variants?.find((item) => item.lasyncro_variant_id === variantId);
  if (!variant) {
    // The exact unit's own identity never depends on the catalog read.
    return <Box sx={{ display: 'grid', gap: 1.5 }}>
      {physicalUnit && <PhysicalUnitSection unit={physicalUnit} />}
      {catalogQuery.isLoading ? <Typography sx={{ fontSize: 13 }}>Loading item…</Typography>
        : catalogQuery.isError ? <Typography role="alert" sx={{ fontSize: 13 }}>Item details are temporarily unavailable.</Typography>
          : <Typography sx={{ fontSize: 13 }}>Item details are unavailable.</Typography>}
    </Box>;
  }
  return <VariantDetailModalBody variant={variant} physicalUnit={physicalUnit} readOnly={readOnly} />;
}

const NOOP = () => {};
/** Structural scan match (modules/wms ScanInfoMatch); no cross-package import. */
type ScanEntityMatch = {
  kind: string; variant_id?: string; lasyncro_order_id?: string; lsu?: PhysicalUnitDetail;
};
/**
 * One entity, one presentation: the canonical detail for a scanned entity,
 * shared by Quick Scan ('action') and Scan Info ('readOnly'). Orders are
 * always inspection-only here; the scan's workflow action is the entry
 * point's own explicit footer. Locations return null -> Scan Info's
 * canonical location detail.
 */
// Both scan entry points render entity detail without Edit cost or Print; the
// only consequential actions are Quick Scan's own footer (Pack / put-away).
export function renderCanonicalScanEntity(match: ScanEntityMatch, _mode: 'action' | 'readOnly'): ReactNode | null {
  if (match.kind === 'order' && match.lasyncro_order_id) {
    return <OrderDetailModalBody orderId={match.lasyncro_order_id} readOnly
      onTitleReady={NOOP} onSubtitleReady={NOOP} onFooterReady={NOOP} onNavigateToOrder={NOOP} />;
  }
  if ((match.kind === 'product' || match.kind === 'lsu') && match.variant_id) {
    return <VariantDetailContent variantId={match.variant_id}
      physicalUnit={match.kind === 'lsu' ? match.lsu : undefined} readOnly />;
  }
  return null;
}

interface VariantDetailModalHostProps {
  variantId: string | null;
  onClose: () => void;
}

export function VariantDetailModalHost({
  variantId,
  onClose,
}: VariantDetailModalHostProps) {
  const [labeling, setLabeling] = useState(false);
  const catalogQuery = useProductsCatalog();
  const variant =
    variantId != null
      ? catalogQuery.data?.variants.find(
          (item) => item.lasyncro_variant_id === variantId,
        ) ?? null
      : null;

  const title =
    variant == null
      ? ''
      : variant.variant_title &&
          variant.variant_title !== 'Default Title'
        ? `${variant.product_title ?? 'Unknown product'} · ${variant.variant_title}`
        : variant.product_title ?? 'Unknown product';

  return (<>
    <EntityDetailModal
      entityId={labeling ? null : variant?.lasyncro_variant_id ?? null}
      onClose={onClose}
      title={title}
      subtitle={variant?.sku ? `SKU ${variant.sku}` : 'No SKU'}
      maxWidth="xl"
    >
      {variant && (
        <VariantDetailModalBody variant={variant} onPrintUnitLabels={() => setLabeling(true)} />
      )}
    </EntityDetailModal>
    {labeling && variant && <UnitLabelingWorkflow key={variant.lasyncro_variant_id} variantId={variant.lasyncro_variant_id} variantName={title}
      onClose={() => setLabeling(false)} />}
  </>);
}
