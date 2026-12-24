/**
 * GH-1392 — phone session policy and per-request admission.
 *
 * The row in phone_sessions, not the token, decides whether a phone is signed in. Writers live in
 * apps/backend/src/services/phone/phoneSession.service.ts and serialize on the worker's row lock.
 */
import type { Knex } from 'knex';
import { withTenant } from '../db.js';

export const PHONE_ACTOR_TYPE = 'phone_session';
export const PHONE_API_PATH = '/api/v1/phone';

export const PHONE_POLICY = {
  codeSeconds: 120,
  claimSeconds: 120,
  idleSeconds: 30 * 60,
  maxSeconds: 12 * 60 * 60,
  /**
   * How long the same request may be repeated after its answer was lost. It covers one timed-out mobile request
   * and its automatic retries while a phone changes network or leaves a dead spot. Longer outages scan a new code.
   */
  recoverySeconds: 60,
  passwordAttempts: 5,
  workerPasswordAttempts: 10,
  workerPasswordWindowSeconds: 15 * 60,
} as const;

export type PhoneScope = { type: 'all' } | { type: 'task'; taskType: string; taskId: string };
export interface PhoneContext { sessionId: string; scope: PhoneScope }

export interface PhoneSessionRow {
  id: string; shop_id: number; user_id: number; issued_by: number;
  scope: 'all' | 'task'; task_type: string | null; task_id: string | null;
  created_at: Date; code_expires_at: Date; failed_attempts: number;
  claim_hash: string | null; claim_expires_at: Date | null;
  auth_provider: string | null; verified_until: Date | null;
  started_at: Date | null; last_activity_at: Date | null; ends_at: Date | null; ended_at: Date | null; end_reason: string | null;
  token_generation: number; current_token_hash: string | null; previous_token_hash: string | null;
  request_key_hash: string | null; rotated_at: Date | null; token_used_at: Date | null;
  /** Database time at the read: every limit is judged by one clock. */
  now: Date;
}

/**
 * Everything a phone session may use: its own session, the Pick and Count lists (which answer a phone only with its
 * worker's own work), doing one Pick or Count, and reading Scan Info (all-work sessions only). The barcode lookup answers
 * a phone only inside the Count active on it (httpResolveBarcode). Matching is exact; anything else is refused. Listing a route gives no authority over a task: writes also need the task's activation, and one-task
 * sessions are held to their task (apps/backend/src/services/phone/taskDeviceLock.service.ts).
 */
const ID = '[0-9A-Fa-f-]{36}';
const PHONE_ROUTES = [
  `GET ${PHONE_API_PATH}/session`,
  `POST ${PHONE_API_PATH}/session/(activity|end)`,
  `POST ${PHONE_API_PATH}/tasks/activate`,
  'GET /api/v1/wms/(batches|recount-tasks|scan-info)',
  `GET /api/v1/wms/batch/${ID}/(line-items|pick-session)`,
  `POST /api/v1/wms/batch/${ID}/(claim|custody-ack|exception|pick-complete)`,
  'POST /api/v1/wms/pick/(scan|location/verify)',
  'POST /api/v1/wms/barcode/resolve',
  'GET /api/v1/floor-planning/grid',
  `GET /api/v1/wms/recount-tasks/${ID}/(lines|operations/${ID})`,
  `POST /api/v1/wms/recount-tasks/${ID}/(claim|close|findings|lines/${ID}/(count|skip)|operations/${ID}/resolve)`,
].map(route => new RegExp(`^${route}$`));
export const isPhoneRoute = (method: string, path: string): boolean => PHONE_ROUTES.some(route => route.test(`${method} ${path}`));

export const withinPhoneWindow = (from: Date, now: Date, seconds: number): boolean =>
  now.getTime() - from.getTime() < seconds * 1000;

/** Why a session is over, or null while it is live. */
export function phoneSessionEnded(
  s: Pick<PhoneSessionRow, 'started_at' | 'ended_at' | 'last_activity_at' | 'ends_at'>, now: Date,
): 'ended' | 'time_limit' | 'idle' | null {
  if (!s.started_at || !s.last_activity_at || !s.ends_at || s.ended_at) return 'ended';
  if (now.getTime() >= s.ends_at.getTime()) return 'time_limit';
  return withinPhoneWindow(s.last_activity_at, now, PHONE_POLICY.idleSeconds) ? null : 'idle';
}

export const phoneScope = (s: Pick<PhoneSessionRow, 'scope' | 'task_type' | 'task_id'>): PhoneScope =>
  s.scope === 'task' ? { type: 'task', taskType: s.task_type!, taskId: s.task_id! } : { type: 'all' };

/** Pass lock before changing a session: first use of a token (below) must not slip past a recovery. */
export const readPhoneSession = (trx: Knex.Transaction, shopId: number, id: string, lock = false): Promise<PhoneSessionRow | undefined> => {
  const query = trx('phone_sessions').where({ shop_id: shopId, id });
  return (lock ? query.forUpdate() : query).first('*', trx.raw('clock_timestamp() AS now'));
};

/**
 * Admits one request. Only the newest access token counts, and its first use is recorded so that the token it
 * replaced can no longer be recovered. A concurrent recovery changes the generation, which makes this fail.
 */
export async function admitPhoneSession(claims: {
  shopId: number; userId: number; sessionId: unknown; generation: unknown;
}): Promise<{ phone: PhoneContext } | { error: 'PHONE_SESSION_ENDED' | 'PHONE_TOKEN_SUPERSEDED' }> {
  const { shopId, userId, sessionId, generation } = claims;
  if (typeof sessionId !== 'string' || !Number.isInteger(generation)) return { error: 'PHONE_SESSION_ENDED' };
  return withTenant(shopId, async trx => {
    const s = await readPhoneSession(trx, shopId, sessionId);
    if (!s || s.user_id !== userId || phoneSessionEnded(s, s.now)) return { error: 'PHONE_SESSION_ENDED' as const };
    if (s.token_generation !== generation) return { error: 'PHONE_TOKEN_SUPERSEDED' as const };
    if (!s.token_used_at) {
      const used = await trx('phone_sessions').where({ shop_id: shopId, id: s.id, token_generation: s.token_generation, ended_at: null })
        .update({ token_used_at: trx.raw('clock_timestamp()') });
      if (used !== 1) return { error: 'PHONE_TOKEN_SUPERSEDED' as const };
    }
    return { phone: { sessionId: s.id, scope: phoneScope(s) } };
  });
}
