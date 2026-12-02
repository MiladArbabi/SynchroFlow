import fs from 'fs';
import path from 'path';
import { CAPABILITY_REQUIREMENTS, evaluateAccess, modulesForTier, flagsForTier } from '@lasyncro/commercial-policy';
const read = (p: string) => fs.readFileSync(path.resolve(__dirname, '../..', p), 'utf8');
test('Starter Free Scan is narrow and does not lower Operations', () => {
  const context = { tier: 'starter' as const, modules: new Set(modulesForTier('starter')), flags: new Set(flagsForTier('starter')) };
  expect(evaluateAccess((CAPABILITY_REQUIREMENTS as any)['warehouse.free_scan'], context).allowed).toBe(true);
  expect(evaluateAccess(CAPABILITY_REQUIREMENTS['warehouse.operations'], context).allowed).toBe(false);
});
test('reconciliation retains inventory/action authority and adds Operations commercial authority', () => {
 const src = read('apps/backend/src/api/wms/wms.routes.ts');
 const chunks = src.split(/router\.(?:get|post|patch|put|delete)\(/).filter(x => /^\s*['"]\/(?:recount-tasks|opening-inventory)/.test(x));
 expect(chunks.length).toBeGreaterThan(15);
 for (const chunk of chunks) {
  expect(chunk).toContain("requireCapability('inventory.core')");
  expect(chunk).toContain("requireCapability('warehouse.operations')");
  expect(chunk).toContain('requireAction(');
 }
});

test('Free Scan is a registered narrow capability',()=>{expect(CAPABILITY_REQUIREMENTS).toHaveProperty(['warehouse.free_scan'],{moduleId:'products'});});
