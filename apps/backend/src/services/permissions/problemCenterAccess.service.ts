import type { Knex } from 'knex';
import { problemBinError } from '../inventory/problemBinQuarantine.service.js';
import { lockStowDestinationHierarchy } from '../wms/stowDestinationEligibility.service.js';
export async function requireProblemCenterAccess(trx: Knex.Transaction, shopId: number, userId: number, managementOnly = false, lock = true) {
  // Shared membership/grant locks serialize with revocation until commit.
  // lock=false only for READ ONLY previews; every executing path locks.
  const share = <T extends Knex.QueryBuilder>(q: T): T => (lock ? q.forShare() : q) as T;
  const member = await share(trx('shop_memberships').where({ shop_id: shopId, user_id: userId }).whereNull('revoked_at')).first('role');
  if (member && ['owner','admin'].includes(member.role)) return 'management' as const;
  if (!managementOnly && member?.role === 'operator') {
    const grant = await share(trx('problem_center_access_grants').where({ shop_id: shopId, user_id: userId }).whereNull('revoked_at')).first('grant_id');
    if (grant) return 'problem_center' as const;
  }
  throw problemBinError('PROBLEM_CENTER_ACCESS_FORBIDDEN', 403);
}
export async function changeProblemCenterAccess(trx: Knex.Transaction, shopId: number, actorId: number, userId: number, grant: boolean) {
  await lockStowDestinationHierarchy(trx, shopId);
  await requireProblemCenterAccess(trx, shopId, actorId, true);
  const target = await trx('shop_memberships').where({ shop_id: shopId, user_id: userId }).whereNull('revoked_at').forShare().first('role');
  if (!target || target.role !== 'operator') throw problemBinError('PROBLEM_CENTER_TARGET_NOT_OPERATOR', 409);
  const existing = await trx('problem_center_access_grants').where({ shop_id: shopId, user_id: userId }).whereNull('revoked_at').forUpdate().first();
  if (grant && existing) return { user_id: userId, grant_id: existing.grant_id, changed: false };
  if (!grant && !existing) return { user_id: userId, changed: false };
  const row = grant
    ? (await trx('problem_center_access_grants').insert({ shop_id: shopId, user_id: userId, granted_by: actorId }).returning('*'))[0]
    : (await trx('problem_center_access_grants').where({ shop_id: shopId, grant_id: existing.grant_id }).update({ revoked_by: actorId, revoked_at: trx.fn.now() }).returning('*'))[0];
  // The forward trigger writes the canonical audit row atomically; failure aborts the grant/revocation.
  return { user_id: userId, grant_id: row.grant_id, changed: true };
}
