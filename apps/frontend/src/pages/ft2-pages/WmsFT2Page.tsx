import { useProblemCenterAccess } from '../problem-center/useProblemCenterAccess';
// apps/frontend/src/pages/ft2-pages/WmsFT2Page.tsx
//
// WmsFT2Page — Warehouse module shell
// ------------------------------------
// Gate + tab router. Mirrors ProductsFT2Page pattern.
// ModuleTabBar lives here — children never render their own.
// PlanGate lives here — children never re-gate.
//
// Children:
//   /wms            → WmsOperationsPage
//   /wms/analytics  → WmsAnalyticsPage
//
// Floor Planning (/floor-planning) and Problem Center (/problem-center)
// remain at escaped paths (K — ISS-234). ModuleTabBar links there correctly.
import { Routes, Route, Navigate, useSearchParams, useLocation } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import { useCommercialAccess } from '../../runtime/commercialContext';
import { CommercialGate } from '../../components/CommercialGate';
import { ModuleTabBar } from '../../components/ModuleTabBar';
import { WAREHOUSE_MODULE_TABS } from './warehouseModuleTabs';
import { isWarehouseExecutionFocused } from '../../utils/warehouseFocus';

const WmsOperationsPage = lazy(() => import('./WmsOperationsPage'));
const FreeScanPage = lazy(() => import('./FreeScanPage'));
const WmsAnalyticsPage  = lazy(() => import('./WmsAnalyticsPage'));

// RC06B: narrow Starter entry; only the paid branch mounts Operations hooks.
// Analytics retains its independent gate inside WmsAnalyticsPage.
export default function WmsFT2Page() {
  // WAREHOUSE-FOCUS-SHELL-01B — the same URL-backed warehouseFocus truth
  // AppLayout reads for topnav/sidenav also gates this module's own
  // Operations/Floor Planning/Analytics/Problem Center tab bar: unrelated
  // navigation during physical execution, hidden the same way. Brief
  // (warehouseFocus absent, or present but not naming this exact session)
  // keeps the tab bar; only the active-execution URL hides it. The actual
  // routed content below is untouched either way — this slice hides
  // navigation only, never the execution page itself.
  const [searchParams] = useSearchParams();
  const { decide, isResolved } = useCommercialAccess();
  const operationsAllowed = isResolved && decide('warehouse.operations').allowed;
  const pcAccess = useProblemCenterAccess(operationsAllowed);
  const location = useLocation();
  const { pathname } = location;
  const warehouseTabs = operationsAllowed
    ? WAREHOUSE_MODULE_TABS.map(tab => tab.id === 'wms-operations' && pathname === '/wms/free-scan' ? { ...tab, path: pathname } : tab)
    : [{ id: 'wms-free-scan', label: 'Free Scan', path: '/wms/free-scan', capabilityId: 'warehouse.free_scan' as const }, ...WAREHOUSE_MODULE_TABS];
  const visibleTabs = warehouseTabs.filter(tab => tab.id !== 'product-issues' || pcAccess.canAccess);
  const isExecutionFocused = isWarehouseExecutionFocused(searchParams);

  return (
    <CommercialGate capabilityId="warehouse.free_scan">
      {!isExecutionFocused && <ModuleTabBar tabs={visibleTabs} />}
      <Routes>
        <Route path="/"          element={<Suspense fallback={null}>{operationsAllowed ? <WmsOperationsPage /> : <Navigate to={{ pathname: '/wms/free-scan', search: location.search, hash: location.hash }} state={location.state} replace />}</Suspense>} />
        <Route path="/free-scan" element={<Suspense fallback={null}><FreeScanPage /></Suspense>} />
        <Route path="/analytics" element={<Suspense fallback={null}><WmsAnalyticsPage /></Suspense>} />
        <Route path="*"          element={<Navigate to="/wms" replace />} />
      </Routes>
    </CommercialGate>
  );
}
