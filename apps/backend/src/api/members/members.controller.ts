// apps/backend/src/api/members/members.controller.ts
import { Request, Response } from 'express';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { authEmailExists } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import bcrypt from 'bcrypt';
import { sendOperatorInviteEmail } from '../../services/email/email.service.js';
import { resolveSeatCapacity, type SeatCapacity } from '../../services/billing/seat-capacity.service.js';
import { chooseWorkSeats, readWorkSeats, respondWorkSeatError } from '../../services/billing/workSeat.service.js';
import { resolveCapabilityDecision } from '../../middleware/require-entitlement.middleware.js';
import { isActionAllowed } from '../../services/permissions/permissionCache.service.js';
import {
  mergeNotificationPreferences,
  normalizeNotificationPreferences,
  NotificationPreferencesValidationError,
} from '../../services/notifications/notificationPreferences.js';

/**
 * MEMBERS CONTROLLER
 * ------------------
 * Owner/admin API for shop member management (WM-31).
 *
 * All queries are RLS-scoped via app.current_tenant.
 * Role changes update shop_memberships.role — source of truth for JWT shop_roles claim.
 * users.role sync removed (WM-19).
 *
 * Source of truth for JWT roles: shop_memberships.role
 * (resolved at login/refresh via shop-resolution.service.ts)
 */

function serializeSeatCapacity(capacity: SeatCapacity) {
  return {
    tier: capacity.tier,
    current: capacity.current,
    base_limit: capacity.baseLimit,
    extra_seats: capacity.extraSeats,
    limit: capacity.limit,
  };
}

/**
 * GET /api/v1/members
 * Returns all active shop members with their role.
 * Restricted to owner/admin (enforced in routes).
 */
export const listMembers = async (req: Request, res: Response) => {
  try {
    const shopId = req.user!.shopId;

    const { members, seatCapacity } = await withTenant(shopId!, async (trx) => {
      const members = await trx('shop_memberships as sm')
        .join('users as u', 'u.id', 'sm.user_id')
        .leftJoin('shop_founder_identity as founder', function () {
          this.on('founder.shop_id', '=', 'sm.shop_id').andOn('founder.founder_user_id', '=', 'u.id');
        })
        .where('sm.shop_id', shopId)
        .whereNull('sm.revoked_at')
        .select(
          'u.id as user_id',
          trx.raw("CASE WHEN founder.founder_user_id IS NOT NULL THEN COALESCE(founder.display_email, '') ELSE CASE WHEN u.email LIKE 'shopify-install+%@lasyncro.internal' THEN '' ELSE u.email END END AS email"),
          trx.raw("CASE WHEN founder.founder_user_id IS NOT NULL THEN founder.display_first_name ELSE u.first_name END AS first_name"),
          trx.raw("CASE WHEN founder.founder_user_id IS NOT NULL THEN founder.display_last_name ELSE u.last_name END AS last_name"),
          'sm.role',
          'sm.created_at as member_since',
        );

      const { capacity: seatCapacity, holders } = await readWorkSeats(trx, shopId!);

      return {
        members: members.map((m: { user_id: number; role: string }) => ({ ...m, has_seat: m.role === 'owner' || holders.has(Number(m.user_id)) })),
        seatCapacity,
      };
    });

    return res.json({
      members,
      seat_capacity: serializeSeatCapacity(seatCapacity),
    });
  } catch (err) {
    console.error('[MEMBERS] listMembers failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * PUT /api/v1/members/seats — PLAN-ACCESS-01 B4
 * The owner chooses who has a work seat when the shop has more members than the
 * plan includes. Memberships, roles and work in hand do not change.
 *
 * Body: { user_ids: number[] } — the whole choice; it replaces the earlier one.
 */
export const updateMemberSeats = async (req: Request, res: Response) => {
  const shopId = req.user!.shopId!;
  try {
    const { capacity, holders } = await withTenant(shopId, (trx) => chooseWorkSeats(trx, shopId, req.body?.user_ids));
    console.info('[MEMBERS] Work seats chosen', { shopId, chosenBy: req.user!.userId, seats: holders.size });
    return res.json({ seat_user_ids: [...holders], seat_capacity: serializeSeatCapacity(capacity) });
  } catch (err) {
    if (respondWorkSeatError(res, err)) return res;
    console.error('[MEMBERS] updateMemberSeats failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * PATCH /api/v1/members/:userId/role
 * Updates role for a shop member.
 *
 * Updates shop_memberships.role — source of truth for JWT shop_roles claim (WM-19).
 *
 * Body: { role: 'owner' | 'admin' | 'operator' }
 */
export const updateMemberRole = async (req: Request, res: Response) => {
  const shopId = req.user!.shopId;
  const rawUserId = Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId;
  const targetUserId = parseInt(rawUserId, 10);
  const { role } = req.body;

  // WHY: Ownership transfer is a separate privileged lifecycle operation;
  // ordinary role changes must never create additional owners.
  const VALID_ROLES = ['admin', 'operator'] as const;
  type Role = typeof VALID_ROLES[number];

  if (typeof role !== 'string' || !VALID_ROLES.includes(role as Role)) {
    return res.status(400).json({
      error: 'INVALID_ROLE',
      allowed: VALID_ROLES,
    });
  }

  if (!Number.isInteger(targetUserId)) {
    return res.status(400).json({ error: 'INVALID_USER_ID' });
  }

  // Prevent self-demotion (owner demoting themselves locks them out)
  if (targetUserId === req.user!.userId) {
    return res.status(400).json({ error: 'SELF_ROLE_CHANGE_FORBIDDEN' });
  }

  try {
    await withTenant(shopId!, async (trx) => {
      // 1. Verify target is an active member of this shop
      const membership = await trx('shop_memberships')
        .where({ shop_id: shopId, user_id: targetUserId })
        .whereNull('revoked_at')
        .forUpdate()
        .first('id', 'role');

      if (!membership) {
        // Throw to trigger rollback and return 404 outside
        throw Object.assign(new Error('MEMBER_NOT_FOUND'), { statusCode: 404 });
      }

      // TM-04: ordinary role assignment must never alter ownership.
      if (membership.role === 'owner') {
        throw Object.assign(new Error('CANNOT_DEMOTE_OWNER'), {
          statusCode: 403,
        });
      }

      // 2. Update shop_memberships.role (source of truth for JWT)
      await trx('shop_memberships')
        .where({ id: membership.id })
        .update({ role, updated_at: new Date() });

      // users.role sync removed — WM-19 complete.
      // shop_memberships.role is the sole source of truth for JWT shop_roles claim.
    });

    console.info('[MEMBERS] Role updated', {
      shopId,
      targetUserId,
      newRole: role,
      updatedBy: req.user!.userId,
    });

    return res.json({ success: true, userId: targetUserId, role });
  } catch (err: any) {
    if (err.statusCode === 404) {
      return res.status(404).json({ error: 'MEMBER_NOT_FOUND' });
    }
    if (err.statusCode === 403) {
      return res.status(403).json({ error: 'CANNOT_DEMOTE_OWNER' });
    }
    console.error('[MEMBERS] updateMemberRole failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * POST /api/v1/members
 * Creates a new shop member, sends invite email with credentials.
 *
 * - Generates a temporary password (not stored in plain text)
 * - Creates user + membership in a single transaction
 * - Email delivery is non-fatal: user is created regardless
 *
 * Body: { email, first_name, last_name, role }
 */
export const createMember = async (req: Request, res: Response) => {
  const shopId = req.user!.shopId!;
  const creatorUserId = req.user!.userId;

  const { email, first_name, last_name, role } = req.body;

  // WHY: The shop owner is not a billable seat and must not be creatable
  // through the normal invitation flow, otherwise ownership bypasses seat limits.
  const VALID_ROLES = ['admin', 'operator'] as const;
  type Role = typeof VALID_ROLES[number];

  if (!email || typeof email !== 'string') {
    return res.status(400).json({ error: 'MISSING_EMAIL' });
  }

  if (typeof role !== 'string' || !(VALID_ROLES as readonly string[]).includes(role)) {
    return res.status(400).json({ error: 'INVALID_ROLE', allowed: VALID_ROLES });
  }

  try {
    // Check email not already in use
    if (await authEmailExists(email)) {
      return res.status(409).json({ error: 'EMAIL_ALREADY_IN_USE' });
    }

    // Resolve shop + creator before the serialized capacity mutation.
    const [shop, creator] = await withTenant(shopId, (trx) => Promise.all([
      trx('shops').where({ id: shopId }).first('name'),
      trx('users')
        .where({ id: creatorUserId, shop_id: shopId })
        .first('first_name', 'last_name', 'email'),
    ]));

    const invitedByName = creator
      ? `${creator.first_name ?? ''} ${creator.last_name ?? ''}`.trim() || creator.email
      : 'Your team admin';

    // Password work happens before taking the commercial-capacity lock.
    const temporaryPassword = crypto.randomUUID().slice(0, 12);
    const passwordHash = await bcrypt.hash(temporaryPassword, 10);

    let newUser: { id: number; email: string };

    const created = await withTenant(shopId, async (trx) => {
      const seatCapacity = await resolveSeatCapacity(trx, shopId, {
        lockSubscription: true,
      });

      if (seatCapacity.current >= seatCapacity.limit) {
        throw Object.assign(new Error('SEAT_LIMIT_REACHED'), {
          code: 'SEAT_LIMIT_REACHED',
          details: serializeSeatCapacity(seatCapacity),
        });
      }

      const [user] = await trx('users')
        .insert({
          shop_id: shopId,
          email: email.toLowerCase(),
          password_hash: passwordHash,
          first_name: first_name ?? null,
          last_name: last_name ?? null,
          role: role as Role,
        })
        .returning(['id', 'email']);

      await trx('shop_memberships').insert({
        shop_id: shopId,
        user_id: user.id,
        role: role as Role,
      });

      return user as { id: number; email: string };
    });

    newUser = created;

    console.info('[MEMBERS] Member created', {
      shopId,
      newUserId: newUser!.id,
      role,
      createdBy: creatorUserId,
    });

    // 3. Send invite email — non-fatal
    let invitationSent = false;
    try {
      await sendOperatorInviteEmail({
        toEmail: email.toLowerCase(),
        firstName: first_name ?? 'there',
        temporaryPassword,
        invitedByName,
        shopName: shop?.name ?? 'your shop',
        role,
      });
      invitationSent = true;
    } catch {
      console.error('[MEMBERS] Invite email submission failed', {
        shopId, userId: newUser.id,
      });
    }

    return res.status(201).json({
      success: true,
      user_id: newUser!.id,
      email: newUser!.email,
      role,
      invitation_sent: invitationSent,
    });
  } catch (err: any) {
    if (err?.code === 'SEAT_LIMIT_REACHED') {
      const details = err.details;

      console.warn('[MEMBERS] Seat limit reached', {
        shopId,
        ...details,
      });

      return res.status(403).json({
        error: 'SEAT_LIMIT_REACHED',
        ...details,
      });
    }

    console.error('[MEMBERS] createMember failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * DELETE /api/v1/members/:userId
 * Revokes a shop membership — sets revoked_at, does not delete the user.
 * Owner cannot revoke themselves.
 */
export const revokeMember = async (req: Request, res: Response) => {
  const shopId = req.user!.shopId!;
  const requesterId = req.user!.userId;
  const targetUserId = Number(req.params.userId);

  if (targetUserId === requesterId) {
    return res.status(400).json({ error: 'CANNOT_REVOKE_SELF' });
  }

  try {
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      const membership = await trx('shop_memberships')
        .where({ shop_id: shopId, user_id: targetUserId })
        .whereNull('revoked_at')
        .forUpdate()
        .first('id', 'role');

      if (!membership) throw Object.assign(new Error('MEMBER_NOT_FOUND'), { statusCode: 404 });
      if (membership.role === 'owner') throw Object.assign(new Error('CANNOT_REVOKE_OWNER'), { statusCode: 403 });

      await trx('shop_memberships')
        .where({ id: membership.id })
        .update({ revoked_at: new Date(), updated_at: new Date() });

      console.info('[MEMBERS] Member revoked', { shopId, targetUserId, revokedBy: requesterId });
    });

    return res.json({ success: true, userId: targetUserId });
  } catch (err: any) {
    if (err.statusCode === 404) return res.status(404).json({ error: 'MEMBER_NOT_FOUND' });
    if (err.statusCode === 403) return res.status(403).json({ error: 'CANNOT_REVOKE_OWNER' });
    console.error('[MEMBERS] revokeMember failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * GET /api/v1/members/me/preferences
 * Returns notification preferences for the authenticated user.
 */
export const getMyPreferences = async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const shopId = req.user!.shopId!;

  try {
    const membership = await withTenant(shopId, (trx) =>
      trx('shop_memberships')
        .where({ user_id: userId, shop_id: shopId })
        .whereNull('revoked_at')
        .first('notification_preferences')
    );

    if (!membership) return res.status(404).json({ error: 'Membership not found' });

    return res.json({
      preferences: normalizeNotificationPreferences(
        membership.notification_preferences,
      ),
    });
  } catch (err) {
    console.error('[MEMBERS] getMyPreferences failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * GET /api/v1/members/:userId/performance
 * Returns operator performance metrics derived from completed WMS tasks.
 *
 * Metrics (all time, scoped to shop):
 * - pick_rate_uph: avg units picked per hour across completed pick batches
 * - pack_rate_uph: avg units packed per hour across completed pack batches
 * - stow_rate_uph: avg units stowed per hour across completed stow tasks
 * - batches_picked: total pick batches completed
 * - batches_packed: total pack batches completed
 * - receive_jobs_closed: total receive jobs closed
 * - dock_to_stock_hours: avg hours from receive close → last stow complete per PO
 */
export const getOperatorPerformance = async (req: Request, res: Response) => {
  const shopId = req.user!.shopId!;
  const targetUserId = Number(req.params.userId);

  try {
    const metrics = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      // Pick performance
      const pickBatches = await trx('pick_batches')
        .where({ shop_id: shopId, picked_by: targetUserId })
        .whereNotNull('pick_completed_at')
        .whereNotNull('pick_claimed_at')
        .select('units_picked', 'pick_claimed_at', 'pick_completed_at');

      const pickRates = pickBatches
        .map((b: any) => {
          const hrs = (new Date(b.pick_completed_at).getTime() - new Date(b.pick_claimed_at).getTime()) / 3600000;
          return hrs > 0 ? b.units_picked / hrs : null;
        })
        .filter((r: number | null) => r !== null) as number[];

      // Pack performance
      const packBatches = await trx('pick_batches')
        .where({ shop_id: shopId, packed_by: targetUserId })
        .whereNotNull('pack_completed_at')
        .whereNotNull('pack_claimed_at')
        .select('units_packed', 'pack_claimed_at', 'pack_completed_at');

      const packRates = packBatches
        .map((b: any) => {
          const hrs = (new Date(b.pack_completed_at).getTime() - new Date(b.pack_claimed_at).getTime()) / 3600000;
          return hrs > 0 ? b.units_packed / hrs : null;
        })
        .filter((r: number | null) => r !== null) as number[];

      // Stow performance
      const stowTasks = await trx('stow_tasks')
        .where({ shop_id: shopId, claimed_by: targetUserId })
        .whereNotNull('completed_at')
        .whereNotNull('claimed_at')
        .select('quantity', 'claimed_at', 'completed_at');

      const stowRates = stowTasks
        .map((t: any) => {
          const hrs = (new Date(t.completed_at).getTime() - new Date(t.claimed_at).getTime()) / 3600000;
          return hrs > 0 ? t.quantity / hrs : null;
        })
        .filter((r: number | null) => r !== null) as number[];

      // Dock-to-stock: receive close → last stow complete per PO
      const dockToStockRows = await trx.raw(`
        SELECT
          rj.receive_job_id,
          rj.closed_at,
          MAX(st.completed_at) as last_stow_at
        FROM receive_jobs rj
        JOIN stow_tasks st ON st.po_id = rj.po_id AND st.shop_id = rj.shop_id
        WHERE rj.shop_id = ?
          AND rj.assigned_operator_id = ?
          AND rj.closed_at IS NOT NULL
          AND st.completed_at IS NOT NULL
        GROUP BY rj.receive_job_id, rj.closed_at
      `, [shopId, targetUserId]);

      const dtsHours = dockToStockRows.rows
        .map((r: any) => {
          const hrs = (new Date(r.last_stow_at).getTime() - new Date(r.closed_at).getTime()) / 3600000;
          return hrs >= 0 ? hrs : null;
        })
        .filter((h: number | null) => h !== null) as number[];

      const avg = (arr: number[]) => arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;

      return {
        pick_rate_uph: avg(pickRates) !== null ? Math.round(avg(pickRates)! * 10) / 10 : null,
        pack_rate_uph: avg(packRates) !== null ? Math.round(avg(packRates)! * 10) / 10 : null,
        stow_rate_uph: avg(stowRates) !== null ? Math.round(avg(stowRates)! * 10) / 10 : null,
        batches_picked: pickBatches.length,
        batches_packed: packBatches.length,
        receive_jobs_closed: dockToStockRows.rows.length,
        dock_to_stock_hours: avg(dtsHours) !== null ? Math.round(avg(dtsHours)! * 10) / 10 : null,
      };
    });

    return res.json({ userId: targetUserId, metrics });
  } catch (err: any) {
    console.error('[MEMBERS] getOperatorPerformance failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * PATCH /api/v1/members/me/preferences
 * Persists notification preferences for the authenticated user.
 * Stored as JSONB in shop_memberships.notification_preferences.
 */
export const updateMyPreferences = async (req: Request, res: Response) => {
  const userId = req.user!.userId;
  const shopId = req.user!.shopId!;

  try {
    // Fetch existing prefs and merge — partial updates supported
    const membership = await withTenant(shopId, (trx) =>
      trx('shop_memberships')
        .where({ user_id: userId, shop_id: shopId })
        .whereNull('revoked_at')
        .first('notification_preferences')
    );

    if (!membership) return res.status(404).json({ error: 'Membership not found' });

    const updated = mergeNotificationPreferences(
      membership.notification_preferences,
      req.body,
    );

    await withTenant(shopId, (trx) =>
      trx('shop_memberships')
        .where({ user_id: userId, shop_id: shopId })
        .whereNull('revoked_at')
        .update({ notification_preferences: JSON.stringify(updated), updated_at: new Date() })
    );

    console.info('[MEMBERS] Preferences updated', { userId, shopId });
    return res.json({ success: true, preferences: updated });
  } catch (err) {
    if (err instanceof NotificationPreferencesValidationError) {
      return res.status(400).json({ error: err.message });
    }
    console.error('[MEMBERS] updateMyPreferences failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * PATCH /api/v1/members/me/currency
 * ----------------------------------
 * Self-service endpoint — any authenticated user updates their own
 * display_currency and locale in shop_memberships.
 *
 * Access: all roles (UI restricted to owner/admin via route guard in frontend)
 * RLS: enforced via app.current_tenant — users can only update their own membership
 *
 * Body: { displayCurrency: string, locale: string }
 */
export const updateMyCurrencyPreference = async (req: Request, res: Response) => {
  try {
    const userId = req.user?.userId;
    if (!userId) return res.status(401).json({ error: 'Unauthorized' });
    const shopId = req.user?.shopId;
    if (!shopId) return res.status(401).json({ error: 'Unauthorized' });

    const { displayCurrency, locale } = req.body as {
      displayCurrency?: string;
      locale?: string;
    };

    if (!displayCurrency && !locale) {
      return res.status(400).json({ error: 'At least one of displayCurrency or locale is required' });
    }

    // Validate ISO 4217 currency code format (3 uppercase letters)
    if (displayCurrency && !/^[A-Z]{3}$/.test(displayCurrency)) {
      return res.status(400).json({ error: 'displayCurrency must be a valid ISO 4217 code (e.g. USD, EUR, GBP)' });
    }

    const updates: Record<string, string> = {};
    if (displayCurrency) updates.display_currency = displayCurrency;
    if (locale) updates.locale = locale;

    await withTenant(shopId, (trx) =>
      trx('shop_memberships')
        .where({ user_id: userId, shop_id: shopId })
        .whereNull('revoked_at')
        .update(updates)
    );

    console.info('[MEMBERS] Currency preference updated', { userId, displayCurrency, locale });

    return res.json({ success: true, displayCurrency, locale });
  } catch (err) {
    console.error('[MEMBERS] updateMyCurrencyPreference failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * GET /api/v1/members/:userId
 * Full member detail page payload.
 *
 * Owner/admin: full view — identity, cost & shift, performance (30d), recent activity, notes.
 * Operator (own record only): identity + own performance + own schedule. No cost, no notes.
 * Operator requesting another user's record: 403.
 */
export const getMemberDetail = async (req: Request, res: Response) => {
  const shopId = req.user!.shopId!;
  const requesterId = req.user!.userId;
  const requesterRole = req.user!.roles?.[0] ?? 'operator';
  const targetUserId = Number(req.params.userId);

  const isOwnerOrAdmin = requesterRole === 'owner' || requesterRole === 'admin';
  const isSelf = requesterId === targetUserId;

  if (!isOwnerOrAdmin && !isSelf) {
    return res.status(403).json({ error: 'FORBIDDEN' });
  }

  try {
    const capabilityIds = ['warehouse.operations', 'inventory.core', 'purchasing.core', 'returns.intake'] as const;
    const capabilityResults = await Promise.all(capabilityIds.map(id => resolveCapabilityDecision(req, id)));
    const capabilities = Object.fromEntries(capabilityIds.map((id, index) => [id, capabilityResults[index].decision.allowed]));
    const actionPermissions: Record<string, string> = {
      receive_inspect: 'receive-job:inspect', receive_reconcile_finalize: 'receive-job:close', receive_close: 'receive-job:close',
      stow_claim: 'wms:stow:claim', stow_assign: 'wms:stow:assign', stow_exception: 'wms:exception:report',
      stow_confirm: 'wms:stow:confirm', stow_reconcile: 'wms:stow:confirm',
      pick_claim: 'wms:batch:claim', pick_scan: 'wms:pick:scan', pick_complete: 'wms:pick:scan',
      pack_scan: 'wms:pack:scan', pack_complete: 'wms:pack:scan', ship_confirm: 'wms:ship:confirm',
      exception_report: 'wms:exception:report', return_job_create: 'returns:job:create',
      return_job_claim: 'returns:job:claim', return_line_process: 'returns:job:process',
      return_job_complete: 'returns:job:complete', return_decision_set: 'returns:decision:write',
      recount_create: 'wms:recount:create', recount_claim: 'wms:recount:claim',
      recount_close: 'wms:recount:count', recount_line_review: 'wms:recount:review', recount_commit: 'wms:recount:commit',
      recount_shopify_check: 'wms:recount:review',
    };
    const permissions = [...new Set([...Object.values(actionPermissions), 'wms:read'])];
    const roles = req.user?.roles ?? [];
    const allowedPairs = await Promise.all(permissions.map(async action => {
      for (const role of roles) if (await isActionAllowed(shopId, action, role)) return [action, true] as const;
      return [action, false] as const;
    }));
    const permitted = Object.fromEntries(allowedPairs);
    const allowedActivityTypes = Object.keys(actionPermissions).filter(action => {
      const capability = action.startsWith('receive_') ? 'purchasing.core'
        : action.startsWith('return_') ? 'returns.intake' : 'warehouse.operations';
      return capabilities[capability] && permitted[actionPermissions[action]] &&
        (!action.startsWith('recount_') || capabilities['inventory.core']);
    });
    const canReadPickBatches = Boolean(capabilities['warehouse.operations'] && permitted['wms:read'] && permitted['wms:pick:scan']);
    const result = await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);

      const member = await trx('shop_memberships as sm')
        .join('users as u', 'u.id', 'sm.user_id')
        .leftJoin('shop_founder_identity as founder', function () {
          this.on('founder.shop_id', '=', 'sm.shop_id').andOn('founder.founder_user_id', '=', 'u.id');
        })
        .where('sm.shop_id', shopId)
        .where('sm.user_id', targetUserId)
        .whereNull('sm.revoked_at')
        .select(
          'u.id as user_id',
          trx.raw("CASE WHEN founder.founder_user_id IS NOT NULL THEN COALESCE(founder.display_email, '') ELSE CASE WHEN u.email LIKE 'shopify-install+%@lasyncro.internal' THEN '' ELSE u.email END END AS email"),
          trx.raw("CASE WHEN founder.founder_user_id IS NOT NULL THEN founder.display_first_name ELSE u.first_name END AS first_name"),
          trx.raw("CASE WHEN founder.founder_user_id IS NOT NULL THEN founder.display_last_name ELSE u.last_name END AS last_name"),
          'sm.role',
          'sm.created_at as member_since',
          'sm.updated_at as last_updated',
          ...(isOwnerOrAdmin
            ? ['sm.hourly_cost', 'sm.display_hidden', 'sm.owner_notes']
            : []),
        )
        .first();

      if (!member) throw Object.assign(new Error('MEMBER_NOT_FOUND'), { statusCode: 404 });

      const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

      // 30-day performance
      const [scanStats, exceptionStats, scanSourceStats] = await Promise.all([
        trx('pick_scan_log')
          .where('shop_id', shopId)
          .where('scanned_by', targetUserId)
          .where('scanned_at', '>=', since30d)
          .where('status', 'confirmed')
          .count('scan_id as confirmed_scans')
          .sum('quantity_confirmed as units_picked')
          .first(),
        trx('pick_exceptions')
          .where('shop_id', shopId)
          .where('raised_by', targetUserId)
          .where('raised_at', '>=', since30d)
          .count('pick_exception_id as count')
          .first(),
        trx('inventory_movements')
          .where('shop_id', shopId)
          .where('operator_id', targetUserId)
          .where('occurred_at', '>=', since30d)
          // INV-SALE-DOUBLE-01: per-operator scan sources live on
          // pick_removal; ingestion's 'sale' carries neither field.
          .where('movement_type', 'pick_removal')
          .whereNotNull('scan_source')
          .groupBy('scan_source')
          .select('scan_source', trx.raw('COUNT(*) as count')),
      ]);

      const confirmedScans = Number(scanStats?.confirmed_scans ?? 0);
      const totalExceptions = Number(exceptionStats?.count ?? 0);
      const totalScans = confirmedScans + totalExceptions;

      // UPH: units_picked / active pick hours (sum of batch durations)
      const batchHoursRow = await trx('pick_batches')
        .where('shop_id', shopId)
        .where('picked_by', targetUserId)
        .where('pick_completed_at', '>=', since30d)
        .whereNotNull('pick_claimed_at')
        .whereNotNull('pick_completed_at')
        .select(trx.raw(`SUM(EXTRACT(EPOCH FROM (pick_completed_at - pick_claimed_at)) / 3600.0) as hours`))
        .first() as any;

      const activeHours = Number(batchHoursRow?.hours ?? 0);
      const unitsPickedTotal = Number(scanStats?.units_picked ?? 0);
      const uph30d = activeHours > 0 ? Math.round((unitsPickedTotal / activeHours) * 10) / 10 : null;
      const accuracy30d = totalScans > 0 ? Math.round((confirmedScans / totalScans) * 1000) / 10 : null;

      const scanSourceMap: Record<string, number> = {};
      for (const row of scanSourceStats) {
        scanSourceMap[row.scan_source] = Number(row.count);
      }

      // Only attributed, allowlisted recorded actions; never return audit metadata.
      const pageValue = Number(req.query.activity_page ?? 0);
      if (!Number.isSafeInteger(pageValue) || pageValue < 0 || pageValue > 10000) {
        throw Object.assign(new Error('INVALID_ACTIVITY_PAGE'), { statusCode: 400 });
      }
      const categoryTypes: Record<string, string[]> = {
        Receiving: ['receive_inspect', 'receive_reconcile_finalize', 'receive_close'],
        Warehouse: ['stow_claim', 'stow_assign', 'stow_exception', 'stow_confirm', 'stow_reconcile',
          'pick_claim', 'pick_scan', 'pick_complete', 'pack_scan', 'pack_complete', 'ship_confirm', 'exception_report'],
        Returns: ['return_job_create', 'return_job_claim', 'return_line_process', 'return_job_complete', 'return_decision_set'],
        Inventory: ['recount_create', 'recount_claim', 'recount_close', 'recount_line_review', 'recount_commit'],
      };
      const activityLabels: Record<string, string> = {
        receive_inspect: 'inspected received items receiving', receive_reconcile_finalize: 'reconciled receiving',
        receive_close: 'closed receiving', stow_claim: 'claimed putaway', stow_assign: 'assigned putaway',
        stow_exception: 'reported putaway exception', stow_confirm: 'confirmed putaway', stow_reconcile: 'reconciled putaway',
        pick_claim: 'claimed picking', pick_scan: 'scanned pick', pick_complete: 'completed picking',
        pack_scan: 'scanned pack', pack_complete: 'completed packing', ship_confirm: 'confirmed shipment',
        exception_report: 'reported exception', return_job_create: 'created return', return_job_claim: 'claimed return',
        return_line_process: 'processed return', return_job_complete: 'completed return',
        return_decision_set: 'made return decision', recount_create: 'created inventory count',
        recount_claim: 'claimed inventory count', recount_close: 'closed inventory count',
        recount_line_review: 'reviewed inventory count', recount_commit: 'committed inventory count',
      };
      const category = typeof req.query.activity_category === 'string' ? req.query.activity_category : '';
      const search = typeof req.query.activity_search === 'string' ? req.query.activity_search.trim().toLowerCase() : '';
      const datePattern = /^\d{4}-\d{2}-\d{2}$/;
      const from = typeof req.query.activity_from === 'string' ? req.query.activity_from : '';
      const to = typeof req.query.activity_to === 'string' ? req.query.activity_to : '';
      if ((from && !datePattern.test(from)) || (to && !datePattern.test(to))) {
        throw Object.assign(new Error('INVALID_ACTIVITY_DATE'), { statusCode: 400 });
      }
      const categoryFilter = category && categoryTypes[category] ? new Set(categoryTypes[category]) : null;
      const searchTerms = search.split(/\s+/).filter(Boolean);
      const searchFilter = searchTerms.length
        ? new Set(Object.entries(activityLabels)
            .filter(([, label]) => searchTerms.every(term => label.includes(term) || term === ''))
            .map(([action]) => action))
        : null;
      const intersects = (action: string) =>
        (!categoryFilter || categoryFilter.has(action)) &&
        (!searchFilter || searchFilter.has(action));

      const dateFilters: string[] = [];
      const dateParams: any[] = [];
      if (from) { dateFilters.push(`occurred_at >= ?::timestamptz`); dateParams.push(`${from}T00:00:00.000Z`); }
      if (to) { dateFilters.push(`occurred_at < ?::timestamptz`); dateParams.push(`${to}T23:59:59.999Z`); }
      const pbDateFilters = dateFilters.map(filter => filter.replace('occurred_at', 'pb.pick_completed_at'));
      const auditDateFilters = dateFilters.map(filter => filter.replace('occurred_at', 'a.occurred_at'));

      const filteredAuditTypes = allowedActivityTypes.filter(intersects);
      const includePickComplete = canReadPickBatches && intersects('pick_complete');
      const pbWhere = [
        '?::boolean',
        'pb.shop_id = ?',
        'pb.picked_by = ?',
        'pb.pick_completed_at IS NOT NULL',
        ...pbDateFilters,
      ].join(' AND ');
      const auditWhere = [
        'a.shop_id = ?',
        'a.operator_id = ?',
        'a.action_type = ANY(?::text[])',
        ...auditDateFilters,
      ].join(' AND ');
      const rows = await trx.raw(`
        SELECT * FROM (
          SELECT 'batch:' || pb.pick_batch_id::text AS activity_id, pb.pick_batch_id::text AS pick_batch_id,
            pb.pick_completed_at AS occurred_at, pb.pick_claimed_at, pb.pick_completed_at,
            pb.units_picked, pb.total_units,
            EXTRACT(EPOCH FROM (pb.pick_completed_at - pb.pick_claimed_at))::int AS duration_seconds,
            (SELECT count(*)::int FROM pick_exceptions e WHERE e.shop_id = pb.shop_id AND e.pick_batch_id = pb.pick_batch_id) AS exception_count,
            'pick_complete'::text AS action
          FROM pick_batches pb WHERE ${pbWhere}
          UNION ALL
          SELECT 'audit:' || a.id::text, NULL::text, a.occurred_at, NULL::timestamptz, NULL::timestamptz,
            NULL::integer, NULL::integer, NULL::integer, NULL::integer, a.action_type::text
          FROM operator_audit_log a WHERE ${auditWhere}
        ) activity ORDER BY occurred_at DESC, activity_id DESC LIMIT 11 OFFSET ?
      `, [
        includePickComplete,
        shopId,
        targetUserId,
        ...dateParams,
        shopId,
        targetUserId,
        filteredAuditTypes,
        ...dateParams,
        pageValue * 10,
      ]);
      const activity = rows.rows.slice(0, 10);
      const activityHasMore = rows.rows.length > 10;

      return {
        identity: {
          user_id: member.user_id,
          email: member.email,
          first_name: member.first_name,
          last_name: member.last_name,
          role: member.role,
          member_since: member.member_since,
        },
        ...(isOwnerOrAdmin && {
          cost_and_shift: {
            hourly_cost: member.hourly_cost ?? null,
            display_hidden: member.display_hidden ?? false,
          },
          notes: member.owner_notes ?? null,
        }),
        performance: {
          uph_30d: uph30d,
          accuracy_30d_pct: accuracy30d,
          exception_count_30d: totalExceptions,
          scan_source_mix: scanSourceMap,
        },
        recent_activity: activity,
        recent_activity_has_more: activityHasMore,
        recent_activity_available: canReadPickBatches || allowedActivityTypes.length > 0,
      };
    });

    return res.json(result);
  } catch (err: any) {
    if (err.statusCode === 404) return res.status(404).json({ error: 'MEMBER_NOT_FOUND' });
    if (err.statusCode === 400) return res.status(400).json({ error: 'INVALID_ACTIVITY_PAGE' });
    console.error('[MEMBERS] getMemberDetail failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * PATCH /api/v1/members/:userId
 * Owner/admin updates hourly_cost, display_hidden, owner_notes.
 * Operator cannot call this endpoint.
 *
 * Body: { hourly_cost?, display_hidden?, owner_notes? }
 */
export const patchMemberDetail = async (req: Request, res: Response) => {
  const shopId = req.user!.shopId!;
  const targetUserId = Number(req.params.userId);
  const { hourly_cost, display_hidden, owner_notes } = req.body;

  const updates: Record<string, any> = { updated_at: new Date() };
  if (hourly_cost !== undefined) {
    if (hourly_cost !== null && (typeof hourly_cost !== 'number' || hourly_cost < 0)) {
      return res.status(400).json({ error: 'INVALID_HOURLY_COST' });
    }
    updates.hourly_cost = hourly_cost;
  }
  if (display_hidden !== undefined) updates.display_hidden = Boolean(display_hidden);
  if (owner_notes !== undefined) updates.owner_notes = owner_notes ?? null;

  if (Object.keys(updates).length === 1) {
    return res.status(400).json({ error: 'NO_FIELDS_PROVIDED' });
  }

  try {
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      const membership = await trx('shop_memberships')
        .where({ shop_id: shopId, user_id: targetUserId })
        .whereNull('revoked_at')
        .first('id');
      if (!membership) throw Object.assign(new Error('MEMBER_NOT_FOUND'), { statusCode: 404 });
      await trx('shop_memberships').where({ id: membership.id }).update(updates);
    });

    console.info('[MEMBERS] patchMemberDetail', { shopId, targetUserId, fields: Object.keys(updates) });
    return res.json({ success: true });
  } catch (err: any) {
    if (err.statusCode === 404) return res.status(404).json({ error: 'MEMBER_NOT_FOUND' });
    console.error('[MEMBERS] patchMemberDetail failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * GET /api/v1/members/:userId/schedule
 * Returns operator_schedules for a user.
 * Owner/admin: any user. Operator: own record only.
 */
export const getMemberSchedule = async (req: Request, res: Response) => {
  const shopId = req.user!.shopId!;
  const requesterId = req.user!.userId;
  const requesterRole = req.user!.roles?.[0] ?? 'operator';
  const targetUserId = Number(req.params.userId);

  const isOwnerOrAdmin = requesterRole === 'owner' || requesterRole === 'admin';
  if (!isOwnerOrAdmin && requesterId !== targetUserId) {
    return res.status(403).json({ error: 'FORBIDDEN' });
  }

  try {
    const schedule = await withTenant(shopId, (trx) =>
      trx('operator_schedules')
        .where({ shop_id: shopId, user_id: targetUserId })
        .whereNull('effective_to')
        .orderBy('weekday', 'asc')
        .select('id', 'weekday', 'start_time', 'end_time', 'effective_from')
    );

    return res.json({ user_id: targetUserId, schedule });
  } catch (err) {
    console.error('[MEMBERS] getMemberSchedule failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * PUT /api/v1/members/:userId/schedule
 * Bulk-replace the active schedule for an operator.
 * Closes existing rows (sets effective_to = today) and inserts new ones.
 * Owner/admin only.
 *
 * Body: { schedule: [{ weekday, start_time, end_time }][] }
 */
export const putMemberSchedule = async (req: Request, res: Response) => {
  const shopId = req.user!.shopId!;
  const targetUserId = Number(req.params.userId);
  const { schedule } = req.body;

  if (!Array.isArray(schedule)) {
    return res.status(400).json({ error: 'schedule must be an array' });
  }

  const VALID_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6];
  for (const row of schedule) {
    if (!VALID_WEEKDAYS.includes(row.weekday) || !row.start_time || !row.end_time) {
      return res.status(400).json({ error: 'INVALID_SCHEDULE_ROW', row });
    }
  }

  try {
    await db.transaction(async (trx) => {
      await trx.raw(`SET LOCAL "app.current_tenant" = '${shopId}'`);
      const today = new Date().toISOString().slice(0, 10);

      await trx('operator_schedules')
        .where({ shop_id: shopId, user_id: targetUserId })
        .whereNull('effective_to')
        .update({ effective_to: today, updated_at: new Date() });

      if (schedule.length > 0) {
        await trx('operator_schedules').insert(
          schedule.map((row: any) => ({
            shop_id: shopId,
            user_id: targetUserId,
            weekday: row.weekday,
            start_time: row.start_time,
            end_time: row.end_time,
            effective_from: today,
            effective_to: null,
          })),
        );
      }
    });

    console.info('[MEMBERS] putMemberSchedule', { shopId, targetUserId, rows: schedule.length });
    return res.json({ success: true, rows_written: schedule.length });
  } catch (err) {
    console.error('[MEMBERS] putMemberSchedule failed:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};
