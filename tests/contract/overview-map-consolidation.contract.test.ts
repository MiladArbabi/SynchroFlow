import fs from 'fs';
import path from 'path';

// SF-UX-MAP-CONSOLIDATION-001: W1/W3/W5/W6 structural RED at the baseline.
// This checks page ownership and preserved neighbours, not runtime stock truth.
const repo = path.resolve(__dirname, '../..');
const source = (relative: string) => fs.readFileSync(path.join(repo, relative), 'utf8');
const overview = () => source('apps/frontend/src/pages/ft2-pages/OverviewFT2Page.tsx');
const orders = () => [
  source('apps/frontend/src/pages/ft2-pages/OrderFlowPage.tsx'),
  source('apps/frontend/src/pages/ft2-pages/OrdersOutboundPage.tsx'),
];
const stock = () => source('apps/frontend/src/pages/products/StockWorkspace.tsx');
const inventory = () => source('apps/frontend/src/pages/ft2-pages/ProductsFT2Page.tsx');

describe('SF-UX-MAP-CONSOLIDATION-001 dashboard map boundary', () => {
  it('W1.1/W5.1: Overview remains the sole dashboard canvas owner', () => {
    expect(overview()).toContain('<IsometricCanvas');
    expect(fs.existsSync(path.join(repo,
      'apps/frontend/src/pages/ft2-pages/OrdersFT2Page.tsx'
    ))).toBe(false);
    for (const page of orders()) {
      expect(page).not.toContain('<IsometricCanvas');
    }
    expect(inventory()).not.toContain('<IsometricCanvas');
    expect(stock()).not.toContain('<IsometricCanvas');
  });

  it('W1.2/W6.12: Orders and Inventory stop map-only acquisition and teaser composition', () => {
    for (const page of [...orders(), inventory(), stock()]) {
      expect(page).not.toMatch(/useFloorPlanning\s*\(/);
      expect(page).not.toMatch(/useWarehouseGridOccupancy\s*\(/);
      expect(page).not.toMatch(/useOrdersLiveActivity\s*\(/);
      expect(page).not.toMatch(/<LiveMapTeaser\b/);
      expect(page).not.toMatch(/mapContent=\{/);
    }
  });

  it('W1.2/W1.3: unrelated Orders and Inventory page functionality stays mounted', () => {
    for (const page of orders()) {
      expect(page).toContain('<OrderDetailModalBody');
    }
    // L1.2 RP-D14: Outbound's contextual export is retired (TopNav Reports owns it).
    expect(orders()[1]).not.toContain('<ExportDrawer');
    expect(source('apps/frontend/src/config/exportReports.ts'))
      .toContain("'orders-all'");
    expect(inventory()).toContain('<StockWorkspace');
    // UX-UNIFICATION-01: Stock's contextual export is retired too; the products report stays in Reports.
    expect(stock()).not.toContain('<ExportDrawer');
    expect(source('apps/frontend/src/config/exportReports.ts'))
      .toContain("id: 'products'");
    expect(inventory()).toContain('ProductsCatalogPage');
  });

  it('W3.4/W3.5: Overview no longer plots individual picker or idle-marker facts', () => {
    expect(overview()).not.toMatch(/liveActivity=\{liveActivity\}/);
    expect(overview()).not.toMatch(/\bpickerPositions\b/);
    expect(overview()).not.toMatch(/\buseIdleAlerts\b/);
    expect(overview()).not.toMatch(/\bstaleOperatorCount\s*:(?!\s*0\s*[,}])/);
    expect(overview()).not.toMatch(/\boperatorCount\s*:(?!\s*0\s*[,}])/);
  });

  it('W5.2 (VC20): Overview offers one map with three layers, all shown at first, and no exclusive views', () => {
    const page = overview();
    expect(page).toContain('{ stock: true, action: true, progress: true }');
    for (const layer of ['stock', 'action', 'progress']) expect(page).toContain(`toggle('${layer}')`);
    expect(page).not.toContain('PerspectivePicker');
    const legend = source('apps/frontend/src/pages/overview/mapInventoryStates.ts');
    for (const label of ['Stock recorded', 'Action required', 'In progress']) expect(legend).toContain(label);
  });

  it('W1.3/W5.1: shared operational canvas consumers remain present', () => {
    for (const relative of [
      'modules/floor-planning/src/ui/pages/FloorPlanningModuleFT2.tsx',
      'modules/wms/src/ui/pages/PickSessionPage.tsx',
      'modules/wms/src/ui/pages/StowSessionPage.tsx',
      'apps/frontend/src/pages/problem-center/ReplacementFinderPanels.tsx',
      'apps/frontend/src/pages/display/WmsDisplayPage.tsx',
    ]) expect(source(relative)).toContain('<IsometricCanvas');

    const freeStow = source(
      'modules/wms/src/ui/pages/FreeStowSessionPage.tsx'
    );
    expect(freeStow).toContain('<StowFloorMap');
    expect(freeStow).toContain("from './StowSessionPage.js'");

    const sharedMap = source(
      'modules/wms/src/ui/pages/StowSessionPage.tsx'
    );
    expect(sharedMap).toContain('export function StowFloorMap');
    expect(sharedMap.split('export function StowFloorMap')[1])
      .toContain('<IsometricCanvas');
  });
});
