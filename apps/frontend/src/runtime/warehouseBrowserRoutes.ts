/** Canonical browser destinations. API paths and persisted external links stay unchanged. */
export const WAREHOUSE_BROWSER = {
  root: '/warehouse', operations: '/warehouse/operations', freeScan: '/warehouse/free-scan',
  analytics: '/warehouse/analytics', display: '/warehouse/analytics/display',
  floorPlanning: '/warehouse/floor-planning', problemCenter: '/warehouse/problem-center',
} as const;

const LEGACY_BROWSER_PATHS: Readonly<Record<string, string>> = {
  '/wms': WAREHOUSE_BROWSER.root,
  '/wms/free-scan': WAREHOUSE_BROWSER.freeScan,
  '/wms/analytics': WAREHOUSE_BROWSER.analytics,
  '/wms/analytics/display': WAREHOUSE_BROWSER.display,
  '/floor-planning': WAREHOUSE_BROWSER.floorPlanning,
  '/problem-center': WAREHOUSE_BROWSER.problemCenter,
  '/wms/readiness': '/inventory',
};

export function canonicalWarehouseBrowserPath(pathname: string): string {
  if (LEGACY_BROWSER_PATHS[pathname]) return LEGACY_BROWSER_PATHS[pathname];
  if (pathname.startsWith('/floor-planning/')) return WAREHOUSE_BROWSER.floorPlanning + pathname.slice('/floor-planning'.length);
  if (pathname.startsWith('/problem-center/')) return WAREHOUSE_BROWSER.problemCenter + pathname.slice('/problem-center'.length);
  if (pathname.startsWith('/wms/')) return WAREHOUSE_BROWSER.root;
  return pathname;
}

/** Resolve persisted same-app destinations at the browser boundary. */
export function canonicalWarehouseBrowserDestination(destination: string): string {
  if (!destination.startsWith('/')) return destination;
  const parsed = new URL(destination, 'https://local.test');
  return canonicalWarehouseBrowserPath(parsed.pathname) + parsed.search + parsed.hash;
}

/** Existing commercial presentation alias for shared selection and breadcrumbs. */
export function warehouseNavigationPath(pathname: string, operationsAllowed: boolean): string {
  const canonical = canonicalWarehouseBrowserPath(pathname);
  if (operationsAllowed && canonical === WAREHOUSE_BROWSER.freeScan) return WAREHOUSE_BROWSER.operations;
  if (!operationsAllowed && canonical === WAREHOUSE_BROWSER.operations) return WAREHOUSE_BROWSER.freeScan;
  return canonical;
}
