// PLAN-ACCESS-01 Packages A and A2 (owner-ratified 2026-12-26) — plan access to Floor Planning and plan claims.
import fs from 'fs';
import path from 'path';
import {
  CAPABILITY_REQUIREMENTS, evaluateAccess, standardContextForTier, TIERS,
  type CapabilityId, type Tier,
} from '@lasyncro/commercial-policy';

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8');
const allowed = (id: string, tier: Tier) => {
  const requirement = CAPABILITY_REQUIREMENTS[id as CapabilityId];
  if (!requirement) throw new Error(`no canonical capability ${id}`);
  return evaluateAccess(requirement, standardContextForTier(tier)).allowed;
};

describe('PLAN-ACCESS-01 — canonical plan matrix', () => {
  it.each([
    ['warehouse.floor_map', [true, true, true, true]],
    ['warehouse.floor_planning', [true, true, true, true]],
    ['warehouse.floor_advanced', [false, true, true, true]],
    ['warehouse.live_map', [false, false, true, true]],
    ['overview.live_map', [false, false, true, true]],
    ['inventory.live_map', [false, false, true, true]],
    ['orders.live_map', [false, false, true, true]],
    // B3
    ['purchasing.core', [true, true, true, true]],
    ['purchasing.sourcing', [false, false, true, true]],
    ['returns.intake', [true, true, true, true]],
    ['returns.core', [false, true, true, true]],
    ['returns.analysis', [false, false, true, true]],
    ['warehouse.analytics', [false, true, true, true]],
    ['demand.forecasting', [false, false, true, true]],
    ['exports.core', [false, true, true, true]],
  ])('%s on Basic, Core, Growth, Scale', (id, expected) => {
    expect(TIERS.map((tier) => allowed(id, tier))).toEqual(expected);
  });

  it('a denied plan is told the plan that has the capability', () => {
    const deny = (id: string, tier: Tier) =>
      evaluateAccess(CAPABILITY_REQUIREMENTS[id as CapabilityId], standardContextForTier(tier));
    expect(deny('warehouse.floor_advanced', 'starter')).toMatchObject({ reason: 'TIER_TOO_LOW', requiredTier: 'core' });
    expect(deny('warehouse.live_map', 'core')).toMatchObject({ reason: 'TIER_TOO_LOW', requiredTier: 'growth' });
  });
});

describe('PLAN-ACCESS-01 — server routes', () => {
  const routes = read('apps/backend/src/api/floor-planning/floor-planning.routes.ts');
  const blocks = [...routes.matchAll(/router\.(get|post|patch|delete)\(\s*'([^']+)',([\s\S]*?)\n\);/g)]
    .map(([, method, route, body]) => ({
      key: `${method} ${route}`, method,
      capability: /requireCapability\('([^']+)'\)/.exec(body)?.[1], action: /requireAction\('([^']+)'\)/.exec(body)?.[1],
    }));

  it('every write needs a Floor Planning capability and its role; only the group tools and bin history are advanced', () => {
    expect(blocks.length).toBeGreaterThan(15);
    expect(blocks.filter((b) => b.capability === 'warehouse.floor_map').map((b) => b.key)).toEqual(['get /grid']);
    const advanced = ['post /zones/duplicate', 'delete /zones', 'patch /zones/positions', 'patch /zones/layout-group', 'patch /zones/active', 'get /bin/:locationCode/log'];
    expect(blocks.filter((b) => b.capability === 'warehouse.floor_advanced').map((b) => b.key).sort()).toEqual([...advanced].sort());
    for (const block of blocks.filter((b) => b.method !== 'get')) {
      expect(block).toMatchObject({
        capability: advanced.includes(block.key) ? 'warehouse.floor_advanced' : 'warehouse.floor_planning', action: 'floor-planning:write',
      });
    }
  });

  it('bin stock is foundational; pick and reorder indicators are premium', () => {
    const of = (key: string) => blocks.find((b) => b.key === key)?.capability;
    expect(of('get /grid/occupancy')).toBe('warehouse.floor_planning');
    expect(of('get /bin/:locationCode/stats')).toBe('warehouse.live_map');
  });

  it('no private Growth check is left behind the canonical entitlement', () => {
    const controller = read('apps/backend/src/api/floor-planning/floor-planning.controller.ts');
    expect(controller).not.toMatch(/meetsTier|TIER_INSUFFICIENT_FIELD|GROWTH_SPATIAL_FIELDS/);
  });
});

describe('PLAN-ACCESS-01 B3 — supporting workflow routes', () => {
  const gate = (file: string, method: string, route: string) => {
    const src = read(file);
    const start = src.search(new RegExp(`router\\.${method}\\(\\s*'${route.replace(/[/:]/g, '\\$&')}'`));
    expect({ route, found: start >= 0 }).toEqual({ route, found: true });
    const block = src.slice(start, start + src.slice(start).indexOf(');\n'));
    return [/requireCapability\('([^']+)'\)/.exec(block)?.[1], /requireAction\('([^']+)'\)/.exec(block)?.[1]];
  };
  const WMS = 'apps/backend/src/api/wms/wms.routes.ts';
  const RETURNS = 'apps/backend/src/api/returns/returns.routes.ts';

  it.each([
    [WMS, 'get', '/sender-addresses', 'warehouse.operations', 'wms:read'],
    [WMS, 'post', '/sender-addresses', 'warehouse.operations', 'wms:batch:release'],
    [WMS, 'patch', '/sender-addresses/:id', 'warehouse.operations', 'wms:batch:release'],
    [WMS, 'delete', '/sender-addresses/:id', 'warehouse.operations', 'wms:batch:release'],
    [WMS, 'put', '/carrier-webhook-tokens', 'warehouse.operations', 'wms:batch:release'],
    [WMS, 'patch', '/carrier-settings/:carrierCode/webhook-secret', 'warehouse.operations', 'wms:batch:release'],
    [WMS, 'get', '/problem-center/pick-exceptions', 'warehouse.operations', undefined],
    [RETURNS, 'get', '/items', 'returns.intake', 'returns:read'],
    [RETURNS, 'patch', '/items/:id/decision', 'returns.intake', 'returns:decision:write'],
    [RETURNS, 'get', '/', 'returns.core', 'returns:read'],
    [RETURNS, 'patch', '/settings', 'returns.core', 'returns:decision:write'],
  ])('%s %s %s needs %s and keeps its role check', (file, method, route, capability, action) => {
    expect(gate(file, method, route)).toEqual([capability, action]);
  });

  it('no Warehouse route compares plans itself', () => {
    expect(read(WMS)).not.toMatch(/requireTier\(/);
  });
});

describe('PLAN-ACCESS-01 — merchant-facing plan claims', () => {
  const marketing = ['apps/marketing/app', 'apps/marketing/components', 'apps/marketing/content'];
  const walk = (dir: string): string[] => fs.readdirSync(path.resolve(__dirname, '../..', dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.(tsx?|mdx)$/.test(e.name) ? [`${dir}/${e.name}`] : []));

  it('the free plan is called Basic everywhere a merchant reads it', () => {
    const files = [...marketing.flatMap(walk),
      'apps/backend/src/services/email/email.service.ts',
      'apps/frontend/src/components/UpgradePrompt.tsx',
      'apps/frontend/src/pages/account-settings/BillingSettings.tsx'];
    const stale = files.filter((file) => read(file).split('\n')
      .some((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && /\bStarter\b/.test(line)));
    expect(stale).toEqual([]);
  });

  it('no plan claims more than one warehouse', () => {
    for (const file of ['apps/marketing/components/pricing/PricingPlans.tsx',
      'apps/frontend/src/pages/account-settings/BillingSettings.tsx', 'apps/marketing/app/faq/page.tsx']) {
      expect(read(file)).not.toMatch(/\b(3|10|three|ten) (warehouse )?locations\b|includes three|includes ten|orders, locations/i);
    }
  });

  // B6: replaces "Floor Planning from Core" (Package A), which the final contract retired.
  it.each(['apps/marketing/components/pricing/PricingPlans.tsx', 'apps/frontend/src/pages/account-settings/BillingSettings.tsx'])(
    '%s offers warehouse work and floor plans on Basic, group tools from Core and the live map from Growth', (file) => {
      const source = read(file);
      const at = (text: string) => { const i = source.indexOf(text); expect(i).toBeGreaterThan(-1); return i; };
      const core = source.slice(at('Everything in Basic'), at('Everything in Core'));
      const growth = source.slice(at('Everything in Core'), at('Everything in Growth'));
      const basic = source.slice(0, at('Everything in Basic'));
      for (const claim of [/floor plan/i, /pick, pack|picking, packing/i, /returns/i, /purchase orders/i]) expect(basic).toMatch(claim);
      expect(core).toMatch(/Multiply/);
      expect(core).not.toMatch(/'Floor planning|barcode scanning/i);
      expect(growth).toMatch(/live (warehouse )?maps?/i);
      expect(core).not.toMatch(/live (warehouse )?maps?/i);
    });

  it('pricing and Help state the 50 orders of Basic', () => {
    expect(read('apps/marketing/components/pricing/PricingPlans.tsx')).toMatch(/50 orders per month/);
    // Basic counts at release, paid plans at packing. One rule for both would be wrong.
    const pricing = read('apps/marketing/components/pricing/PricingPlans.tsx').replace(/\s+/g, ' ');
    expect(pricing).toContain('On Basic, an order uses one of your 50 places when it is released for picking');
    expect(pricing).toContain('On paid plans, an order counts when packing is complete');
    expect(read('apps/marketing/app/faq/page.tsx')).not.toContain('availability depending on your plan');
    expect(read('modules/wms/src/ui/components/FreeScanModeDialog.tsx')).not.toMatch(/Core (plan )?required/);
    expect(read('apps/marketing/content/help/billing/manage-plan-usage-and-payments.mdx')).toMatch(/50 orders/);
  });

  it('Help no longer places Floor Planning or locations on Core, or offers a Stripe purchase', () => {
    const help = ['warehouse/use-floor-planning', 'warehouse/create-and-manage-locations', 'billing/manage-plan-usage-and-payments', 'users/manage-team-members-and-seats']
      .map((f) => read(`apps/marketing/content/help/${f}.mdx`)).join('\n');
    expect(help).not.toMatch(/included from the \*\*Core\*\*|requires the \*\*Core\*\*|cannot change it or see stock/);
    expect(help).not.toMatch(/start checkout|new Stripe purchases|extra-seat flow/i);
    expect(help).toMatch(/Choose seats/);
  });

  it('trial emails say what Basic includes, that nothing is charged, and never that warehouse work stops', () => {
    const emails = read('apps/backend/src/services/email/email.service.ts');
    const trial = emails.slice(emails.indexOf('export async function sendTrialReminderEmail'), emails.indexOf('export interface SendSyncAcknowledgementParams'));
    expect(trial.match(/50 orders a month/g)).toHaveLength(2);
    expect(trial).toMatch(/not charged unless you choose a plan/);
    expect(trial).not.toMatch(/continue warehouse work|can still view a floor map|Upgrade to Growth/);
  });
});
