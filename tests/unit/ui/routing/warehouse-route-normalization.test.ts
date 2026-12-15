import {
  WAREHOUSE_MODULE_TABS,
  warehouseNavigationPath,
} from '../../../../apps/frontend/src/pages/ft2-pages/warehouseModuleTabs';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { isOperatorAdmitted } from '../../../../apps/frontend/src/components/ProtectedRoute';
import { canonicalWarehouseBrowserPath, canonicalWarehouseBrowserDestination } from '../../../../apps/frontend/src/runtime/warehouseBrowserRoutes';
import { _resetNav, getBreadcrumbLabel, getNavigation } from '../../../../apps/frontend/src/runtime/registerNav';
import { bootstrapNavGroups } from '../../../../apps/frontend/src/runtime/navBootstrap';
const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('Warehouse canonical browser navigation', () => {
  it.each([
    ['wms-operations', '/warehouse/operations'],
    ['floor-planning', '/warehouse/floor-planning'],
    ['wms-analytics', '/warehouse/analytics'],
    ['product-issues', '/warehouse/problem-center'],
  ])('uses the canonical route for %s', (id, path) => {
    expect(
      WAREHOUSE_MODULE_TABS.find(tab => tab.id === id)?.path
    ).toBe(path);
  });

  it('preserves the paid operations presentation alias', () => {
    expect(
      warehouseNavigationPath('/warehouse/free-scan', true)
    ).toBe('/warehouse/operations');
  });

  it('preserves the Starter Free Scan presentation alias', () => {
    expect(
      warehouseNavigationPath('/warehouse/operations', false)
    ).toBe('/warehouse/free-scan');
  });

  it('does not rewrite unrelated settings routes', () => {
    expect(
      warehouseNavigationPath('/settings/warehouse', true)
    ).toBe('/settings/warehouse');
  });
  it('registers canonical operational pages and independent Analytics Display', () => {
    const host = source('apps/frontend/src/lifecycle/LifecycleRouteHost.tsx');
    for (const route of ['/warehouse/*', '/warehouse/floor-planning/*', '/warehouse/problem-center/*']) {
      expect(host).toContain(`path="${route}"`);
    }
    const wms = source('apps/frontend/src/pages/ft2-pages/WmsFT2Page.tsx');
    for (const route of ['/operations', '/free-scan', '/analytics']) expect(wms).toContain(`path="${route}"`);
    expect(source('apps/frontend/src/App.tsx')).toContain('path="/warehouse/analytics/display"');
  });
  it('retains the operator and Problem Center route guards for canonical paths', () => {
    for (const path of ['/warehouse', '/warehouse/operations', '/warehouse/free-scan', '/warehouse/problem-center']) expect(isOperatorAdmitted(path)).toBe(true);
    for (const path of ['/warehouse/analytics', '/warehouse/floor-planning', '/warehouse/anything']) expect(isOperatorAdmitted(path)).toBe(false);
    // 2M.8: grant enforcement moved inside the persistent shell; the canonical PC route is the only PC page mount.
    expect(source('apps/frontend/src/lifecycle/LifecycleRouteHost.tsx')).toContain('<ProblemCenterAccessBoundary><ProblemCenterPage /></ProblemCenterAccessBoundary>');
    expect(source('apps/frontend/src/lifecycle/LifecycleRouteHost.tsx').match(/<ProblemCenterPage \/>/g)).toHaveLength(1);
    expect(source('apps/frontend/src/components/ProtectedRoute.tsx')).not.toContain('useProblemCenterAccess');
  });
  it('normalizes persisted links and retains unknown legacy fallback', () => {
    expect(canonicalWarehouseBrowserDestination('/wms/free-scan?mode=scan#item')).toBe('/warehouse/free-scan?mode=scan#item');
    expect(canonicalWarehouseBrowserPath('/wms/unknown')).toBe('/warehouse');
    expect(canonicalWarehouseBrowserPath('/wms/readiness')).toBe('/inventory');
    expect(canonicalWarehouseBrowserPath('/settings/warehouse')).toBe('/settings/warehouse');
  });
  it('aligns canonical SideNav selection and breadcrumbs', () => {
    _resetNav(); bootstrapNavGroups();
    const warehouse = getNavigation().flatMap(group => group.items ?? []).find(item => item.id === 'warehouse');
    for (const [label, path] of [['Operations', '/warehouse/operations'], ['Free Scan', '/warehouse/free-scan'], ['Analytics', '/warehouse/analytics'], ['Floor Planning', '/warehouse/floor-planning'], ['Problem Center', '/warehouse/problem-center']]) {
      expect(warehouse?.children).toContainEqual(expect.objectContaining({title: label, path}));
      expect(getBreadcrumbLabel(path)).toEqual({label, parentLabel: 'Warehouse'});
    }
  });
});
