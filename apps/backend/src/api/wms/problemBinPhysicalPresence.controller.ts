import type { Knex } from 'knex';
import type { Request, Response } from 'express';
import { respond } from './problemBinTransaction.js';
import { inspectPresence, presenceError, readPresenceOutcome, writePresence } from '../../services/inventory/problemBinPhysicalPresence.service.js';
import { resolveActiveProblemBin } from '../../services/wms/receiveHeldCustody.service.js';

const unitId = (value: unknown): value is string => typeof value === 'string' && /^LSU-[A-Za-z0-9-]{1,16}$/.test(value);
const uuid = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const scan = (value: unknown): value is string => typeof value === 'string' &&
  value.length > 0 && value.length <= 255 && value === value.trim();

async function requireCurrentMember(trx: Knex.Transaction, shop: number, actor: number, write = false) {
  const members = trx('shop_memberships').where({ shop_id: shop, user_id: actor })
    .whereNull('revoked_at').whereIn('role', ['owner', 'admin', 'operator']);
  if (write) members.forShare();
  if (!await members.first('user_id')) throw presenceError('PROBLEM_BIN_ACCESS_FORBIDDEN', 403);
}

export const httpInspectPhysicalPresence = (req: Request, res: Response) => respond(req, res, async (trx, shop, actor) => {
  await requireCurrentMember(trx, shop, actor);
  if (scan(req.query.bin)) return resolveActiveProblemBin(trx, shop, req.query.bin);
  if (unitId(req.query.unit)) return inspectPresence(trx, shop, req.query.unit);
  throw presenceError('PROBLEM_BIN_INVALID_SCAN', 400);
}, true);

export const httpPhysicalPresenceOutcome = (req: Request, res: Response) => respond(req, res, async (trx, shop, actor) => {
  await requireCurrentMember(trx, shop, actor);
  if (!uuid(req.params.operationId)) throw presenceError('PROBLEM_BIN_INVALID_OPERATION', 400);
  return readPresenceOutcome(trx, shop, actor, req.params.operationId);
}, true);

export const httpWritePhysicalPresence = (req: Request, res: Response) => respond(req, res, async (trx, shop, actor) => {
  await requireCurrentMember(trx, shop, actor, true);
  const { action, operation_id, unit, bin, previous, registration } = req.body ?? {};
  if (!uuid(operation_id) || !unitId(unit)) throw presenceError('PROBLEM_BIN_INVALID_OPERATION', 400);
  if (action === 'register' && scan(bin) && (previous === null || uuid(previous))) {
    return writePresence(trx, shop, actor, { action, operation_id, unit, bin, previous });
  }
  if (action === 'collect' && uuid(registration)) {
    return writePresence(trx, shop, actor, { action, operation_id, unit, registration });
  }
  throw presenceError('PROBLEM_BIN_INVALID_OPERATION', 400);
});
