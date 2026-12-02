import type { Knex } from 'knex';
import { requireProblemCenterAccess } from '../permissions/problemCenterAccess.service.js';

/** Accounting authority reuses the canonical Problem Center policy. */
export async function requirePickResidualAuthority(
  trx: Knex.Transaction,
  shopId: number,
  actorId: number
): Promise<'management' | 'problem_center'> {
  return requireProblemCenterAccess(trx, shopId, actorId, true);
}
