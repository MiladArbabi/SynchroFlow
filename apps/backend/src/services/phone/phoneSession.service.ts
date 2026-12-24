/**
 * GH-1392 S2.1 — phone sign-in by QR code.
 *
 * One phone_sessions row is one single-use code and the one session it starts. Every change locks the worker first
 * (lockAuthUser, as sign-in, refresh, logout and password reset do) and then the row, so changes are serialized.
 *
 * Identity: a code the worker made for themself on their own signed-in computer is the proof. A code made by
 * someone else needs the worker's existing sign-in on that phone, or their password. A name is never proof.
 *
 * A phone session by itself gives no authority over any task: see taskDeviceLock.service.ts.
 */
import crypto from 'crypto';
import type { Knex } from 'knex';
import jwt, { JwtPayload } from 'jsonwebtoken';
import { systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { resolveRefreshToken } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { resolveSessionCutoff, resolveShopContextForUser } from '@lasyncro/backend-core/services/shop-resolution.service.js';
import {
  PHONE_POLICY, phoneScope, phoneSessionEnded, readPhoneSession, withinPhoneWindow,
} from '@lasyncro/backend-core/services/phone-session.service.js';
import type { PhoneScope, PhoneSessionRow } from '@lasyncro/backend-core/services/phone-session.service.js';
import { issueAuthTokens, lockAuthUser, passwordMatches } from '../../api/auth/token.service.js';
import { isActionAllowed } from '../permissions/permissionCache.service.js';
import { generateQrPng } from '../shared/barcodeGenerator.js';

export class PhoneFailure extends Error {
  constructor(public status: number, public code: string, public details: Record<string, unknown> = {}) { super(code); }
}
/** One answer for unknown, used, expired and ended codes, so a guess learns nothing. */
const unavailable = () => new PhoneFailure(410, 'PHONE_CODE_UNAVAILABLE');
const sessionOver = (details = {}) => new PhoneFailure(401, 'PHONE_SESSION_ENDED', details);

const SECRET_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const isSecret = (value: unknown): value is string => typeof value === 'string' && SECRET_SHAPE.test(value);
const newSecret = () => crypto.randomBytes(32).toString('base64url');
const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const matches = (value: unknown, storedHash: string | null) => typeof value === 'string' && !!storedHash
  && crypto.timingSafeEqual(Buffer.from(sha256(value)), Buffer.from(storedHash));
const dbNow = (trx: Knex.Transaction) => trx.raw('clock_timestamp()');
const refreshSecret = () => {
  const secret = process.env.JWT_REFRESH_SECRET || process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT refresh secret missing');
  return secret;
};

type SignIn = { provider: string; verifiedUntil: Date | null };
type Tokens = { accessToken: string; refreshToken: string; endsAt: Date };

/** The person's current role in this shop, or null when they no longer have access. */
async function roleIn(shopId: number, userId: number): Promise<string | null> {
  const context = await resolveShopContextForUser(userId);
  return context?.shopId === shopId ? context.role : null;
}

function parseScope(value: unknown): PhoneScope {
  const scope = value as { type?: unknown; taskType?: unknown; taskId?: unknown } | null | undefined;
  if (scope?.type === 'all') return { type: 'all' };
  if (scope?.type === 'task' && typeof scope.taskType === 'string' && /^[a-z_]{1,32}$/.test(scope.taskType)
    && typeof scope.taskId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(scope.taskId)) {
    return { type: 'task', taskType: scope.taskType, taskId: scope.taskId };
  }
  throw new PhoneFailure(400, 'PHONE_SCOPE_INVALID');
}

/** Choosing a worker is for those who may already see the team; everyone else has only their own phone. */
const mayDelegate = async (shopId: number, roles: string[]) =>
  (await Promise.all(roles.map(role => isActionAllowed(shopId, 'members:read', role)))).includes(true);
/** Always the code's own shop: the tenant of the transaction, never something the phone or computer sent. */
const shopOf = async (trx: Knex.Transaction, shopId: number) =>
  ({ name: ((await trx('shops').where({ id: shopId }).first('name'))?.name ?? null) as string | null });

// ── Codes ───────────────────────────────────────────────────────────────────

/** Whose phone a code can be for, the person asking first. Offers nobody issuePhoneCode would refuse. */
export async function listPhoneWorkers(actor: { shopId: number; userId: number; roles: string[] }) {
  const { shopId, userId } = actor;
  const everyone = await mayDelegate(shopId, actor.roles);
  return withTenant(shopId, async trx => {
    const rows = await trx('shop_memberships as sm').join('users as u', 'u.id', 'sm.user_id')
      .leftJoin('shop_founder_identity as f', function () { this.on('f.shop_id', '=', 'sm.shop_id').andOn('f.founder_user_id', '=', 'u.id'); })
      .where('sm.shop_id', shopId).whereNull('sm.revoked_at')
      .where(q => { q.where('u.id', userId); if (everyone) q.orWhere('u.shopify_exclusive_provenance', false); })
      .select('u.id', 'sm.role', trx.raw(`COALESCE(
        NULLIF(TRIM(CONCAT_WS(' ', COALESCE(f.display_first_name, u.first_name), COALESCE(f.display_last_name, u.last_name))), ''),
        NULLIF(f.display_email, ''), CASE WHEN u.email LIKE 'shopify-install+%@lasyncro.internal' THEN NULL ELSE u.email END) AS name`));
    return rows.map(r => ({ id: r.id as number, name: r.name as string | null, role: r.role as string, me: r.id === userId }))
      .sort((a, b) => Number(b.me) - Number(a.me) || (a.name ?? '').localeCompare(b.name ?? ''));
  });
}

export async function issuePhoneCode(issuer: { shopId: number; userId: number; roles: string[]; signIn: SignIn },
  input: { workerId?: unknown; scope?: unknown }) {
  const { shopId } = issuer;
  const scope = parseScope(input.scope);
  const workerId = input.workerId ?? issuer.userId;
  if (!Number.isInteger(workerId)) throw new PhoneFailure(400, 'PHONE_WORKER_INVALID');
  const userId = workerId as number;
  const delegated = userId !== issuer.userId;
  if (delegated) {
    if (!(await mayDelegate(shopId, issuer.roles))) throw new PhoneFailure(403, 'PHONE_DELEGATION_FORBIDDEN');
    if (!(await roleIn(shopId, userId))) throw new PhoneFailure(404, 'PHONE_WORKER_NOT_FOUND');
  }
  const code = newSecret();
  // The code is after #, which browsers never send to a server.
  const qr = `data:image/png;base64,${(await generateQrPng(`${new URL('/phone', process.env.FRONTEND_URL ?? 'https://app.lasyncro.com').href}#${code}`)).toString('base64')}`;
  const { row, worker, shop } = await withTenant(shopId, async trx => {
    const worker = await trx('users').where({ id: userId, shop_id: shopId }).first('shopify_exclusive_provenance', 'first_name');
    if (!worker) throw new PhoneFailure(404, 'PHONE_WORKER_NOT_FOUND');
    // A Shopify founder without a password can only prove who they are on their own signed-in computer.
    if (delegated && worker.shopify_exclusive_provenance) throw new PhoneFailure(409, 'PHONE_WORKER_NEEDS_OWN_CODE');
    const [created] = await trx('phone_sessions').insert({
      shop_id: shopId, user_id: userId, issued_by: issuer.userId, scope: scope.type,
      ...(scope.type === 'task' ? { task_type: scope.taskType, task_id: scope.taskId } : {}),
      ...(delegated ? {} : { auth_provider: issuer.signIn.provider, verified_until: issuer.signIn.verifiedUntil }),
      code_hash: sha256(code),
    }).returning(['id', 'code_expires_at']);
    return { row: created, worker, shop: await shopOf(trx, shopId) };
  });
  return { id: row.id as string, code, qr, workerId: userId, worker: { firstName: worker.first_name as string | null }, shop, scope,
    expiresAt: row.code_expires_at as Date, secondsLeft: PHONE_POLICY.codeSeconds };
}

async function resolveCode(code: unknown): Promise<{ id: string; shopId: number; userId: number }> {
  if (!isSecret(code)) throw unavailable();
  const { rows: [{ value }] } = await systemTransaction(trx =>
    trx.raw('SELECT public.resolve_phone_code(?) AS value', [sha256(code)]));
  if (!value) throw unavailable();
  return { id: value.id, shopId: value.shop_id, userId: value.user_id };
}

const isDelegated = (s: PhoneSessionRow) => s.user_id !== s.issued_by;
const codeOpen = (s: PhoneSessionRow | undefined): s is PhoneSessionRow =>
  !!s && !s.started_at && !s.ended_at && s.now < s.code_expires_at;

/** Worker and issuer must still have access, and no security cutoff may be newer than the code. */
async function currentRole(s: PhoneSessionRow, since: Date): Promise<string | null> {
  const [role, issuerRole, cutoff] = await Promise.all([roleIn(s.shop_id, s.user_id),
    s.started_at || !isDelegated(s) ? 'not needed' : roleIn(s.shop_id, s.issued_by),
    resolveSessionCutoff(s.shop_id, s.user_id)]);
  return role && issuerRole && !(cutoff && since < cutoff) ? role : null;
}

/** Whose LaSyncro sign-in this phone already holds. Read only: it is never rotated or revoked here. */
async function existingSignIn(token: unknown): Promise<{ userId: number; shopId: number; signIn: SignIn } | null> {
  if (typeof token !== 'string' || !token) return null;
  let claims: JwtPayload;
  try { claims = jwt.verify(token, refreshSecret()) as JwtPayload; } catch { return null; }
  if (typeof claims.session_id !== 'string') return null;
  const tokenHash = sha256(token);
  const found = await resolveRefreshToken({ tokenHash, sessionId: claims.session_id, tokenVersion: claims.token_version ?? 1 });
  if (!found || found.revoked_at || found.expires_at <= new Date()) return null;
  const stored = await withTenant(found.shop_id, trx => trx('refresh_tokens')
    .where({ shop_id: found.shop_id, id: found.id }).first('auth_provider', 'verified_until', 'created_at'));
  const cutoff = await resolveSessionCutoff(found.shop_id, found.user_id);
  if (!stored || (cutoff && stored.created_at < cutoff)) return null;
  return { userId: found.user_id, shopId: found.shop_id,
    signIn: { provider: stored.auth_provider ?? 'password', verifiedUntil: stored.verified_until } };
}

/** The phone's own sign-in, when it proves the worker. Someone else's sign-in is refused, never ignored. */
async function provenBySignIn(s: PhoneSessionRow, token: unknown): Promise<SignIn | null> {
  const existing = await existingSignIn(token);
  if (!existing) return null;
  if (existing.userId !== s.user_id || existing.shopId !== s.shop_id) throw new PhoneFailure(403, 'PHONE_SIGNED_IN_AS_OTHER');
  return existing.signIn;
}

/** Shows what a code is for. Opening it any number of times does not use it up. */
export async function previewPhoneCode(code: unknown, signInToken: unknown) {
  const { id, shopId } = await resolveCode(code);
  const { s, worker, shop } = await withTenant(shopId, async trx => {
    const found = await readPhoneSession(trx, shopId, id);
    if (!codeOpen(found) || found.claim_hash) throw unavailable();
    return { s: found, worker: await trx('users').where({ id: found.user_id }).first('first_name'), shop: await shopOf(trx, shopId) };
  });
  if (!(await currentRole(s, s.created_at))) throw unavailable();
  const proof = !isDelegated(s) ? 'none' : (await provenBySignIn(s, signInToken)) ? 'signed_in' : 'password';
  return { worker: { firstName: worker?.first_name ?? null }, shop, scope: phoneScope(s), proof, expiresAt: s.code_expires_at };
}

/**
 * Checks the worker's password for a code someone else made, and binds the code to this phone. It creates no
 * session and touches no other session. An attempt is counted before the password is compared, so simultaneous
 * guesses cannot exceed the limit.
 */
export async function verifyPhonePassword(code: unknown, password: unknown, signInToken: unknown) {
  if (typeof password !== 'string' || !password || password.length > 72) throw new PhoneFailure(400, 'PHONE_PASSWORD_REQUIRED');
  const { id, shopId, userId } = await resolveCode(code);
  const first = await withTenant(shopId, trx => readPhoneSession(trx, shopId, id));
  if (!codeOpen(first) || !isDelegated(first) || !(await currentRole(first, first.created_at))) throw unavailable();
  await provenBySignIn(first, signInToken);

  const lockOpen = async (trx: Knex.Transaction) => {
    await lockAuthUser(trx, shopId, userId);
    const s = await readPhoneSession(trx, shopId, id, true);
    if (!codeOpen(s) || s.claim_hash) throw unavailable();
    return s;
  };
  const passwordHash = await withTenant(shopId, async trx => {
    const s = await lockOpen(trx);
    if (s.failed_attempts >= PHONE_POLICY.passwordAttempts) throw unavailable();
    const recent = await trx('phone_sessions').where({ shop_id: shopId, user_id: userId })
      .whereRaw('created_at > clock_timestamp() - make_interval(secs => ?)', [PHONE_POLICY.workerPasswordWindowSeconds])
      .sum({ total: 'failed_attempts' }).first();
    if (Number(recent?.total ?? 0) >= PHONE_POLICY.workerPasswordAttempts) throw new PhoneFailure(429, 'PHONE_PASSWORD_LIMIT');
    await trx('phone_sessions').where({ shop_id: shopId, id }).increment('failed_attempts', 1);
    return (await trx('users').where({ id: userId, shop_id: shopId }).first('password_hash')).password_hash as string;
  });
  const correct = await passwordMatches(password, passwordHash);

  const claim = newSecret();
  const attemptsLeft = await withTenant(shopId, async trx => {
    const s = await lockOpen(trx);
    const current = await trx('users').where({ id: userId, shop_id: shopId }).first('password_hash');
    const own = trx('phone_sessions').where({ shop_id: shopId, id });
    if (correct && current.password_hash === passwordHash) {
      await own.update({ claim_hash: sha256(claim), failed_attempts: s.failed_attempts - 1,
        claim_expires_at: trx.raw('clock_timestamp() + make_interval(secs => ?)', [PHONE_POLICY.claimSeconds]) });
      return null;
    }
    const left = PHONE_POLICY.passwordAttempts - s.failed_attempts;
    if (left <= 0) await own.update({ ended_at: dbNow(trx), end_reason: 'password_attempts' });
    return left;
  });
  if (attemptsLeft === null) return { claim };
  if (attemptsLeft <= 0) throw unavailable();
  throw new PhoneFailure(401, 'PHONE_PASSWORD_INCORRECT', { attemptsLeft });
}

// ── Sessions ────────────────────────────────────────────────────────────────

/**
 * Ends a session and every credential it has. The caller must let it commit, and holds the worker lock (a key share is
 * enough when the task itself ended).
 */
export async function endSession(trx: Knex.Transaction, s: Pick<PhoneSessionRow, 'id' | 'shop_id' | 'user_id'>, reason: string) {
  await trx('phone_sessions').where({ shop_id: s.shop_id, id: s.id, ended_at: null })
    .update({ ended_at: dbNow(trx), end_reason: reason });
  await trx('refresh_tokens').where({ shop_id: s.shop_id, user_id: s.user_id, session_id: s.id, revoked_at: null })
    .update({ revoked_at: new Date() });
}

/** Replaces the session's only credential pair. At most one is ever valid. */
async function issueNext(trx: Knex.Transaction, s: PhoneSessionRow, role: string, endsAt: Date, signIn: SignIn,
  change: Record<string, unknown>): Promise<Tokens> {
  await trx('refresh_tokens').where({ shop_id: s.shop_id, user_id: s.user_id, session_id: s.id, revoked_at: null })
    .update({ revoked_at: new Date() });
  const generation = s.token_generation + 1;
  const tokens = await issueAuthTokens({ userId: s.user_id, shopId: s.shop_id, actorType: 'shop_user',
    authProvider: signIn.provider === 'shopify' ? 'shopify' : 'password', verifiedUntil: signIn.verifiedUntil ?? undefined,
    shopRoles: [role], scopes: [], sessionId: s.id, transaction: trx, phone: { generation, endsAt } });
  await trx('phone_sessions').where({ shop_id: s.shop_id, id: s.id }).update({
    ...change, token_generation: generation, current_token_hash: sha256(tokens.refreshToken), token_used_at: null });
  return { ...tokens, endsAt };
}

/**
 * A lost answer may be asked for again only by the same request (its key), only while the credentials it issued
 * are unused and unrevoked, and only within the window. The window runs from the first answer; recovering does
 * not restart it.
 */
async function mayRecover(trx: Knex.Transaction, s: PhoneSessionRow, requestKey: unknown): Promise<boolean> {
  if (s.token_used_at || !s.rotated_at || !matches(requestKey, s.request_key_hash)
    || !withinPhoneWindow(s.rotated_at, s.now, PHONE_POLICY.recoverySeconds)) return false;
  return !!(await trx('refresh_tokens').where({ shop_id: s.shop_id, session_id: s.id,
    token_hash: s.current_token_hash, revoked_at: null }).first('id'));
}
const signInOf = (s: PhoneSessionRow): SignIn => ({ provider: s.auth_provider ?? 'password', verifiedUntil: s.verified_until });

export async function startPhoneSession(input: { code: unknown; requestKey: unknown; claim: unknown; signInToken: unknown }): Promise<Tokens> {
  if (!isSecret(input.requestKey)) throw new PhoneFailure(400, 'PHONE_REQUEST_KEY_REQUIRED');
  const keyHash = sha256(input.requestKey);
  const { id, shopId, userId } = await resolveCode(input.code);
  const first = await withTenant(shopId, trx => readPhoneSession(trx, shopId, id));
  const role = first && await currentRole(first, first.started_at ?? first.created_at);
  if (!first || !role) throw unavailable();
  const phoneSignIn = isDelegated(first) && !first.started_at ? await provenBySignIn(first, input.signInToken) : null;

  const tokens = await withTenant(shopId, async trx => {
    await lockAuthUser(trx, shopId, userId);
    const s = await readPhoneSession(trx, shopId, id, true);
    if (!s || s.ended_at) return null;
    if (s.started_at) {
      // A different phone reusing the code is refused and changes nothing. The phone that started it may
      // recover its lost answer; once it is not allowed to, a repeat is a replay and ends the session.
      if (!matches(input.requestKey, s.request_key_hash)) return null;
      if (phoneSessionEnded(s, s.now) || !(await mayRecover(trx, s, input.requestKey))) {
        await endSession(trx, s, 'replay');
        return null;
      }
      return issueNext(trx, s, role, s.ends_at!, signInOf(s), {});
    }
    let signIn = signInOf(s);
    if (isDelegated(s)) {
      if (s.claim_hash) {
        if (s.now >= s.claim_expires_at!) return null;
        if (!matches(input.claim, s.claim_hash)) throw new PhoneFailure(403, 'PHONE_IDENTITY_REQUIRED');
        signIn = { provider: 'password', verifiedUntil: null };
      } else {
        if (!codeOpen(s)) return null;
        if (!phoneSignIn) throw new PhoneFailure(403, 'PHONE_IDENTITY_REQUIRED');
        signIn = phoneSignIn;
      }
    } else if (!codeOpen(s)) return null;

    const limit = s.now.getTime() + PHONE_POLICY.maxSeconds * 1000;
    const endsAt = new Date(Math.min(limit, signIn.verifiedUntil?.getTime() ?? limit));
    if (endsAt.getTime() <= s.now.getTime() + 1000) return null;
    return issueNext(trx, s, role, endsAt, signIn, { started_at: s.now, last_activity_at: s.now, ends_at: endsAt,
      auth_provider: signIn.provider, verified_until: signIn.verifiedUntil, request_key_hash: keyHash, rotated_at: s.now });
  });
  if (!tokens) throw unavailable();
  return tokens;
}

export async function refreshPhoneSession(token: unknown, requestKey: unknown): Promise<Tokens> {
  if (typeof token !== 'string' || !token) throw sessionOver();
  let claims: JwtPayload;
  try { claims = jwt.verify(token, refreshSecret()) as JwtPayload; } catch { throw sessionOver(); }
  const { phone_session_id: id, shop_id: shopId, user_id: userId } = claims;
  if (typeof id !== 'string' || !Number.isInteger(shopId) || !Number.isInteger(userId)) throw sessionOver();
  const tokenHash = sha256(token);
  const first = await withTenant(shopId, trx => readPhoneSession(trx, shopId, id));
  if (!first?.started_at || first.user_id !== userId) throw sessionOver();
  const role = await currentRole(first, first.started_at);

  const tokens = await withTenant(shopId, async trx => {
    await lockAuthUser(trx, shopId, userId);
    const s = await readPhoneSession(trx, shopId, id, true);
    // The end of a task ends its session, and the phone may not have heard of it. Tell only that phone why.
    if (['task_completed', 'task_cancelled'].includes(s?.end_reason ?? '') && tokenHash === s!.current_token_hash) {
      throw sessionOver({ reason: s!.end_reason });
    }
    if (!s || s.ended_at) return null;
    // Return, not throw: ending the session must commit.
    const over = phoneSessionEnded(s, s.now) ?? (role ? null : 'access_removed');
    if (over) { await endSession(trx, s, over); return null; }
    if (tokenHash === s.current_token_hash) {
      if (!(await trx('refresh_tokens').where({ shop_id: shopId, session_id: id, token_hash: tokenHash, revoked_at: null }).first('id'))) {
        await endSession(trx, s, 'revoked');
        return null;
      }
      if (!isSecret(requestKey)) throw new PhoneFailure(400, 'PHONE_REQUEST_KEY_REQUIRED');
      return issueNext(trx, s, role!, s.ends_at!, signInOf(s), {
        previous_token_hash: tokenHash, request_key_hash: sha256(requestKey), rotated_at: s.now });
    }
    if (tokenHash === s.previous_token_hash && await mayRecover(trx, s, requestKey)) {
      return issueNext(trx, s, role!, s.ends_at!, signInOf(s), {});
    }
    await endSession(trx, s, 'replay');
    return null;
  });
  if (!tokens) throw sessionOver();
  return tokens;
}

export async function describePhoneSession(shopId: number, id: string) {
  return withTenant(shopId, async trx => {
    const s = await readPhoneSession(trx, shopId, id);
    if (!s || phoneSessionEnded(s, s.now)) throw sessionOver();
    const worker = await trx('users').where({ id: s.user_id }).first('first_name');
    return { id: s.id, shopId: s.shop_id, worker: { id: s.user_id, firstName: worker?.first_name ?? null }, scope: phoneScope(s),
      endsAt: s.ends_at!, idleEndsAt: new Date(s.last_activity_at!.getTime() + PHONE_POLICY.idleSeconds * 1000) };
  });
}

/** Called for something the worker did, never by polling or refreshing. */
export async function recordPhoneActivity(shopId: number, id: string): Promise<void> {
  const touched = await withTenant(shopId, trx => trx('phone_sessions').where({ shop_id: shopId, id, ended_at: null })
    .whereRaw('ends_at > clock_timestamp() AND last_activity_at > clock_timestamp() - make_interval(secs => ?)', [PHONE_POLICY.idleSeconds])
    .update({ last_activity_at: dbNow(trx) }));
  if (touched !== 1) throw sessionOver();
}

const notFound = () => new PhoneFailure(404, 'PHONE_SESSION_NOT_FOUND');
const isSessionId = (id: unknown): id is string => typeof id === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

/** The computer's view of a code it made, for its issuer only. 'confirmed': the worker's password was accepted, Start was not tapped. */
export async function describePhoneCode(actor: { shopId: number; userId: number }, id: unknown) {
  if (!isSessionId(id)) throw notFound();
  const s = await withTenant(actor.shopId, trx => readPhoneSession(trx, actor.shopId, id));
  if (s?.issued_by !== actor.userId) throw notFound();
  if (s.started_at) return { state: 'started' as const };
  if (!s.ended_at && s.claim_expires_at && s.now < s.claim_expires_at) return { state: 'confirmed' as const };
  return { state: codeOpen(s) && !s.claim_hash ? 'waiting' as const : 'over' as const };
}

/** Stops a code nobody has started. Unlike endPhoneSession it never ends a phone that got there first, and says so. */
export async function cancelPhoneCode(actor: { shopId: number; userId: number }, id: unknown): Promise<{ cancelled: boolean }> {
  if (!isSessionId(id)) throw notFound();
  const { shopId } = actor;
  const s = await withTenant(shopId, trx => readPhoneSession(trx, shopId, id));
  if (s?.issued_by !== actor.userId) throw notFound();
  return withTenant(shopId, async trx => {
    await lockAuthUser(trx, shopId, s.user_id);
    const current = await readPhoneSession(trx, shopId, id, true);
    if (!current || current.started_at) return { cancelled: false };
    await endSession(trx, current, 'cancelled');
    return { cancelled: true };
  });
}

/** Stops a code or session: by its worker, whoever made it, or someone who manages the team. */
export async function endPhoneSession(actor: { shopId: number; userId: number; roles: string[] }, id: unknown, reason: string): Promise<void> {
  if (!isSessionId(id)) throw notFound();
  const { shopId } = actor;
  const s = await withTenant(shopId, trx => readPhoneSession(trx, shopId, id));
  if (!s) throw notFound();
  if (s.user_id !== actor.userId && s.issued_by !== actor.userId && !(await mayDelegate(shopId, actor.roles))) throw notFound();
  await withTenant(shopId, async trx => {
    await lockAuthUser(trx, shopId, s.user_id);
    await endSession(trx, s, reason);
  });
}

/** Runs inside the password-reset transaction, which already holds the user lock and revokes their tokens. */
export async function endPhoneSessionsOnPasswordReset(trx: Knex.Transaction, shopId: number, userId: number): Promise<void> {
  await trx('phone_sessions').where({ shop_id: shopId, ended_at: null })
    .where(q => q.where({ user_id: userId }).orWhere(own => own.where({ issued_by: userId, started_at: null })))
    .update({ ended_at: dbNow(trx), end_reason: 'password_reset' });
}
