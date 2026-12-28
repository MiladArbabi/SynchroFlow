/**
 * D3-B — Order Pool and release share ONE deterministic canonical ranking.
 *
 * GET /wms/order-pool (httpGetOrderPool) and releaseBatch's eligibleOrders
 * query are the two backend ranking authorities. Explicit release inherits
 * eligibleOrders' order (D3-A), so both must end with the same stable key:
 *
 *   is_priority_flagged DESC > SLA rank DESC > order_created_at ASC
 *   > lasyncro_order_id ASC
 *
 * The UUID key is a deterministic final tie-break only — it never changes
 * business priority. Without it, two otherwise-equivalent orders with the
 * same order_created_at have an unspecified relative order, so pool and
 * release can disagree about who wins batch capacity.
 *
 * Source contract rather than a DB test: PostgreSQL's order for equal sort
 * keys is accidental, so a runtime test could pass by luck.
 */
import fs from 'fs';
import path from 'path';

const WMS_CONTROLLER = 'apps/backend/src/api/wms/wms.controller.ts';
const SHARED_RULE = 'apps/backend/src/services/orders/orderPoolEligibility.ts';
const RECOVERY = 'apps/backend/src/services/wms/blockedOrderRecovery.service.ts';
const PICK_BATCH_SERVICE = 'apps/backend/src/services/wms/pickBatch.service.ts';

const CANONICAL_RANKING = [
  'ofs.is_priority_flagged DESC',
  '${rank} DESC',
  'o.order_created_at ASC',
  'o.lasyncro_order_id ASC',
];

function read(relative: string): string {
  return fs.readFileSync(path.resolve(__dirname, '../..', relative), 'utf8');
}

/** Source of one exported declaration, up to the next top-level export. */
function exportedBody(relative: string, declaration: string): string {
  const src = read(relative);
  const start = src.indexOf(declaration);
  if (start < 0) throw new Error(`${declaration} not found in ${relative}`);
  const next = src.indexOf('\nexport ', start + declaration.length);
  return src.slice(start, next < 0 ? undefined : next);
}

/** Every ranking on the priority flag that a body still writes by itself. */
const ownRankings = (body: string) => body.match(/is_priority_flagged\s+DESC/g) ?? [];
const usesSharedRule = (body: string) => body.match(/\.orderByRaw\(orderPoolRankingSql\(/g) ?? [];

describe('D3-B — canonical Order Pool / release ranking ends with a stable tie-break', () => {
  it('the shared rule ranks priority > SLA > oldest > lasyncro_order_id', () => {
    const body = exportedBody(SHARED_RULE, 'export function orderPoolRankingSql');
    const clause = /return `([^`]*)`/.exec(body)?.[1] ?? '';
    expect(clause.split(',').map((key) => key.trim())).toEqual(CANONICAL_RANKING);
  });

  it.each([
    ['A — Order Pool', WMS_CONTROLLER, 'export const httpGetOrderPool'],
    ['B — releaseBatch', PICK_BATCH_SERVICE, 'export async function releaseBatch'],
    ['C — blocked-order recovery', RECOVERY, 'async function readPool('],
  ])('%s uses the shared rule and no ranking of its own', (_name, file, declaration) => {
    const body = exportedBody(file, declaration);
    expect(usesSharedRule(body)).toHaveLength(1);
    expect(ownRankings(body)).toHaveLength(0);
  });
});
