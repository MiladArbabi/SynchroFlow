import fs from 'fs';
import path from 'path';
import { CAPABILITY_REQUIREMENTS, evaluateAccess, modulesForTier, flagsForTier } from '@lasyncro/commercial-policy';
const read = (p: string) => fs.readFileSync(path.resolve(__dirname, '../..', p), 'utf8');
test('Starter has Free Scan, and Operations for its monthly orders (PLAN-ACCESS-01 B2)', () => {
  const context = { tier: 'starter' as const, modules: new Set(modulesForTier('starter')), flags: new Set(flagsForTier('starter')) };
  expect(evaluateAccess((CAPABILITY_REQUIREMENTS as any)['warehouse.free_scan'], context).allowed).toBe(true);
  expect(evaluateAccess(CAPABILITY_REQUIREMENTS['warehouse.operations'], context).allowed).toBe(true);
  expect(evaluateAccess(CAPABILITY_REQUIREMENTS['warehouse.analytics'], context).allowed).toBe(false);
});
test('reconciliation retains inventory/action authority and adds Operations commercial authority', () => {
 const src = read('apps/backend/src/api/wms/wms.routes.ts');
 const RECOVERY = /^\s*['"]\/recount-tasks\/:taskId\/operations\/:operationId/;
 const chunks = src.split(/router\.(?:get|post|patch|put|delete)\(/)
  .filter(x => /^\s*['"]\/(?:recount-tasks|opening-inventory)/.test(x))
  .filter(x => !RECOVERY.test(x));
 expect(chunks.length).toBeGreaterThan(15);
 for (const chunk of chunks) {
  expect(chunk).toContain("requireCapability('inventory.core')");
  expect(chunk).toContain("requireCapability('warehouse.operations')");
  expect(chunk).toContain('requireAction(');
 }
});

// Same-actor recovery evidence survives entitlement/action changes by design:
// exactly two authenticated routes, no commercial or RBAC gate, bound to the
// recovery handlers. The service enforces active membership and actor scope.
test('recount recovery is exactly two authenticated, actor-scoped evidence routes', () => {
 const src = read('apps/backend/src/api/wms/wms.routes.ts');
 const lines = src.split('\n').filter(l => /router\.(?:get|post|patch|put|delete)\(\s*['"]\/recount-tasks\/:taskId\/operations\/:operationId/.test(l));
 expect(lines.map(l => l.trim())).toEqual([
  "router.get('/recount-tasks/:taskId/operations/:operationId', authenticateToken, httpRecountOperationOutcome);",
  "router.post('/recount-tasks/:taskId/operations/:operationId/resolve', authenticateToken, httpResolveRecountOperation);",
 ]);
 const service = read('apps/backend/src/services/wms/recountOperationRecovery.service.ts');
 const resolve = service.slice(service.indexOf('export async function resolveRecountOperation'));
 const body = resolve.slice(0, resolve.indexOf('\n}\n') + 2);
 // Actor-scoped: task lock, active membership, the actor's own prior evidence.
 expect(body).toMatch(/lockTask\(trx, shopId, req\.task_id, req\.action\)/);
 expect(body).toMatch(/membership\(trx, shopId, actorId, true\)/);
 expect(body).toMatch(/evidence\(trx, shopId, actorId, req\.operation_id\)/);
 // Read-only for counts: the only write is the terminal non-commitment record.
 expect(body).toMatch(/recordScanActNoncommitment\(trx, shopId, actorId, 'recount'/);
 expect(body).not.toMatch(/\.(?:insert|update|del|delete)\(/);
 expect(body).not.toMatch(/inventory_recount_(?:lines|findings|tasks)'\)\s*\.(?:insert|update)/);
 // The outcome read is membership-checked, actor-scoped and writes nothing.
 const readFrom = service.slice(service.indexOf('export async function readRecountOperationOutcome'));
 const readBody = readFrom.slice(0, readFrom.indexOf('\n}\n') + 2);
 expect(readBody).toMatch(/membership\(trx, shopId, actorId, false\)/);
 expect(readBody).toMatch(/evidence\(trx, shopId, actorId, /);
 expect(readBody).not.toMatch(/\.(?:insert|update|del|delete)\(|record[A-Z]\w*\(/);
 // Both handlers take the actor and tenant only from the authenticated user.
 const controller = read('apps/backend/src/api/wms/inventoryRecount.controller.ts');
 for (const handler of ['httpRecountOperationOutcome', 'httpResolveRecountOperation']) {
  const at = controller.indexOf(`export async function ${handler}(`);
  expect(at).toBeGreaterThan(-1);
  expect(controller.slice(at, at + 200)).toMatch(/const shopId = req\.user\?\.shopId, actorId = req\.user\?\.userId;/);
 }
});

test('Free Scan is a registered narrow capability',()=>{expect(CAPABILITY_REQUIREMENTS).toHaveProperty(['warehouse.free_scan'],{moduleId:'products'});});
