// UX-COMPLIANCE-01 — page frame guard. One source for gutter, radius and title:
// modules/shared/src/ui/pageFrame.ts. A new page is added to PAGES.
import { readFileSync } from 'fs';
import path from 'path';

const read = (p: string) => readFileSync(path.join(process.cwd(), p), 'utf8');
const F = 'apps/frontend/src/pages';
const M = 'modules';
const PAGES: Array<[file: string, title: boolean]> = [
  [`${F}/ft2-pages/OrdersOutboundPage.tsx`, true],
  [`${F}/ft2-pages/OrdersInboundPage.tsx`, true],
  [`${F}/ft2-pages/OrderFlowPage.tsx`, true],
  [`${F}/products/StockWorkspace.tsx`, true],
  [`${F}/ft2-pages/ProductsCatalogPage.tsx`, true],
  [`${F}/ft2-pages/ReturnsOverviewPage.tsx`, true],
  [`${F}/ft2-pages/ReturnsItemsPage.tsx`, true],
  [`${F}/ft2-pages/WmsAnalyticsPage.tsx`, true],
  [`${M}/overview/src/ui/pages/OverviewModuleFT2.tsx`, true],
  [`${M}/problem-center/src/ui/pages/ProblemCenterModuleFT2.tsx`, true],
  [`${M}/floor-planning/src/ui/pages/FloorPlanningModuleFT2.tsx`, true],
  [`${M}/suppliers-portal/src/ui/pages/SuppliersPortalModuleFT2.tsx`, true],
  [`${M}/wms/src/ui/pages/WmsModuleFT2.tsx`, true],
];

describe('UX-COMPLIANCE-01 page frame', () => {
  it('states 40px desktop gutters, a 14px card radius and a 26px title once', () => {
    const src = read('modules/shared/src/ui/pageFrame.ts');
    expect(src).toContain("CARD_RADIUS = '14px'");
    expect(src).toContain("md: '24px 40px'");
    expect(src).toContain('fontSize: 26');
    expect(read('modules/shared/src/ui/tableDensity.ts')).toContain('borderRadius: CARD_RADIUS');
  });

  it.each(PAGES)('%s takes its title from the shared frame, on an h1', (file) => {
    const src = read(file);
    expect(src).toContain("from '@lasyncro/shared/ui/pageFrame'");
    expect(src).toMatch(/component="h1"[\s\S]{0,80}?PAGE_TITLE/);
  });

  // Mobile scroll rule (owner-ratified 2026-12-31): a viewport-height bound belongs to `lg` and wider.
  // The rendered checks are the *.ux-compliance-corrections tests in tests/unit/ui.
  it.each([`${F}/ft2-pages/OrderFlowPage.tsx`, `${M}/floor-planning/src/ui/pages/FloorPlanningModuleFT2.tsx`])(
    '%s bounds its workspace to the window only from lg', (file) => {
      expect(read(file)).not.toMatch(/PAGE_FRAME[^\n]*height: '100%'/);
      expect(read(file)).not.toMatch(/bgcolor: 'var\(--bg\)',\s*height: '100%'/);
    });

  it('states the mobile scroll rule and the usability criteria in the UX authority', () => {
    const workflow = read('docs/agent_directives/engineering_workflow.md');
    expect(workflow).toContain('Mobile scroll rule (owner-ratified 2026-12-31)');
    for (const criterion of ['list visibility', 'unobstructed controls', 'touch targets', 'action accessibility'])
      expect(workflow).toContain(`**${criterion}**`);
    expect(read('docs/agent_directives/product_design_principles.md')).toContain('mobile scroll rule');
    expect(read('docs/playbooks/modules-ux-playbook.md')).toContain('mobile scroll rule');
  });

  it('nothing moves under the pointer in the Ops Console', () => {
    expect(read('apps/frontend/src/components/OpsConsole/OpsConsole.tsx')).not.toContain("translateY(-1px)");
  });

  it('screen-reader-only text is sized in pixels, never 1 (100% in MUI)', () => {
    for (const file of [
      'modules/shared/src/ui/Pulse.tsx',
      `${M}/problem-center/src/ui/pages/ProblemCenterModuleFT2.tsx`,
      `${M}/wms/src/ui/components/ExecutionStageRail.tsx`,
      `${M}/wms/src/ui/pages/PackSessionPage.tsx`,
    ]) expect(read(file)).not.toMatch(/position: 'absolute',[^}]{0,60}width: 1, height: 1,/);
  });
});
