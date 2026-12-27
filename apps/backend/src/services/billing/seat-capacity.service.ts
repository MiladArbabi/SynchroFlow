import type { Knex } from 'knex';
import { standardLimits, type Tier } from '@lasyncro/commercial-policy';
import { readAccountStanding } from '@lasyncro/backend-core/services/account-standing.service.js';

export interface SeatCapacity {
  tier: Tier;
  current: number;
  baseLimit: number;
  extraSeats: number;
  limit: number;
}

export interface ResolveSeatCapacityOptions {
  /** true is 'update'. */
  lockSubscription?: boolean | 'share' | 'update';
}

export async function resolveSeatCapacity(
  trx: Knex.Transaction,
  shopId: number,
  options: ResolveSeatCapacityOptions = {},
): Promise<SeatCapacity> {
  const standing = await readAccountStanding(trx, shopId, { lock: options.lockSubscription });
  const tier = standing.effectiveTier;
  const baseLimit = standardLimits(tier).seatLimit;

  const extraSeats =
    tier === 'core' || tier === 'growth'
      ? standing.extraSeats
      : 0;

  const activeSeatCount = await trx('shop_memberships')
    .where({ shop_id: shopId })
    .whereNull('revoked_at')
    .whereNot('role', 'owner')
    .count('id as count')
    .first();

  const current = Number(activeSeatCount?.count ?? 0);
  const limit = baseLimit + extraSeats;

  return {
    tier,
    current,
    baseLimit,
    extraSeats,
    limit,
  };
}
