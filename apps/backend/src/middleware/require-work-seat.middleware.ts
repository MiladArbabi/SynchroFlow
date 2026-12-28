import type { NextFunction, Request, Response } from 'express';
import { withTenant } from '@lasyncro/backend-core/db.js';
import {
  assertMayStartWork, continuesOrders, continuesReturn, continuesStow, respondWorkSeatError, type EarlierWork,
} from '../services/billing/workSeat.service.js';

/**
 * PLAN-ACCESS-01 B4 — for operations that start work, or work on something that
 * has no claim of its own. `continues` says which earlier work of the same
 * member makes the operation allowed without a seat.
 *
 * Claims are checked inside their own transaction instead (workSeat.service.ts).
 */
export function requireWorkSeat(continues?: (req: Request) => EarlierWork | undefined) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const shopId = req.user?.shopId, userId = Number(req.user?.userId);
    if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });
    try {
      await withTenant(shopId, (trx) => assertMayStartWork(trx, shopId, userId, continues?.(req)));
      return next();
    } catch (error) {
      if (respondWorkSeatError(res, error)) return res;
      return next(error);
    }
  };
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** An ID that cannot exist continues nothing; the route's own validation answers members who have a seat. */
const when = (ids: unknown[], work: (ids: string[]) => EarlierWork): EarlierWork | undefined =>
  ids.length > 0 && ids.every((id) => typeof id === 'string' && UUID.test(id)) ? work(ids as string[]) : undefined;

export const orderInPath = (req: Request) => when([req.params.orderId], continuesOrders);
export const orderInBody = (req: Request) => when([req.body?.lasyncro_order_id], continuesOrders);
export const ordersInBody = (req: Request) => when(Array.isArray(req.body?.order_ids) ? req.body.order_ids : [], continuesOrders);
export const ordersHandedOver = (req: Request) =>
  when(Array.isArray(req.body?.items) ? req.body.items.map((i: any) => i?.lasyncro_order_id) : [], continuesOrders);
export const returnInPath = (req: Request) => when([req.params.id], ([id]) => continuesReturn(id));
export const stowTaskInPath = (req: Request) => when([req.params.taskId], ([id]) => continuesStow(id));
