import { lockStowDestinationHierarchy } from '../../services/wms/stowDestinationEligibility.service.js';
import { assertScanActRecoveryRequest, recordScanActNoncommitment } from '../../services/inventory/scanActTerminalNoncommitment.service.js';
import type { Request, Response } from 'express';
import db from '@lasyncro/backend-core/db.js';
import { freeStowEnabled, inspectFreeStow, inspectFreeStowQuantity, moveFreeStow, parseFreeStowBody, freeStowRecordedOutcome } from '../../services/wms/freeStow.service.js';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 255 && v === v.trim() && !/[\u0000-\u001f\u007f]/.test(v);
const lsu = (v: unknown): v is string => typeof v === 'string' && /^LSU-[A-Za-z0-9-]{1,16}$/.test(v);
function failure(res: Response, error: any) {
  if (error.statusCode) return res.status(error.statusCode).json({ error: error.errorCode });
  if (error.code === 'LOCATION_CAPACITY_EXCEEDED' || error.code?.startsWith('STOW_DESTINATION_')) return res.status(409).json({ error: error.code });
  if (['23505', '40001', '40P01', '55P03'].includes(error.code)) return res.status(409).json({ error: 'FREE_STOW_CONFLICT_CHECK_OUTCOME' });
  return res.status(500).json({ error: 'FREE_STOW_UNCONFIRMED_CHECK_OUTCOME' });
}
export async function httpPreviewFreeStow(req: Request, res: Response) {
  const shopId = req.user?.shopId;
  if (!shopId || !req.user?.userId) return res.status(401).json({ error: 'Unauthorized' });
  res.setHeader('Cache-Control', 'no-store');
  if (Object.keys(req.query).length === 0) return res.json({ enabled: freeStowEnabled() });
  if (!freeStowEnabled()) return res.status(409).json({ error: 'FREE_STOW_DISABLED' });
  const { source_scan: source, destination_scan: destination, lasyncro_unit_id: unit, product_scan: product } = req.query;
  if (!text(source) || (destination !== undefined && !text(destination)) || (unit !== undefined && !lsu(unit)) || (product !== undefined && (!text(product) || unit !== undefined)) ||
      Object.keys(req.query).some(k => !['source_scan', 'destination_scan', 'lasyncro_unit_id', 'product_scan'].includes(k))) return res.status(400).json({ error: 'FREE_STOW_INVALID_REQUEST' });
  try {
    const result = await db.transaction(async trx => {
      await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(shopId)]);
      if (typeof product === 'string') {
        const { members, countAnchor, before, enforced, ...preview } = await inspectFreeStowQuantity(trx, shopId, source, destination as string | undefined, product, req.user!.userId);
        return preview;
      }
      return inspectFreeStow(trx, shopId, source, destination as string | undefined, unit as string | undefined);
    });
    return res.json(result);
  } catch (error) { return failure(res, error); }
}
export async function httpMoveFreeStow(req: Request, res: Response) {
  const shopId = req.user?.shopId, actorId = req.user?.userId;
  if (!shopId || !actorId) return res.status(401).json({ error: 'Unauthorized' });
  const input = parseFreeStowBody(req.body);
  if (!input) return res.status(400).json({ error: 'FREE_STOW_INVALID_REQUEST' });
  res.setHeader('Cache-Control', 'no-store');
  try {
    const result = await db.transaction(async trx => {
      await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(shopId)]);
      await trx.raw(`SET LOCAL "synchroflow.projection" = 'true'`);
      return moveFreeStow(trx, shopId, actorId, input);
    });
    return res.json(result);
  } catch (error) { return failure(res, error); }
}
/** Deliberately no paid capability/FT2 gate: same-actor GET-only recovery
 * survives downgrade and lifecycle change; authentication/read permission stay. */
export async function httpFreeStowOutcome(req: Request, res: Response) {
  const shopId = req.user?.shopId, actorId = req.user?.userId;
  if (!shopId || !actorId) return res.status(401).json({ error: 'Unauthorized' });
  const id = String(req.params.operationId);
  if (!uuid.test(id)) return res.status(400).json({ error: 'FREE_STOW_INVALID_OPERATION' });
  res.setHeader('Cache-Control', 'no-store');
  try {
    const row = await db.transaction<{ request: unknown; result: unknown } | undefined>(async trx => {
      await trx.raw('SET TRANSACTION READ ONLY');
      await trx.raw("SELECT set_config('app.current_tenant', ?, true)", [String(shopId)]);
      const found = await trx('free_stow_operations').where({ shop_id: shopId, operator_id: actorId, operation_id: id }).first('request', 'result');
      return found as { request: unknown; result: unknown } | undefined;
    });
    return res.json(row ? freeStowRecordedOutcome(shopId, actorId, row.request, row.result)
      : { status: 'unresolved', operation_identity: id });
  } catch (error) { return failure(res, error); }
}


/** RC1330 — resolve an interrupted Free Stow without moving stock. */
export async function httpResolveFreeStowOutcome(
  req: Request,
  res: Response
) {
  const shopId = req.user?.shopId;
  const actorId = req.user?.userId;

  if (!shopId || !actorId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const id = String(req.params.operationId);
  const body = parseFreeStowBody(req.body);

  if (!uuid.test(id) || !body || body.operation_id !== id) {
    return res.status(400).json({
      error: 'INVALID_RECOVERY_REQUEST'
    });
  }

  res.setHeader('Cache-Control', 'no-store');

  try {
    const result = await db.transaction(async trx => {
      await trx.raw(
        "SELECT set_config('app.current_tenant', ?, true)",
        [String(shopId)]
      );

      await lockStowDestinationHierarchy(trx, shopId);

      const member = await trx('shop_memberships')
        .where({ shop_id: shopId, user_id: actorId })
        .whereNull('revoked_at')
        .forShare()
        .first('role');

      if (!member ||
          !['owner', 'admin', 'operator'].includes(member.role)) {
        throw Object.assign(new Error('RECOVERY_FORBIDDEN'), {
          statusCode: 403,
          errorCode: 'RECOVERY_FORBIDDEN'
        });
      }

      const recorded = await trx('free_stow_operations')
        .where({
          shop_id: shopId,
          operator_id: actorId,
          operation_id: id
        })
        .first('request', 'result');

      if (recorded) {
        assertScanActRecoveryRequest(recorded.request, body);

        return freeStowRecordedOutcome(
          shopId, actorId, recorded.request, recorded.result
        );
      }

      await recordScanActNoncommitment(
        trx, shopId, actorId, 'free-stow', id, body
      );

      return {
        status: 'not_committed',
        operation_identity: id,
        shop_id: shopId,
        operator_id: actorId,
        request: body
      };
    });

    return res.json(result);
  } catch (error) {
    return failure(res, error);
  }
}
