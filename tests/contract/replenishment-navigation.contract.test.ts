/** @jest-environment jsdom */
// GH-1208 / INV-04B T27 — ratified destinations; no code produces a retired address.
import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import { INVENTORY_MODULE_TABS } from '../../apps/frontend/src/pages/ft2-pages/inventoryModuleTabs';
import { ALERT_ROUTE_MAP } from '../../apps/frontend/src/pages/alerts/alertDeepLink';
import { bootstrapNavGroups } from '../../apps/frontend/src/runtime/navBootstrap';
import { _resetNav } from '../../apps/frontend/src/runtime/registerNav';
import { resolveNavigation } from '../../apps/frontend/src/runtime/resolveNavigation';
import { modulesForTier, flagsForTier } from '@lasyncro/commercial-policy';

function source(relative: string) {
  const file = path.resolve(__dirname, '../..', relative);
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
}

const root = path.resolve(__dirname, '../..');
const RETIRED = /^\/(?:demand|inventory\/(?:replenishment|intelligence|data-quality)|suppliers-portal\/sourcing)(?:[/?#]|$)/;

/** String literals and template heads that name a retired screen address, per file. Comments do not count. */
function retiredAddresses(relative: string): string[] {
  const found: string[] = [];
  function visit(node: ts.Node) {
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node)) && RETIRED.test(node.text)) {
      found.push(node.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source(relative));
  return found;
}

function sources(relative: string): string[] {
  return fs.readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap((entry) => {
    const file = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) return ['node_modules', 'dist'].includes(entry.name) ? [] : sources(file);
    return /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

describe('INV-04B T27 — navigation', () => {
  it('Inventory is Stock and Items', () => {
    expect(INVENTORY_MODULE_TABS.map(({ label, path }) => ({ label, path }))).toEqual([
      { label: 'Stock', path: '/inventory' },
      { label: 'Items', path: '/inventory/items' },
    ]);
  });

  it.each(['starter', 'core', 'growth', 'scale'] as const)('%s: the menu has the same four items, none locked', (tier) => {
    _resetNav(); bootstrapNavGroups();
    const navigation = resolveNavigation({
      entitlements: { modules: new Set(modulesForTier(tier)), flags: new Set(flagsForTier(tier)) },
      lifecyclePhase: 'FT2_READY', currentTier: tier, userRole: 'owner',
    });
    const items = navigation.groups.flatMap(group => group.items);
    const children = (id: string) => items.find(item => item.id === id)?.children?.map(({ title, path, disabled }) => [title, path, Boolean(disabled)]);
    expect(children('inventory')).toEqual([['Stock', '/inventory', false], ['Items', '/inventory/items', false]]);
    expect(children('purchasing')).toEqual([['Purchase orders', '/suppliers-portal', false], ['Suppliers', '/suppliers-portal/suppliers', false]]);
  });

  it('alerts open Stock, a page every plan has', () => {
    expect(ALERT_ROUTE_MAP.low_stock_reorder.route).toBe('/inventory?view=low');
    expect(ALERT_ROUTE_MAP.stockout_risk.route).toBe('/inventory');
    expect(ALERT_ROUTE_MAP.reorder_warning.route).toBe('/inventory');
  });

  it('Aha and Morning Brief keep their critical intent', () => {
    for (const file of ['apps/backend/src/api/aha/aha.controller.ts', 'apps/backend/src/services/overview-ft2/overviewMorningBrief.resolver.ts']) {
      expect(source(file).text.split("'/inventory?view=reorder&filter=critical'")).toHaveLength(2);
    }
  });

  it('only the redirects name a retired address', () => {
    const files = [...sources('apps/frontend/src'), ...sources('apps/backend/src'), ...sources('apps/mobile/src'),
      ...fs.readdirSync(path.join(root, 'modules')).filter(name => fs.existsSync(path.join(root, 'modules', name, 'src'))).flatMap(name => sources(`modules/${name}/src`))];
    expect(files.length).toBeGreaterThan(500);
    const named = files.flatMap(file => retiredAddresses(file).map(address => `${file}: ${address}`));
    expect(named).toEqual([
      '/inventory/replenishment', '/suppliers-portal/sourcing', '/demand/*',
    ].map(address => `apps/frontend/src/lifecycle/LifecycleRouteHost.tsx: ${address}`));
  });
});
