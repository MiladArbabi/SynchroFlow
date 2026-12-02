import type { Knex } from 'knex';
import { isDeepStrictEqual } from 'node:util';

export type ScanActOperationKind =
  | 'recount'
  | 'free-stow'
  | 'problem-bin-quarantine'
  | 'problem-bin-registration'
  | 'problem-bin-registration-settlement'
  | 'problem-bin-legacy-settlement';

const TABLE = 'scan_act_terminal_noncommitments';

function failure(errorCode: string): never {
  throw Object.assign(new Error(errorCode), {
    errorCode,
    statusCode: 409
  });
}

function scope(
  shopId: number,
  actorId: number,
  kind: ScanActOperationKind,
  operationId: string
) {
  return {
    shop_id: shopId,
    operator_id: actorId,
    operation_kind: kind,
    operation_id: operationId
  };
}

export function assertScanActRecoveryRequest(
  recorded: unknown,
  supplied: unknown
): void {
  if (!isDeepStrictEqual(recorded, supplied)) {
    failure('SCAN_ACT_RECOVERY_REQUEST_MISMATCH');
  }
}

/**
 * Caller must hold the existing shop hierarchy transaction lock.
 * Admission and terminal closure share that same lock.
 */
export async function assertScanActOperationOpen(
  trx: Knex.Transaction,
  shopId: number,
  actorId: number,
  kind: ScanActOperationKind,
  operationId: string
): Promise<void> {
  const closed = await trx(TABLE)
    .where(scope(shopId, actorId, kind, operationId))
    .first('operation_id');

  if (closed) failure('SCAN_ACT_OPERATION_CLOSED');
}

/**
 * Caller must hold the hierarchy lock and establish absence of
 * a committed receipt belonging to this actor and operation.
 */
export async function recordScanActNoncommitment(
  trx: Knex.Transaction,
  shopId: number,
  actorId: number,
  kind: ScanActOperationKind,
  operationId: string,
  request: object
): Promise<void> {
  const identity = scope(shopId, actorId, kind, operationId);

  const prior = await trx(TABLE)
    .where(identity)
    .first('request');

  if (prior) {
    assertScanActRecoveryRequest(prior.request, request);
    return;
  }

  await trx(TABLE).insert({
    ...identity,
    request: JSON.stringify(request)
  });
}
