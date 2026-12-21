// apps/backend/src/api/operators/operators.controller.ts
import { Request, Response } from 'express';
import db from '@lasyncro/backend-core/db.js';
import { isActionAllowed } from '../../services/permissions/permissionCache.service.js';

/**
 * OPERATOR AVAILABILITY API (PP10-03)
 * ------------------------------------
 * Operators mark days available/unavailable on mobile calendar.
 * Owner reads team availability to assign tasks.
 *
 * GET  /api/v1/operators/availability?week=YYYY-MM-DD  — fetch week for current user
 * POST /api/v1/operators/availability                  — upsert a day
 * GET  /api/v1/operators/team-availability?week=...    — owner sees full team (owner/admin only)
 */

// ─────────────────────────────────────────
// GET /api/v1/operators/availability
// ─────────────────────────────────────────
export const httpGetMyAvailability = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const week = req.query.week as string | undefined;
  if (!week || !/^\d{4}-\d{2}-\d{2}$/.test(week)) {
    return res.status(400).json({ error: 'week param required in YYYY-MM-DD format (start of week)' });
  }

  const weekStart = new Date(week);
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 6);

  const rows = await db.transaction(async (trx) => {
    await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
    return trx('operator_availability')
      .where({ shop_id: shopId, user_id: userId })
      .whereBetween('date', [week, weekEnd.toISOString().split('T')[0]])
      .select('id', 'date', 'is_available', 'notes');
  });

  return res.json({ availability: rows });
};

// ─────────────────────────────────────────
// POST /api/v1/operators/availability
// ─────────────────────────────────────────
export const httpUpsertAvailability = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const userId = req.user?.userId;
  if (!shopId || !userId) return res.status(401).json({ error: 'Unauthorized' });

  const { date, is_available, notes } = req.body;

  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ error: 'date required in YYYY-MM-DD format' });
  }
  if (typeof is_available !== 'boolean') {
    return res.status(400).json({ error: 'is_available must be a boolean' });
  }

  const row = await db.transaction(async (trx) => {
    await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
    const [result] = await trx('operator_availability')
      .insert({
        shop_id: shopId,
        user_id: userId,
        date,
        is_available,
        notes: notes ?? null,
      })
      .onConflict(['shop_id', 'user_id', 'date'])
      .merge({ is_available, notes: notes ?? null, updated_at: trx.fn.now() })
      .returning(['id', 'date', 'is_available', 'notes']);
    return result;
  });

  console.info('[OPERATOR_AVAILABILITY_UPSERTED]', { shopId, userId, date, is_available });
  return res.json({ availability: row });
};

// ─────────────────────────────────────────
// GET /api/v1/operators/team-availability
// ─────────────────────────────────────────
export const httpGetTeamAvailability = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  const week = req.query.week as string | undefined;
  if (!week || !/^\d{4}-\d{2}-\d{2}$/.test(week)) {
    return res.status(400).json({ error: 'week param required in YYYY-MM-DD format' });
  }

  const weekEnd = new Date(week);
  weekEnd.setDate(weekEnd.getDate() + 6);

  const rows = await db.transaction(async (trx) => {
    await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
    return trx('operator_availability as oa')
      .join('users as u', 'u.id', 'oa.user_id')
      .leftJoin('shop_founder_identity as founder', function () {
        this.on('founder.shop_id', '=', 'oa.shop_id').andOn('founder.founder_user_id', '=', 'u.id');
      })
      .where('oa.shop_id', shopId)
      .whereBetween('oa.date', [week, weekEnd.toISOString().split('T')[0]])
      .select(
        'oa.date',
        'oa.is_available',
        'oa.notes',
        'u.id as user_id',
        trx.raw("CASE WHEN founder.founder_user_id IS NOT NULL THEN COALESCE(NULLIF(TRIM(CONCAT_WS(' ', founder.display_first_name, founder.display_last_name)), ''), 'Account') ELSE CONCAT(u.first_name, ' ', u.last_name) END as operator_name"),
      )
      .orderBy('oa.date')
      .orderBy('u.first_name');
  });

  return res.json({ team_availability: rows });
};

// ─────────────────────────────────────────
// GET /api/v1/operators/team
// ─────────────────────────────────────────
export const httpGetTeamOperators = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const operators = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      return trx('shop_memberships as sm')
        .join('users as u', 'u.id', 'sm.user_id')
        .leftJoin('shop_founder_identity as founder', function () {
          this.on('founder.shop_id', '=', 'sm.shop_id').andOn('founder.founder_user_id', '=', 'u.id');
        })
        .where('sm.shop_id', shopId)
        .whereNull('sm.revoked_at')
        .whereIn('sm.role', ['operator', 'admin', 'owner'])
        .select(
          'u.id as user_id',
          trx.raw('CASE WHEN founder.founder_user_id IS NOT NULL THEN founder.display_first_name ELSE u.first_name END AS first_name'),
          trx.raw('CASE WHEN founder.founder_user_id IS NOT NULL THEN founder.display_last_name ELSE u.last_name END AS last_name'),
          'sm.role',
        )
        .orderBy('sm.role')
        .orderBy('u.first_name');
    });

    return res.json({ operators });
  } catch (err: any) {
    console.error('[TEAM_OPERATORS_LIST_FAILED]', {
      shopId,
      error: err.message,
    });

    return res.status(500).json({
      error: 'Failed to fetch team operators',
    });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/operators/recount-assignees
// ─────────────────────────────────────────
export const httpGetRecountAssignableOperators = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const dispatcherUserId = req.user?.userId;
  if (!shopId || !dispatcherUserId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const members = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      return trx('shop_memberships as sm')
        .join('users as u', 'u.id', 'sm.user_id')
        .leftJoin('shop_founder_identity as founder', function () {
          this.on('founder.shop_id', '=', 'sm.shop_id').andOn('founder.founder_user_id', '=', 'u.id');
        })
        .where('sm.shop_id', shopId)
        .whereNull('sm.revoked_at')
        .whereIn('sm.role', ['operator', 'admin', 'owner'])
        .select(
          'u.id as user_id',
          trx.raw('CASE WHEN founder.founder_user_id IS NOT NULL THEN founder.display_first_name ELSE u.first_name END AS first_name'),
          trx.raw('CASE WHEN founder.founder_user_id IS NOT NULL THEN founder.display_last_name ELSE u.last_name END AS last_name'),
          'sm.role',
        )
        .orderBy('sm.role')
        .orderBy('u.first_name');
    });

    // Initial Opening Inventory follows the same explicit-dispatch model as
    // Receive: the acting dispatcher may assign to themselves ("Me") or to a
    // warehouse operator. Other owners/admins are not generic floor targets.
    const dispatchTargets = members.filter(
      (member: { user_id: number; role: string }) =>
        member.role === 'operator' ||
        member.user_id === dispatcherUserId
    );

    // Discovery must agree with the authoritative start/reassignment boundary:
    // only expose roles that may actually record recount work for this shop.
    const roles = [
      ...new Set(
        dispatchTargets.map(
          (member: { role: string }) => member.role
        )
      ),
    ];

    const eligibilityEntries = await Promise.all(
      roles.map(async (role) => [
        role,
        await isActionAllowed(shopId, 'wms:recount:count', role),
      ] as const)
    );

    const eligibleByRole = new Map(eligibilityEntries);

    const operators = dispatchTargets.filter(
      (member: { role: string }) =>
        eligibleByRole.get(member.role) === true
    );

    return res.json({ operators });
  } catch (err: any) {
    console.error('[RECOUNT_ASSIGNEES_LIST_FAILED]', {
      shopId,
      error: err.message,
    });

    return res.status(500).json({
      error: 'Failed to fetch recount assignees',
    });
  }
};

// ─────────────────────────────────────────
// GET /api/v1/operators/receive-assignees
// ─────────────────────────────────────────
export const httpGetReceiveAssignableOperators = async (req: Request, res: Response) => {
  const shopId = req.user?.shopId;
  const dispatcherUserId = req.user?.userId;
  if (!shopId || !dispatcherUserId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const members = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      return trx('shop_memberships as sm')
        .join('users as u', 'u.id', 'sm.user_id')
        .leftJoin('shop_founder_identity as founder', function () {
          this.on('founder.shop_id', '=', 'sm.shop_id').andOn('founder.founder_user_id', '=', 'u.id');
        })
        .where('sm.shop_id', shopId)
        .whereNull('sm.revoked_at')
        .whereIn('sm.role', ['operator', 'admin', 'owner'])
        .select(
          'u.id as user_id',
          trx.raw('CASE WHEN founder.founder_user_id IS NOT NULL THEN founder.display_first_name ELSE u.first_name END AS first_name'),
          trx.raw('CASE WHEN founder.founder_user_id IS NOT NULL THEN founder.display_last_name ELSE u.last_name END AS last_name'),
          'sm.role',
        )
        .orderBy('sm.role')
        .orderBy('u.first_name');
    });

    // GH-1109: Receive dispatch targets are the acting dispatcher ("Me")
    // plus warehouse operators. Another owner/admin is not floor execution.
    const dispatchTargets = members.filter(
      (member: { user_id: number; role: string }) =>
        member.role === 'operator' ||
        member.user_id === dispatcherUserId
    );

    // Only expose targets who can execute the full consequential Receive flow.
    // A valid target must be able to inspect, report exceptions, and close.
    const receiveExecutionActions = [
      'receive-job:read',
      'receive-job:inspect',
      'receive-job:close',
      'receive-job:exception',
    ] as const;

    const roles = [
      ...new Set(
        dispatchTargets.map(
          (member: { role: string }) => member.role
        )
      ),
    ];

    const eligibilityEntries = await Promise.all(
      roles.map(async (role) => {
        const decisions = await Promise.all(
          receiveExecutionActions.map((action) =>
            isActionAllowed(shopId, action, role)
          )
        );

        return [role, decisions.every(Boolean)] as const;
      })
    );

    const eligibleByRole = new Map(eligibilityEntries);

    const operators = dispatchTargets.filter(
      (member: { role: string }) =>
        eligibleByRole.get(member.role) === true
    );

    return res.json({ operators });
  } catch (err: any) {
    console.error('[TEAM_OPERATORS_LIST_FAILED]', {
      shopId,
      error: err.message,
    });

    return res.status(500).json({
      error: 'Failed to fetch team operators',
    });
  }
};