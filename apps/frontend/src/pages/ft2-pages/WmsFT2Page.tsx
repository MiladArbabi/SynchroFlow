// apps/frontend/src/pages/ft2-pages/WmsFT2Page.tsx
//
// WmsFT2Page — Warehouse module shell
// ------------------------------------
// Gate + route host. SideNav owns Warehouse main-screen navigation.
// PlanGate lives here — children never re-gate.
//
// Children:
//   /warehouse/operations → WmsOperationsPage
//   /warehouse/analytics  → WmsAnalyticsPage
//
// Floor Planning (/warehouse/floor-planning) and Problem Center (/warehouse/problem-center)
// remain at escaped paths (K — ISS-234) and are linked from SideNav.
import { Routes, Route, Navigate, useLocation, useSearchParams } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import { useCommercialAccess } from '../../runtime/commercialContext';
import { CommercialGate } from '../../components/CommercialGate';
import { ModuleTabBar } from '../../components/ModuleTabBar';
import { WAREHOUSE_MODULE_TABS } from './warehouseModuleTabs';
import { isWarehouseExecutionFocused } from '../../utils/warehouseFocus';
import { useAuth } from '../../contexts/AuthContext';
import { useProblemCenterAccess } from '../problem-center/useProblemCenterAccess';
import { WAREHOUSE_BROWSER } from '../../runtime/warehouseBrowserRoutes';

const WmsOperationsPage = lazy(() => import('./WmsOperationsPage'));
const FreeScanPage = lazy(() => import('./FreeScanPage'));
const WmsAnalyticsPage  = lazy(() => import('./WmsAnalyticsPage'));

// RC06B: narrow Starter entry; only the paid branch mounts Operations hooks.
// Analytics retains its independent gate inside WmsAnalyticsPage.
export default function WmsFT2Page() {
  // Operators have no SideNav. Keep their grant-aware Warehouse route choices
  // here; owner/admin navigation is owned by SideNav, without a duplicate bar.
  const { user } = useAuth();
  const isOperator = user?.role === 'operator';
  const [searchParams] = useSearchParams();
  const { decide, isResolved } = useCommercialAccess();
  const operationsAllowed = isResolved && decide('warehouse.operations').allowed;
  const pcAccess = useProblemCenterAccess(isOperator && operationsAllowed);
  const location = useLocation();
  const operatorTabs = WAREHOUSE_MODULE_TABS.filter(tab => tab.id !== 'product-issues' || pcAccess.canAccess);

  return (
    <CommercialGate capabilityId="warehouse.free_scan">
      {isOperator && !isWarehouseExecutionFocused(searchParams) && <ModuleTabBar tabs={operatorTabs} />}
      <Routes>
        <Route path="/"          element={<Navigate to={{ pathname: operationsAllowed ? WAREHOUSE_BROWSER.operations : WAREHOUSE_BROWSER.freeScan, search: location.search, hash: location.hash }} state={location.state} replace />} />
        <Route path="/operations" element={<Suspense fallback={null}>{operationsAllowed ? <WmsOperationsPage /> : <Navigate to={{ pathname: WAREHOUSE_BROWSER.freeScan, search: location.search, hash: location.hash }} state={location.state} replace />}</Suspense>} />
        <Route path="/free-scan" element={<Suspense fallback={null}><FreeScanPage /></Suspense>} />
        <Route path="/analytics" element={<Suspense fallback={null}><WmsAnalyticsPage /></Suspense>} />
        <Route path="*"          element={<Navigate to={WAREHOUSE_BROWSER.root} replace />} />
      </Routes>
    </CommercialGate>
  );
}
