// INV-01 T14: the low-stock alert opens Items on the same items the alert counts.
import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import type { CatalogVariant } from 'pages/products/useProductsCatalog';

const mockUseProductsCatalog = jest.fn();
const mockUseProductsOperatorSummary = jest.fn();
const mockUseCommercialAccess = jest.fn();
const mockUseFloorPlanning = jest.fn();
const mockUseVariantWarehouseBins = jest.fn();
const mockIsometricCanvas = jest.fn((props: Record<string, unknown>) => (
  <div data-testid="isometric-canvas" data-focused-bins={JSON.stringify(props.focusedBins)} />
));

// Owner-ratified financial visibility: these ledger/detail contracts are the
// owner/admin view by default; operator cases set mockAuthRole explicitly.
let mockAuthRole: string | undefined = 'owner';
// INV-02: the item window also reads stock; these assertions do not depend on it.
jest.mock('pages/products/useItemStock', () => ({
  useItemStock: () => ({ data: undefined, isError: false, isFetching: true, isRefetchError: false, refetch: jest.fn() }),
}));

jest.mock('contexts/AuthContext', () => {
  const R = jest.requireActual('react');
  return { AuthContext: R.createContext({ get user() { return mockAuthRole ? { role: mockAuthRole } : null; } }) };
});
beforeEach(() => { mockAuthRole = 'owner'; });

jest.mock('pages/products/useProductsCatalog', () => ({
  useProductsCatalog: () => mockUseProductsCatalog(),
}));

jest.mock('pages/products/useProductsOperatorSummary', () => ({
  useProductsOperatorSummary: () => mockUseProductsOperatorSummary(),
}));

jest.mock('@lasyncro/ui-ft2', () => ({
  FT2PresetSelector: () => null,
}));

jest.mock('runtime/commercialContext', () => ({
  useCommercialAccess: () => mockUseCommercialAccess(),
}));

jest.mock('pages/floor-planning/useFloorPlanning', () => ({
  useFloorPlanning: (...args: unknown[]) => mockUseFloorPlanning(...args),
}));

jest.mock('pages/floor-planning/useVariantWarehouseBins', () => ({
  useVariantWarehouseBins: (...args: unknown[]) =>
    mockUseVariantWarehouseBins(...args),
}));

jest.mock('@lasyncro/shared/ui', () => ({
  ...jest.requireActual('../../../../modules/shared/src/ui/Pulse'),
  ...jest.requireActual('../../../../modules/shared/src/ui/ListPagination'),
  ...jest.requireActual('../../../../modules/shared/src/ui/ListSearchField'),
  ...jest.requireActual('../../../../modules/shared/src/ui/ListSort'),
  ...jest.requireActual('../../../../modules/shared/src/ui/FilterChipGroup'),
  ...jest.requireActual('../../../../modules/shared/src/ui/InlineNotice'),
  ...jest.requireActual('../../../../modules/shared/src/ui/MetricGrid'),
  OperationalContextShell: jest.requireActual('../../../../modules/shared/src/ui/OperationalContextShell').OperationalContextShell,
  EntityDetailModal: ({ entityId, title, subtitle, onClose, children }: any) =>
    entityId ? (
      <section data-testid="entity-detail-modal" aria-label={String(title)}>
        <div>{subtitle}</div>
        <button type="button" onClick={onClose}>Close</button>
        {children}
      </section>
    ) : null,
  IsometricCanvas: (props: Record<string, unknown>) =>
    mockIsometricCanvas(props),
}));

import ProductsCatalogPage from 'pages/ft2-pages/ProductsCatalogPage';
const variant: CatalogVariant = {
  lasyncro_variant_id: 'variant-1',
  lasyncro_product_id: 'product-1',
  product_title: 'Merino Crew',
  variant_title: 'Charcoal / M',
  sku: 'MC-CHAR-M',
  image_url: null,
  status: 'active',
  product_type: 'apparel',
  on_hand_quantity: 8,
  available_quantity: 6,
  sellable_quantity: 5,
  has_inventory_record: true,
};

const operatorData = {
  noSkuProducts: [],
  noInventoryProducts: [],
  sellability: {
    sellable: 1,
    blocked: 0,
    blockedReasons: {
      phantom: 0,
      zeroStock: 0,
      noSku: 0,
      noInventory: 0,
    },
  },
  drift: { addedThisPeriod: 0 },
};

const range = { preset: 'past_30_days' as const, from: null, to: null };


it('low-stock shows only active items with recorded stock and 3 or fewer available', () => {
  const item = (id: string, over: Partial<CatalogVariant>) => ({ ...variant, lasyncro_variant_id: id, product_title: id, ...over });
  mockUseProductsCatalog.mockReturnValue({ isLoading: false, isSuccess: true, data: { variants: [
    item('Three left', { available_quantity: 3 }), item('Below zero', { available_quantity: -2 }),
    item('Unknown', { available_quantity: null }), item('Four left', { available_quantity: 4 }), item('Archived', { available_quantity: 0, status: 'archived' }),
    item('Never stocked', { available_quantity: 0, has_inventory_record: false }),
  ] } });
  mockUseProductsOperatorSummary.mockReturnValue({ data: operatorData, isSuccess: true });
  mockUseCommercialAccess.mockReturnValue({ isResolved: true, decide: () => ({ allowed: true, reason: 'ALLOWED' }) });
  render(<MemoryRouter initialEntries={['/inventory/items?filter=low-stock']}><ProductsCatalogPage range={range} onChange={jest.fn()} /></MemoryRouter>);
  expect(screen.getAllByText('Three left').length).toBeGreaterThan(0);
  expect(screen.getAllByText('Below zero').length).toBeGreaterThan(0);
  for (const name of ['Unknown', 'Four left', 'Archived', 'Never stocked']) expect(screen.queryByText(name)).toBeNull();
});
