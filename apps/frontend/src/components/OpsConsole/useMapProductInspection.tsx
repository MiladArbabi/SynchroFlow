// SF-UX-ISOMETRIC-MAP-INTEGRITY-001 UX-C14 / C15 — the ONE seam through which
// map surfaces (Overview, Floor Planning) open the canonical product
// inspection (the same surface Global Search uses) and read variant
// thumbnails. The caller keeps its own search, highlight and selection, so
// closing the inspection restores the origin (UX-C17).
import { useMemo } from 'react';
import { useEntityInspection } from './useEntityInspection';
import { useProductsCatalog } from '../../pages/products/useProductsCatalog';

export function useMapProductInspection() {
  const { inspect, modal } = useEntityInspection();
  const catalog = useProductsCatalog();
  const thumbnails = useMemo(() => Object.fromEntries((catalog.data?.variants ?? [])
    .filter((v) => v.image_url).map((v) => [v.lasyncro_variant_id, v.image_url])), [catalog.data]);
  return {
    inspectVariant: (variantId: string) => inspect({ type: 'variant', id: variantId }),
    thumbnails,
    modal,
  };
}
