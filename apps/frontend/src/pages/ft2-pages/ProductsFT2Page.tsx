// apps/frontend/src/pages/ft2-pages/ProductsFT2Page.tsx
//
// ProductsFT2Page
// ---------------
// Gate + route host for Inventory. SideNav owns main-screen navigation;
// child pages own their own data fetching.
//
// Tabs:
//   /inventory → Stock, /inventory/items → Items. Older addresses redirect.

import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useContext, useState } from 'react';
import { useFreeScanViewState } from '../../runtime/freeScan/useFreeScanViewState';
import { CommercialGate } from '../../components/CommercialGate';
import { useCommercialAccess } from '../../runtime/commercialContext';
import type { FT2DateRange } from '@lasyncro/ui-ft2';
import ProductsCatalogPage from './ProductsCatalogPage';
import { LegacyStockRedirect } from '../../lifecycle/legacyStockAddress';
import StockWorkspace from '../products/StockWorkspace';
import { AuthContext } from 'contexts/AuthContext';

function LegacyItemsRedirect({ defaultFilter }: { defaultFilter?: string }) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  if (defaultFilter && !params.has('filter')) params.set('filter', defaultFilter);
  const query = params.toString();
  return <Navigate to={{ pathname: '/inventory/items', search: query ? `?${query}` : '', hash: location.hash }} replace />;
}

export default function ProductsFT2Page() {
  const [range, setRange] = useState<FT2DateRange>({
    preset: 'past_30_days',
    from: null,
    to: null,
  });
  // L1.3 2C FS-D48: date range restored after a Free Scan decision handoff.
  useFreeScanViewState('products-range', range, setRange);

  // Owner-ratified: costs, margins and cost entry are owner/admin only (backend enforces).
  // Fails closed: no auth context means no financial visibility.
  const role = useContext(AuthContext)?.user?.role;
  const canViewFinancials = role === 'owner' || role === 'admin';

  const { decide } = useCommercialAccess();
  const stockAccess = {
    forecast: canViewFinancials && decide('demand.forecasting').allowed,
    sourcing: canViewFinancials && decide('purchasing.sourcing').allowed,
    exports: decide('exports.core').allowed,
  };

  // P0-A3-4: the Inventory management subtree is owned by `inventory.core`.
  // LifecycleRouteHost mounts this component at `/inventory/*`, so ONE gate here
  // covers every page below. Nav presentation is not a security boundary; the
  // server leaves out what a plan does not have.
  return (
    <CommercialGate capabilityId="inventory.core" featureName="Inventory">

      <Routes>
        <Route path="/" element={<StockWorkspace has={stockAccess} />} />
        <Route path="/intelligence"   element={<LegacyStockRedirect screen="intelligence" />} />
        <Route path="/items"          element={<ProductsCatalogPage range={range} onChange={setRange} />} />
        <Route path="/catalog"        element={<LegacyItemsRedirect />} />
        <Route path="/costs"          element={<LegacyItemsRedirect defaultFilter={canViewFinancials ? 'missing-cost' : undefined} />} />
        <Route path="/data-quality"   element={<LegacyStockRedirect screen="intelligence" />} />
        <Route path="*"               element={<Navigate to="/inventory" replace />} />
      </Routes>
    </CommercialGate>
  );
}
