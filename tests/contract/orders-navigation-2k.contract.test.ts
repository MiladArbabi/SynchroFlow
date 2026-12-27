import {readFileSync} from 'fs';
import {resolve} from 'path';

const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

it('keeps the FT2 Orders main screens in SideNav with no duplicate module tabs', () => {
  const nav = source('apps/frontend/src/runtime/navBootstrap.ts');
  expect(nav).not.toContain("id: 'orders-overview'");
  expect(nav).toContain("title: 'Order Flow', path: '/orders/flow'");
  expect(nav).toContain("title: 'Outbound',   path: '/orders/outbound'");
  for (const page of ['OrderFlowPage', 'OrdersOutboundPage']) {
    expect(source(`apps/frontend/src/pages/ft2-pages/${page}.tsx`)).not.toContain('ModuleTabBar');
  }
});

it('retains the FT1 landing route and FT2 legacy redirects', () => {
  const routes = source('apps/frontend/src/lifecycle/LifecycleRouteHost.tsx');
  expect(routes).toContain('<Route path="/orders/*" element={<OrdersPage />} />');
  expect(routes).toContain('<Route path="/orders/flow" element={<OrderFlowPage />} />');
  expect(routes).toContain('<Route path="/orders/blocked" element={<Navigate to="/orders/flow" replace />} />');
  expect(routes).toContain('<Route path="/orders/pool" element={<Navigate to="/orders/flow" replace />} />');
});

it('keeps main-screen navigation in SideNav across active FT2 modules', () => {
  for (const page of ['OrdersInboundPage', 'BlockedOrdersPage', 'ReleaseQueuePage', 'FulfillmentQueuePage', 'ProductsFT2Page', 'FloorPlanningPage', 'ProblemCenterPage', 'ReturnsFT2Page', 'SuppliersPortalPage']) {
    expect(source(`apps/frontend/src/pages/ft2-pages/${page}.tsx`)).not.toContain('<ModuleTabBar');
  }
  expect(source('apps/frontend/src/pages/products/StockWorkspace.tsx')).not.toContain('<ModuleTabBar');
  expect(source('apps/frontend/src/pages/ft2-pages/WmsFT2Page.tsx')).toContain('isOperator && !isWarehouseExecutionFocused(searchParams) && <ModuleTabBar');
});
