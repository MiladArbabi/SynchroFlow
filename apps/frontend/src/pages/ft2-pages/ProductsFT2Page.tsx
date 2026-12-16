// apps/frontend/src/pages/ft2-pages/ProductsFT2Page.tsx
//
// ProductsFT2Page
// ---------------
// Gate + route host for Inventory. SideNav owns main-screen navigation;
// child pages own their own data fetching.
//
// Tabs:
//   /products           → Intelligence (priority signals, ranked by $ impact)
//   /products/catalog   → Catalog (full SKU list, no-SKU products)
//   /products/costs     → Costs (cost entry + bulk CSV upload)
//   /products/wms-readiness → WMS Readiness (pickability, variance, shrinkage)

import { Routes, Route, Navigate, useNavigate, useLocation } from 'react-router-dom';
import { useContext, useState } from 'react';
import { useFreeScanViewState } from '../../runtime/freeScan/useFreeScanViewState';
import { Box, Typography } from '@mui/material';
import { CommercialGate } from '../../components/CommercialGate';
import type { FT2DateRange } from '@lasyncro/ui-ft2';
import { useProductsFt2Snapshot } from '../products/useProductsFt2Snapshot';
import { mapProductsFt2Props } from '../products/useProductsFt2Adapter';
import type { ProductsFt2Snapshot } from '../products/useProductsFt2Adapter';
import { useProductsOperatorSummary } from '../products/useProductsOperatorSummary';
import type { ProductsOperatorSummary } from '../products/useProductsOperatorSummary';
import { useEntitlements } from 'contexts/EntitlementsContext';
import { useExchangeRates } from 'hooks/useExchangeRates';
import { ProductsModuleFT2 } from '@lasyncro/products';
import type { InventoryStateFacts, InventoryStateStatus } from '@lasyncro/products';
import { ExportDrawer } from 'components/ExportDrawer';
import ProductsCatalogPage from './ProductsCatalogPage';
import type { CurrencyContext } from '@lasyncro/shared/ui-contracts';
import useConfig from 'hooks/useConfig';
import { AuthContext } from 'contexts/AuthContext';

const __DEV__ = import.meta.env.DEV;

// The adapter maps every absent snapshot field to its own null/empty default,
// so an unavailable snapshot degrades snapshot-derived context without
// fabricating values or blocking the independent Inventory surfaces.
const EMPTY_PRODUCTS_FT2_SNAPSHOT = {} as ProductsFt2Snapshot;

/**
 * INVENTORY INTELLIGENCE — app-side commercial + data boundary (INV-UX-01 2B)
 * ---------------------------------------------------------------------------
 * Deliberately a separate component mounted ONLY by <Route path="/">.
 *
 * ProductsFT2Page hosts every /inventory child, so placing these hooks at its
 * top level would make Catalog, Costs and Data Quality acquire floor geometry
 * and occupancy they never render. Scoping them here keeps map data acquisition
 * tied to the one surface that shows a map.
 *
 * The canonical inventory.live_map AccessDecision is the only authority for map
 * eligibility. Never reconstruct it from a raw tier compare.
 */
function InventoryIntelligenceView({
  snapshotQuery,
  operatorQuery,
  currency,
  onExport,
  canViewFinancials,
}: {
  snapshotQuery: ReturnType<typeof useProductsFt2Snapshot>;
  operatorQuery: ReturnType<typeof useProductsOperatorSummary>;
  currency: CurrencyContext;
  onExport: () => void | Promise<void>;
  canViewFinancials: boolean;
}) {
  // The Ops Console owns actionable attention while open.
  const { state: { isOpsConsoleOpen } } = useConfig();

  // The FT2 snapshot only feeds snapshot-derived context; it never gates the
  // Inventory state rail or the spatial workspace.
  const props = mapProductsFt2Props(snapshotQuery.data ?? EMPTY_PRODUCTS_FT2_SNAPSHOT);
  const operatorSummary: ProductsOperatorSummary | null =
    operatorQuery.isSuccess ? operatorQuery.data : null;

  // Inventory state data status. A successful response whose inventoryState
  // is null means the read model failed server-side — not ready data.
  const inventoryStateStatus: InventoryStateStatus =
    operatorQuery.isError ? 'error'
    : !operatorQuery.isSuccess ? 'loading'
    : operatorSummary?.inventoryState ? 'ready'
    : 'error';

  // Inventory state rail facts. Every fact comes from a canonical source whose
  // semantics match the rail label; a missing source stays null (unknown).
  // Never derive unit quantities from SKU-count metrics, and never turn a
  // missing fact into 0.
  //   onHand / available / reserved / noValidPickLocation —
  //                      operatorSummary.inventoryState, the canonical
  //                      whole-shop inventory_truth read model.
  //   notReceivedCount — variants with no inventory_truth row,
  //                      ProductsOperatorFacts.noInventoryCount.
  //   phantomCount     — variants whose summed on_hand < 0 (sold without
  //                      recorded receiving), ProductsOperatorFacts.phantomCount.
  const inventoryState: InventoryStateFacts = {
    onHandUnits: operatorSummary?.inventoryState?.onHandUnits ?? null,
    availableUnits: operatorSummary?.inventoryState?.availableUnits ?? null,
    reservedUnits: operatorSummary?.inventoryState?.reservedUnits ?? null,
    notReceivedCount: operatorSummary?.sellability?.blockedReasons?.noInventory ?? null,
    phantomCount: operatorSummary?.sellability?.blockedReasons?.phantom ?? null,
    noValidPickLocationCount: operatorSummary?.inventoryState?.noValidPickLocationCount ?? null,
    hasInventoryTruth: operatorSummary?.inventoryState?.hasInventoryTruth ?? null,
  };

  if (__DEV__) console.debug('[ProductsFT2Page] rendering intelligence tab', { props, operatorSummary });

  return (
    <ProductsModuleFT2
      {...props}
      operatorSummary={operatorSummary}
      currency={currency}
      inventoryState={inventoryState}
      inventoryStateStatus={inventoryStateStatus}
      onRetryInventoryState={() => { void operatorQuery.refetch(); }}
      suppressInventoryState={isOpsConsoleOpen}
      onExport={onExport}
      canViewFinancials={canViewFinancials}
    />
  );
}

function LegacyItemsRedirect({ defaultFilter }: { defaultFilter?: string }) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  if (defaultFilter && !params.has('filter')) params.set('filter', defaultFilter);
  const query = params.toString();
  return <Navigate to={{ pathname: '/inventory/items', search: query ? `?${query}` : '', hash: location.hash }} replace />;
}

function LegacyDataQualityRedirect() {
  const { search, hash } = useLocation();
  return <Navigate to={{ pathname: '/inventory', search, hash }} replace />;
}

export default function ProductsFT2Page() {
  const [range, setRange] = useState<FT2DateRange>({
    preset: 'past_30_days',
    from: null,
    to: null,
  });
  // L1.3 2C FS-D48: date range restored after a Free Scan decision handoff.
  useFreeScanViewState('products-range', range, setRange);

  const snapshotQuery = useProductsFt2Snapshot(range);
  const operatorQuery = useProductsOperatorSummary(range);
  const [exportDrawerOpen, setExportDrawerOpen] = useState(false);
  const { displayCurrency, locale, tier } = useEntitlements();
  const { rates } = useExchangeRates();
  // Owner-ratified: costs, margins and cost entry are owner/admin only (backend enforces).
  // Fails closed: no auth context means no financial visibility.
  const role = useContext(AuthContext)?.user?.role;
  const canViewFinancials = role === 'owner' || role === 'admin';

  // P0-A3-4: the Inventory management subtree is owned by `inventory.core`.
  // LifecycleRouteHost mounts this component at `/inventory/*`, so ONE gate here
  // covers /inventory, /inventory/catalog, /inventory/costs and
  // /inventory/data-quality — a direct URL resolves the same AccessDecision as a
  // nav/tab click. Nav presentation is not a security boundary.
  //
  // Demand is unaffected: it is not routed through this subtree and keeps its own
  // demand.forecasting decision.
  return (
    <CommercialGate capabilityId="inventory.core" featureName="Inventory">

      <Routes>
        <Route path="/" element={
          <InventoryIntelligenceView
            snapshotQuery={snapshotQuery}
            operatorQuery={operatorQuery}
            currency={{ displayCurrency, locale, rates }}
            onExport={async () => setExportDrawerOpen(true)}
            canViewFinancials={canViewFinancials}
          />
        } />

        <Route path="/items"          element={<ProductsCatalogPage range={range} onChange={setRange} />} />
        <Route path="/catalog"        element={<LegacyItemsRedirect />} />
        <Route path="/costs"          element={<LegacyItemsRedirect defaultFilter={canViewFinancials ? 'missing-cost' : undefined} />} />
        <Route path="/data-quality"   element={<LegacyDataQualityRedirect />} />
        <Route path="*"               element={<Navigate to="/inventory" replace />} />
      </Routes>
      {/* EXP-CTA-INVENTORY-99 — pre-filtered to this view per
          export_system_playbook §7. */}
      <ExportDrawer
        open={exportDrawerOpen}
        onClose={() => setExportDrawerOpen(false)}
        reportIds={['products']}
      />
    </CommercialGate>
  );
}
