/**
 * GH-1392 S2.1 — phone session foundation. Run through scripts/ci/local-integration.sh.
 * Covers ratified cases R1–R11, R16, R22–R28 at the real createApp() boundary with forced RLS (R21 is
 * tests/integration/migrations/phone-sessions-0291.migration.test.ts).
 * Races park both requests on the worker's row lock and prove the overlap before release; no sleeps as proof.
 */
import crypto from 'crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import knexFactory from 'knex';
import { createApp } from 'api-src/bootstrap/express';
import db, { setTenantContext, systemTransaction, withTenant } from '@lasyncro/backend-core/db.js';
import { createTenantShop } from '@lasyncro/backend-core/services/pre-tenant.service.js';
import { issueAuthTokens } from 'api-src/api/auth/token.service';

jest.setTimeout(60_000);
const app = createApp();
const admin = knexFactory({ client: 'pg', pool: { min: 0, max: 4 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD } });
afterAll(async () => { await admin.destroy(); await db.destroy(); });

const PASSWORD = 'phone-1392-synthetic-password';
const PHONE = '/api/v1/phone';
const HOUR = 3600;
type Role = 'owner' | 'admin' | 'operator';
type Person = { shopId: number; userId: number; email: string; role: Role };
type Issued = { id: string; code: string };
type Phone = Issued & { access: string; refresh: string; key: string };

let ip = 0;
const nextIp = () => { ip += 1; return `10.139.${Math.floor(ip / 250)}.${(ip % 250) + 1}`; };
const newKey = () => crypto.randomBytes(32).toString('base64url');
const post = (path: string, body: object = {}) =>
  request(app).post(path).set('X-Forwarded-For', nextIp()).send(body);
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function newShop(): Promise<number> {
  return systemTransaction(async trx => {
    const id = await createTenantShop(trx, `phone-1392-${crypto.randomUUID()}`);
    await setTenantContext(trx, id);
    return id;
  });
}
async function person(shopId: number, role: Role, appStore = false): Promise<Person> {
  const email = appStore ? `shopify-install+${crypto.randomUUID()}@lasyncro.internal` : `phone-1392-${crypto.randomUUID()}@test.invalid`;
  const password_hash = await bcrypt.hash(PASSWORD, 4);
  return withTenant(shopId, async trx => {
    const [user] = await trx('users').insert({ shop_id: shopId, email, password_hash, first_name: 'Synthetic', role,
      ...(appStore ? { entry_channel: 'shopify_app_store' } : {}) }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role });
    return { shopId, userId: Number(user.id), email, role };
  });
}
async function founder(shopId: number): Promise<Person> {
  // Provenance is trigger-owned: only an App Store install creates it.
  const f = await person(shopId, 'owner', true);
  expect(await admin('users').where({ id: f.userId }).first('shopify_exclusive_provenance')).toEqual({ shopify_exclusive_provenance: true });
  return f;
}
const computer = (p: Person, shopifyUntil?: Date) => issueAuthTokens({ userId: p.userId, shopId: p.shopId,
  actorType: 'shop_user', authProvider: shopifyUntil ? 'shopify' : 'password', verifiedUntil: shopifyUntil,
  shopRoles: [p.role], scopes: [], tokenVersion: 1 });

const requestCode = (access: string, body: object = {}) =>
  post(`${PHONE}/codes`, { scope: { type: 'all' }, ...body }).set(bearer(access));
async function code(access: string, body: object = {}): Promise<Issued> {
  const res = await requestCode(access, body);
  expect(res.status).toBe(201);
  return { id: res.body.id, code: res.body.code };
}
const cookies = (res: request.Response): string[] => ([] as string[]).concat((res.headers['set-cookie'] as unknown as string[]) ?? []);
const cookieValue = (res: request.Response, name: string): string | null =>
  cookies(res).find(c => c.startsWith(`${name}=`))?.split(';')[0].slice(name.length + 1) || null;
const start = (c: string, requestKey: string | undefined, cookie = '') => {
  const req = post(`${PHONE}/sessions/start`, { code: c, requestKey });
  return cookie ? req.set('Cookie', cookie) : req;
};
const refresh = (token: string, requestKey?: string) =>
  post(`${PHONE}/sessions/refresh`, { requestKey }).set('Cookie', `phoneRefreshToken=${token}`);
const session = (access: string) => request(app).get(`${PHONE}/session`).set(bearer(access));

/** The worker's own computer issues the code and their phone starts it. */
async function phoneFor(p: Person, scope: object = { type: 'all' }): Promise<Phone> {
  const { accessToken } = await computer(p);
  const issued = await code(accessToken, { scope });
  const key = newKey();
  const res = await start(issued.code, key);
  expect(res.status).toBe(201);
  return { ...issued, key, access: res.body.accessToken, refresh: cookieValue(res, 'phoneRefreshToken')! };
}
const row = (id: string) => admin('phone_sessions').where({ id }).first();
const activeTokens = async (id: string) => admin('refresh_tokens').where({ session_id: id, revoked_at: null });
const setAgo = (id: string, ages: Record<string, number>) => admin('phone_sessions').where({ id }).update(
  Object.fromEntries(Object.entries(ages).map(([column, seconds]) =>
    [column, admin.raw(`now() - make_interval(secs => ?)`, [seconds])])));
const policy = () => jest.requireActual('@lasyncro/backend-core/services/phone-session.service.js');

/** Fires both requests while the row is locked (the worker's, by default), proves both wait on it, then releases. */
async function race(id: number | string, fire: Array<() => PromiseLike<request.Response>>, table = 'users') {
  const trx = await admin.transaction();
  await trx.raw('SELECT id FROM ?? WHERE id = ? FOR UPDATE', [table, id]);
  const pid = Number((await trx.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
  const pending = fire.map(f => Promise.resolve(f()));
  let parked = 0;
  for (let i = 0; i < 400 && parked < fire.length; i++) {
    const { rows } = await admin.raw(`WITH RECURSIVE chain(pid) AS (
        SELECT a.pid FROM pg_stat_activity a WHERE ? = ANY(pg_blocking_pids(a.pid))
        UNION SELECT a.pid FROM pg_stat_activity a JOIN chain c ON c.pid = ANY(pg_blocking_pids(a.pid)))
      SELECT count(DISTINCT pid)::int AS n FROM chain`, [pid]);
    parked = rows[0].n;
    if (parked < fire.length) await new Promise(r => setTimeout(r, 25));
  }
  await trx.commit();
  const responses = await Promise.all(pending);
  expect(parked).toBe(fire.length);
  return responses;
}
const statuses = (responses: request.Response[]) => responses.map(r => r.status).sort();

describe('codes', () => {
  it('R1 opening a code, even repeatedly, does not use it up and reveals no contact details', async () => {
    const worker = await person(await newShop(), 'operator');
    const issued = await code((await computer(worker)).accessToken);
    for (let i = 0; i < 2; i++) {
      const res = await post(`${PHONE}/codes/preview`, { code: issued.code });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ proof: 'none', scope: { type: 'all' }, worker: { firstName: 'Synthetic' } });
      expect(JSON.stringify(res.body)).not.toContain(worker.email);
    }
    expect((await start(issued.code, newKey())).status).toBe(201);
  });

  it('stores only a hash of the code and sets an isolated phone cookie', async () => {
    const worker = await person(await newShop(), 'operator');
    const issued = await code((await computer(worker)).accessToken);
    const key = newKey();
    const res = await start(issued.code, key);
    expect(res.status).toBe(201);
    const stored = JSON.stringify(await row(issued.id));
    for (const secret of [issued.code, key, cookieValue(res, 'phoneRefreshToken')!]) expect(stored).not.toContain(secret);
    const header = cookies(res).find(c => c.startsWith('phoneRefreshToken='))!;
    expect(header).toMatch(/Path=\/api\/v1\/phone(;|$)/);
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/SameSite=Strict/);
    expect(cookies(res).some(c => c.startsWith('refreshToken='))).toBe(false);
    expect(Object.keys(res.body)).not.toContain('refreshToken');
  });

  it('R2 two simultaneous Starts from different phones give exactly one session', async () => {
    const worker = await person(await newShop(), 'operator');
    const issued = await code((await computer(worker)).accessToken);
    const responses = await race(worker.userId, [() => start(issued.code, newKey()), () => start(issued.code, newKey())]);
    expect(statuses(responses)).toEqual([201, 410]);
    expect(await activeTokens(issued.id)).toHaveLength(1);
    expect((await session(responses.find(r => r.status === 201)!.body.accessToken)).status).toBe(200);
  });

  it('R3 refuses a used, expired or altered code, and expires at exactly 120 seconds', async () => {
    const worker = await person(await newShop(), 'operator');
    const { accessToken } = await computer(worker);
    const used = await phoneFor(worker);
    expect((await start(used.code, newKey())).status).toBe(410);
    const altered = await code(accessToken);
    const swapped = `${altered.code[0] === 'A' ? 'B' : 'A'}${altered.code.slice(1)}`;
    expect((await start(swapped, newKey())).status).toBe(410);
    const near = await code(accessToken);
    await setAgo(near.id, { created_at: 110, code_expires_at: -10 });
    expect((await start(near.code, newKey())).status).toBe(201);
    const expired = await code(accessToken);
    await setAgo(expired.id, { created_at: 120, code_expires_at: 0 });
    expect((await post(`${PHONE}/codes/preview`, { code: expired.code })).status).toBe(410);
    expect((await start(expired.code, newKey())).status).toBe(410);

    const { PHONE_POLICY, withinPhoneWindow } = policy();
    expect(PHONE_POLICY).toMatchObject({ codeSeconds: 120, idleSeconds: 1800, maxSeconds: 12 * HOUR, recoverySeconds: 60 });
    const t = Date.now();
    expect([119_999, 120_000, 120_001].map(ms => withinPhoneWindow(new Date(t - ms), new Date(t), 120))).toEqual([true, false, false]);
  });

  it('R4 a code cannot cross shops: neither issued for, nor ended by, another shop', async () => {
    const [shopA, shopB] = [await newShop(), await newShop()];
    const [ownerA, ownerB, workerB] = [await person(shopA, 'owner'), await person(shopB, 'owner'), await person(shopB, 'operator')];
    const { accessToken } = await computer(ownerA);
    expect((await requestCode(accessToken, { workerId: workerB.userId })).status).toBe(404);
    const phone = await phoneFor(workerB);
    expect((await post(`${PHONE}/sessions/${phone.id}/end`).set(bearer(accessToken))).status).toBe(404);
    expect((await session(phone.access)).status).toBe(200);
    // A phone token whose shop is swapped is refused even when correctly signed.
    const claims = jwt.decode(phone.access) as jwt.JwtPayload;
    const forged = jwt.sign({ ...claims, shop_id: shopA }, process.env.JWT_SECRET!);
    expect([401, 403]).toContain((await session(forged)).status);
    expect((await post(`${PHONE}/sessions/${phone.id}/end`).set(bearer((await computer(ownerB)).accessToken))).status).toBe(200);
  });

  it('R5 a removed worker is refused before Start and during the session', async () => {
    const worker = await person(await newShop(), 'operator');
    const pending = await code((await computer(worker)).accessToken);
    const phone = await phoneFor(worker);
    await admin('shop_memberships').where({ user_id: worker.userId }).update({ revoked_at: new Date() });
    expect((await start(pending.code, newKey())).status).toBe(410);
    expect((await session(phone.access)).status).toBe(403);
    expect((await refresh(phone.refresh, newKey())).status).toBe(401);
    expect(await activeTokens(phone.id)).toHaveLength(0);
  });

  it('R26 operators issue only for themselves; owners and admins may choose a worker', async () => {
    const shopId = await newShop();
    const [owner, manager, operator, other] = [await person(shopId, 'owner'), await person(shopId, 'admin'),
      await person(shopId, 'operator'), await person(shopId, 'operator')];
    const refused = await requestCode((await computer(operator)).accessToken, { workerId: other.userId });
    expect(refused.status).toBe(403);
    expect((await requestCode((await computer(operator)).accessToken, { workerId: operator.userId })).status).toBe(201);
    for (const issuer of [owner, manager]) {
      expect((await requestCode((await computer(issuer)).accessToken, { workerId: other.userId })).status).toBe(201);
    }
    expect((await post(`${PHONE}/codes`, { scope: { type: 'all' } })).status).toBe(401);
    for (const scope of [undefined, { type: 'task' }, { type: 'task', taskType: 'Pick!', taskId: 'x' }, { type: 'warehouse' }]) {
      expect((await requestCode((await computer(operator)).accessToken, { scope })).status).toBe(400);
    }
  });
});

describe('separate computer and phone sign-ins', () => {
  it('R6 computer sign-in and sign-out leave the phone working; phone Start leaves the computer signed in', async () => {
    const worker = await person(await newShop(), 'operator');
    const desktop = await computer(worker);
    const issued = await code(desktop.accessToken);
    const key = newKey();
    const started = await start(issued.code, key);
    expect(started.status).toBe(201);
    const kept = await post('/api/v1/auth/refresh_token').set('Cookie', `refreshToken=${desktop.refreshToken}`);
    expect(kept.status).toBe(200);
    const login = await post('/api/v1/auth/login', { email: worker.email, password: PASSWORD });
    expect(login.status).toBe(200);
    expect((await session(started.body.accessToken)).status).toBe(200);
    expect((await post('/api/v1/auth/logout', { refreshToken: login.body.refreshToken })).status).toBe(204);
    const refreshed = await refresh(cookieValue(started, 'phoneRefreshToken')!, newKey());
    expect(refreshed.status).toBe(200);
    expect((await session(refreshed.body.accessToken)).status).toBe(200);
  });

  it('R7 a password reset ends the phone session and voids waiting codes', async () => {
    const shopId = await newShop();
    const [worker, owner] = [await person(shopId, 'operator'), await person(shopId, 'owner')];
    const phone = await phoneFor(worker);
    const waiting = await code((await computer(worker)).accessToken);
    const unrelated = await phoneFor(owner);
    const token = crypto.randomUUID();
    await admin('users').where({ id: worker.userId }).update({ password_reset_token: token,
      password_reset_expires_at: new Date(Date.now() + 60_000) });
    expect((await post('/api/v1/auth/reset-password', { token, password: `${PASSWORD}-new` })).status).toBe(200);
    expect((await session(phone.access)).status).toBe(401);
    expect((await refresh(phone.refresh, newKey())).status).toBe(401);
    expect((await start(waiting.code, newKey())).status).toBe(410);
    expect((await session(unrelated.access)).status).toBe(200);
  });

  it('R7 a security cutoff ends the phone session and voids waiting codes', async () => {
    const worker = await person(await newShop(), 'operator');
    const phone = await phoneFor(worker);
    const waiting = await code((await computer(worker)).accessToken);
    await admin('auth_session_cutoffs').insert({ shop_id: worker.shopId, user_id: worker.userId, reason: 'synthetic',
      sessions_valid_after: new Date(Date.now() + 1000) });
    expect((await session(phone.access)).status).toBe(401);
    expect((await refresh(phone.refresh, newKey())).status).toBe(401);
    expect((await start(waiting.code, newKey())).status).toBe(410);
  });

  it('R28 phone tokens are refused by the normal refresh and the reverse, without touching either session', async () => {
    const worker = await person(await newShop(), 'operator');
    const desktop = await computer(worker);
    const phone = await phoneFor(worker);
    for (const attempt of [post('/api/v1/auth/refresh_token', { refreshToken: phone.refresh }),
      post('/api/v1/auth/refresh_token').set('Cookie', `refreshToken=${phone.refresh}`),
      refresh(desktop.refreshToken, newKey())]) expect((await attempt).status).toBe(401);
    expect((await session(desktop.accessToken)).status).toBe(403);
    expect((await refresh(phone.refresh, newKey())).status).toBe(200);
    expect((await post('/api/v1/auth/refresh_token', { refreshToken: desktop.refreshToken })).status).toBe(200);
  });
});

describe('limits and revocation', () => {
  it('R8 ends at 30 minutes idle; reading status and refreshing do not extend it', async () => {
    const worker = await person(await newShop(), 'operator');
    const phone = await phoneFor(worker);
    await setAgo(phone.id, { last_activity_at: 1790 });
    const before = (await row(phone.id)).last_activity_at;
    expect((await session(phone.access)).status).toBe(200);
    const refreshed = await refresh(phone.refresh, newKey());
    expect(refreshed.status).toBe(200);
    expect((await row(phone.id)).last_activity_at).toEqual(before);
    await setAgo(phone.id, { last_activity_at: 1800 });
    expect((await session(refreshed.body.accessToken)).status).toBe(401);
    expect((await post(`${PHONE}/session/activity`).set(bearer(refreshed.body.accessToken))).status).toBe(401);
    expect((await refresh(cookieValue(refreshed, 'phoneRefreshToken')!, newKey())).status).toBe(401);
    expect(await activeTokens(phone.id)).toHaveLength(0);
  });

  it('R8 the worker\'s own activity extends the idle limit', async () => {
    const worker = await person(await newShop(), 'operator');
    const phone = await phoneFor(worker);
    await setAgo(phone.id, { last_activity_at: 1790 });
    expect((await post(`${PHONE}/session/activity`).set(bearer(phone.access))).status).toBe(200);
    expect(Date.now() - new Date((await row(phone.id)).last_activity_at).getTime()).toBeLessThan(60_000);
  });

  it('R8 ends at 12 hours in total whatever the activity, and no token outlives it', async () => {
    const worker = await person(await newShop(), 'operator');
    const phone = await phoneFor(worker);
    await setAgo(phone.id, { started_at: 12 * HOUR - 300, ends_at: -300, last_activity_at: 0 });
    const late = await refresh(phone.refresh, newKey());
    expect(late.status).toBe(200);
    for (const token of [late.body.accessToken, cookieValue(late, 'phoneRefreshToken')!]) {
      expect((jwt.decode(token) as jwt.JwtPayload).exp! * 1000).toBeLessThanOrEqual(Date.now() + 301_000);
    }
    await setAgo(phone.id, { started_at: 12 * HOUR, ends_at: 0, last_activity_at: 0 });
    expect((await session(late.body.accessToken)).status).toBe(401);
    expect((await refresh(cookieValue(late, 'phoneRefreshToken')!, newKey())).status).toBe(401);

    const { phoneSessionEnded } = policy();
    const now = new Date();
    const at = (idleMs: number, leftMs: number) => phoneSessionEnded({ started_at: now, ended_at: null,
      last_activity_at: new Date(now.getTime() - idleMs), ends_at: new Date(now.getTime() + leftMs) }, now);
    expect([1_799_999, 1_800_000, 1_800_001].map(ms => at(ms, 1000))).toEqual([null, 'idle', 'idle']);
    expect([1, 0, -1].map(ms => at(0, ms))).toEqual([null, 'time_limit', 'time_limit']);
  });

  it('R9 stop on the phone, and take back on the computer, refuse the very next request', async () => {
    const shopId = await newShop();
    const [owner, worker, other] = [await person(shopId, 'owner'), await person(shopId, 'operator'), await person(shopId, 'operator')];
    const stopped = await phoneFor(worker);
    expect((await post(`${PHONE}/session/end`).set(bearer(stopped.access))).status).toBe(200);
    expect((await session(stopped.access)).status).toBe(401);
    expect((await refresh(stopped.refresh, newKey())).status).toBe(401);

    for (const by of [worker, owner]) {
      const phone = await phoneFor(worker);
      const colleague = await post(`${PHONE}/sessions/${phone.id}/end`).set(bearer((await computer(other)).accessToken));
      expect(colleague.status).toBe(404);
      expect((await session(phone.access)).status).toBe(200);
      expect((await post(`${PHONE}/sessions/${phone.id}/end`).set(bearer((await computer(by)).accessToken))).status).toBe(200);
      expect((await session(phone.access)).status).toBe(401);
      expect(await activeTokens(phone.id)).toHaveLength(0);
    }
  });
});

describe('removing a worker is permanent for their phone sessions', () => {
  const remove = async (by: Person, userId: number) =>
    request(app).delete(`/api/v1/members/${userId}`).set(bearer((await computer(by)).accessToken));
  const addBack = (userId: number) => admin('shop_memberships').where({ user_id: userId }).update({ revoked_at: null });

  it('adding a worker back never revives an earlier session or waiting code; a new code works', async () => {
    const shopId = await newShop();
    const [owner, worker, manager, other] = [await person(shopId, 'owner'), await person(shopId, 'operator'),
      await person(shopId, 'admin'), await person(shopId, 'operator')];
    const phone = await phoneFor(worker);
    const waiting = await code((await computer(worker)).accessToken);
    const delegated = await code((await computer(manager)).accessToken, { workerId: other.userId });
    const colleague = await phoneFor(other);
    for (const userId of [worker.userId, manager.userId]) {
      expect((await remove(owner, userId)).status).toBe(200);
      expect(await addBack(userId)).toBe(1);
    }
    expect((await session(phone.access)).status).toBe(401);
    expect(await activeTokens(phone.id)).toHaveLength(0);
    expect((await refresh(phone.refresh, newKey())).status).toBe(401);
    expect(await row(phone.id)).toMatchObject({ end_reason: 'access_removed' });
    expect((await start(waiting.code, newKey())).status).toBe(410);
    const own = `refreshToken=${(await computer(other)).refreshToken}`;
    expect((await start(delegated.code, newKey(), own)).status).toBe(410);
    // Nobody else is signed out, and access given back works through a new code.
    expect((await session(colleague.access)).status).toBe(200);
    expect((await session((await phoneFor(worker)).access)).status).toBe(200);
  });

  it('a Start racing the removal leaves no session to revive', async () => {
    const shopId = await newShop();
    const [owner, worker] = [await person(shopId, 'owner'), await person(shopId, 'operator')];
    const issued = await code((await computer(worker)).accessToken);
    const ownerAccess = (await computer(owner)).accessToken;
    const [started, removed] = await race(issued.id, [() => start(issued.code, newKey()),
      () => request(app).delete(`/api/v1/members/${worker.userId}`).set(bearer(ownerAccess))], 'phone_sessions');
    expect(removed.status).toBe(200);
    expect(await addBack(worker.userId)).toBe(1);
    if (started.status === 201) expect((await session(started.body.accessToken)).status).toBe(401);
    else expect(started.status).toBe(410);
    expect(await activeTokens(issued.id)).toHaveLength(0);
    expect((await row(issued.id)).ended_at).not.toBeNull();
  });
});

/**
 * Seven older sign-in suites cannot load (server.ts import.meta under Jest). These are the invariants they state
 * that no loadable suite covered; the rest are in auth-session-01, auth-login-reset-race and auth-admission-01.
 */
describe('computer sign-in invariants from the suites that cannot load', () => {
  const login = (p: Person) => post('/api/v1/auth/login', { email: p.email, password: PASSWORD });
  const noSession = (res: request.Response) => {
    expect(res.body.accessToken).toBeUndefined();
    expect(cookieValue(res, 'refreshToken')).toBeNull();
  };

  it('signing in without an active membership is refused', async () => {
    const worker = await person(await newShop(), 'operator');
    await admin('shop_memberships').where({ user_id: worker.userId }).update({ revoked_at: new Date() });
    const res = await login(worker);
    expect([res.status, res.body.error]).toEqual([403, 'NO_ACTIVE_SHOP_MEMBERSHIP']);
    noSession(res);
  });

  it('signing in with two active memberships fails closed', async () => {
    const worker = await person(await newShop(), 'operator');
    await admin('shop_memberships').insert({ shop_id: await newShop(), user_id: worker.userId, role: 'operator' });
    const res = await login(worker);
    expect(res.status).toBe(500);
    expect(res.body.error).toContain('SHOP_RESOLUTION_INVARIANT_VIOLATION');
    noSession(res);
  });

  it.each(['membership', 'user'])('refresh is refused once the %s is gone', async gone => {
    const worker = await person(await newShop(), 'operator');
    const { refreshToken } = await computer(worker);
    if (gone === 'membership') await admin('shop_memberships').where({ user_id: worker.userId }).update({ revoked_at: new Date() });
    else await admin('users').where({ id: worker.userId }).del();
    const res = await post('/api/v1/auth/refresh_token').set('Cookie', `refreshToken=${refreshToken}`);
    expect(res.status).toBe(gone === 'membership' ? 403 : 401);
    noSession(res);
  });

  it('a stale Authorization header does not block signing in', async () => {
    const worker = await person(await newShop(), 'operator');
    const res = await login(worker).set(bearer('not.a.token'));
    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(worker.userId);
  });
});

describe('deny by default', () => {
  const uuid = crypto.randomUUID();
  it('R10 an owner\'s phone session is refused billing, team, write-off and new codes', async () => {
    const owner = await person(await newShop(), 'owner');
    const { accessToken } = await computer(owner);
    expect((await request(app).get('/api/v1/members').set(bearer(accessToken))).status).toBe(200);
    const phone = await phoneFor(owner);
    const attempts = [
      request(app).get('/api/v1/members'), request(app).post('/api/v1/members').send({}),
      request(app).get('/api/v1/billing/subscription'), request(app).post('/api/v1/billing/manage').send({}),
      request(app).post(`/api/v1/wms/problem-bin/incidents/${uuid}/write-off`).send({}),
      request(app).post(`${PHONE}/codes`).send({ scope: { type: 'all' } }),
      request(app).post(`${PHONE}/sessions/${phone.id}/end`).send({}),
      request(app).get(`${PHONE}/session/`), request(app).get('/api/v1/PHONE/session'),
    ];
    for (const attempt of attempts) {
      const res = await attempt.set(bearer(phone.access));
      expect([res.status, res.body.error]).toEqual([403, 'PHONE_ROUTE_FORBIDDEN']);
    }
  });

  it('R11 a task session has no task authority yet: every task route is refused and no lock exists', async () => {
    const owner = await person(await newShop(), 'owner');
    const phone = await phoneFor(owner, { type: 'task', taskType: 'pick', taskId: uuid });
    expect((await session(phone.access)).body).toMatchObject({ scope: { type: 'task', taskType: 'pick', taskId: uuid } });
    for (const attempt of [request(app).get('/api/v1/orders'), request(app).get('/api/v1/wms/problem-solvers'),
      request(app).post(`/api/v1/wms/recount-tasks/${uuid}/operations/${uuid}/resolve`).send({}),
      request(app).get(`/api/v1/wms/recount-tasks/${uuid}/operations/${uuid}`)]) {
      const res = await attempt.set(bearer(phone.access));
      expect([res.status, res.body.error]).toEqual([403, 'PHONE_ROUTE_FORBIDDEN']);
    }
    expect(await admin('task_device_locks').where({ shop_id: owner.shopId })).toEqual([]);
    await expect(withTenant(owner.shopId, trx => trx('task_device_locks').insert({ shop_id: owner.shopId,
      task_type: 'pick', task_id: uuid, phone_session_id: phone.id }))).rejects.toMatchObject({ code: '42501' });
  });
});

describe('lost answers and replay (R16, R27)', () => {
  it('a lost refresh answer recovers with the same key, and only one new credential is valid', async () => {
    const phone = await phoneFor(await person(await newShop(), 'operator'));
    const key = newKey();
    const lost = await refresh(phone.refresh, key);
    expect(lost.status).toBe(200);
    const recovered = await refresh(phone.refresh, key);
    expect(recovered.status).toBe(200);
    expect(cookieValue(recovered, 'phoneRefreshToken')).not.toBe(cookieValue(lost, 'phoneRefreshToken'));
    expect(await activeTokens(phone.id)).toHaveLength(1);
    expect((await session(lost.body.accessToken)).status).toBe(401);
    expect((await session(recovered.body.accessToken)).status).toBe(200);
  });

  it('a lost Start answer recovers with the same key, and only one new credential is valid', async () => {
    const worker = await person(await newShop(), 'operator');
    const issued = await code((await computer(worker)).accessToken);
    const key = newKey();
    const lost = await start(issued.code, key);
    const recovered = await start(issued.code, key);
    expect([lost.status, recovered.status]).toEqual([201, 201]);
    expect(await activeTokens(issued.id)).toHaveLength(1);
    expect((await session(lost.body.accessToken)).status).toBe(401);
    expect((await session(recovered.body.accessToken)).status).toBe(200);
  });

  it('concurrent refreshes with one key leave exactly one valid credential', async () => {
    const worker = await person(await newShop(), 'operator');
    const phone = await phoneFor(worker);
    const key = newKey();
    const responses = await race(worker.userId, [() => refresh(phone.refresh, key), () => refresh(phone.refresh, key)]);
    expect(statuses(responses)).toEqual([200, 200]);
    expect(await activeTokens(phone.id)).toHaveLength(1);
    const works: number[] = [];
    for (const res of responses) works.push((await session(res.body.accessToken)).status);
    expect(works.sort()).toEqual([200, 401]);
  });

  it('concurrent Starts with one key leave exactly one valid credential', async () => {
    const worker = await person(await newShop(), 'operator');
    const issued = await code((await computer(worker)).accessToken);
    const key = newKey();
    const responses = await race(worker.userId, [() => start(issued.code, key), () => start(issued.code, key)]);
    expect(statuses(responses)).toEqual([201, 201]);
    expect(await activeTokens(issued.id)).toHaveLength(1);
    const works: number[] = [];
    for (const res of responses) works.push((await session(res.body.accessToken)).status);
    expect(works.sort()).toEqual([200, 401]);
  });

  it('concurrent refreshes with different keys are a replay: no credential survives', async () => {
    const worker = await person(await newShop(), 'operator');
    const phone = await phoneFor(worker);
    const responses = await race(worker.userId, [() => refresh(phone.refresh, newKey()), () => refresh(phone.refresh, newKey())]);
    expect(statuses(responses)).toEqual([200, 401]);
    expect(await activeTokens(phone.id)).toHaveLength(0);
    expect((await session(responses.find(r => r.status === 200)!.body.accessToken)).status).toBe(401);
  });

  it('first use of the new token racing its recovery: only one of them succeeds', async () => {
    const phone = await phoneFor(await person(await newShop(), 'operator'));
    const key = newKey();
    const lost = await refresh(phone.refresh, key);
    const [used, recovered] = await race(phone.id, [() => session(lost.body.accessToken), () => refresh(phone.refresh, key)], 'phone_sessions');
    const after = await row(phone.id);
    if (recovered.status === 200) {
      expect([used.status, after.token_used_at, after.ended_at]).toEqual([401, null, null]);
      expect(await activeTokens(phone.id)).toHaveLength(1);
    } else {
      // The use came first, so the repeat was a replay and ended the session.
      expect([recovered.status, after.end_reason]).toEqual([401, 'replay']);
      expect(after.token_used_at).not.toBeNull();
      expect(await activeTokens(phone.id)).toHaveLength(0);
    }
  });

  it('the recovery window is 60 seconds from the first answer and recovering does not extend it', async () => {
    const phone = await phoneFor(await person(await newShop(), 'operator'));
    const key = newKey();
    expect((await refresh(phone.refresh, key)).status).toBe(200);
    await setAgo(phone.id, { rotated_at: 50 });
    const anchor = (await row(phone.id)).rotated_at;
    expect((await refresh(phone.refresh, key)).status).toBe(200);
    expect((await row(phone.id)).rotated_at).toEqual(anchor);
    await setAgo(phone.id, { rotated_at: 60 });
    expect((await refresh(phone.refresh, key)).status).toBe(401);
    expect(await activeTokens(phone.id)).toHaveLength(0);
    const { withinPhoneWindow } = policy();
    const t = Date.now();
    expect([59_999, 60_000, 60_001].map(ms => withinPhoneWindow(new Date(t - ms), new Date(t), 60))).toEqual([true, false, false]);
  });

  it('a lost Start answer cannot be recovered after the window', async () => {
    const worker = await person(await newShop(), 'operator');
    const issued = await code((await computer(worker)).accessToken);
    const key = newKey();
    expect((await start(issued.code, key)).status).toBe(201);
    await setAgo(issued.id, { rotated_at: 60 });
    expect((await start(issued.code, key)).status).toBe(410);
    expect(await activeTokens(issued.id)).toHaveLength(0);
  });

  it.each(['wrong key', 'missing key'])('R27 the previous token with a %s ends the session', async kind => {
    const phone = await phoneFor(await person(await newShop(), 'operator'));
    const next = await refresh(phone.refresh, newKey());
    expect(next.status).toBe(200);
    expect((await refresh(phone.refresh, kind === 'wrong key' ? newKey() : undefined)).status).toBe(401);
    expect((await session(next.body.accessToken)).status).toBe(401);
    expect(await activeTokens(phone.id)).toHaveLength(0);
  });

  it.each(['access token', 'refresh token'])('R27 once the new %s is used, the previous token ends the session', async kind => {
    const phone = await phoneFor(await person(await newShop(), 'operator'));
    const key = newKey();
    const next = await refresh(phone.refresh, key);
    expect(next.status).toBe(200);
    if (kind === 'access token') expect((await session(next.body.accessToken)).status).toBe(200);
    else expect((await refresh(cookieValue(next, 'phoneRefreshToken')!, newKey())).status).toBe(200);
    expect((await refresh(phone.refresh, key)).status).toBe(401);
    expect(await activeTokens(phone.id)).toHaveLength(0);
  });

  it('R27 a repeated Start with the right key after its answer was used ends the session', async () => {
    const phone = await phoneFor(await person(await newShop(), 'operator'));
    expect((await session(phone.access)).status).toBe(200);
    expect((await start(phone.code, phone.key)).status).toBe(410);
    expect((await session(phone.access)).status).toBe(401);
  });

  it('a current token without a request key is refused without changing the session', async () => {
    const phone = await phoneFor(await person(await newShop(), 'operator'));
    expect((await refresh(phone.refresh)).status).toBe(400);
    expect((await refresh(phone.refresh, newKey())).status).toBe(200);
  });
});

describe('delegated codes', () => {
  async function delegated() {
    const shopId = await newShop();
    const [owner, worker, other] = [await person(shopId, 'owner'), await person(shopId, 'operator'), await person(shopId, 'operator')];
    const { accessToken } = await computer(owner);
    return { owner, worker, other, accessToken, issued: await code(accessToken, { workerId: worker.userId }) };
  }
  const verify = (c: string, password: unknown) => post(`${PHONE}/codes/verify`, { code: c, password });
  const claimOf = (res: request.Response) => `phoneClaim=${cookieValue(res, 'phoneClaim')}`;

  it('R22 refuses Start without proof, and accepts the worker\'s password followed by a separate Start', async () => {
    const { worker, issued } = await delegated();
    expect((await post(`${PHONE}/codes/preview`, { code: issued.code })).body.proof).toBe('password');
    expect((await start(issued.code, newKey())).status).toBe(403);
    expect((await start(issued.code, newKey(), `phoneClaim=${newKey()}`)).status).toBe(403);
    const verified = await verify(issued.code, PASSWORD);
    expect(verified.status).toBe(200);
    expect(verified.body.accessToken).toBeUndefined();
    expect(cookies(verified).find(c => c.startsWith('phoneClaim='))).toMatch(/HttpOnly/);
    expect((await row(issued.id)).started_at).toBeNull();
    // The check binds the code to that phone.
    expect((await verify(issued.code, PASSWORD)).status).toBe(410);
    expect((await start(issued.code, newKey())).status).toBe(403);
    const started = await start(issued.code, newKey(), claimOf(verified));
    expect(started.status).toBe(201);
    expect((await session(started.body.accessToken)).body.worker.id).toBe(worker.userId);
  });

  it('R22 a password check lasts two minutes', async () => {
    const { issued } = await delegated();
    const verified = await verify(issued.code, PASSWORD);
    await setAgo(issued.id, { claim_expires_at: 0 });
    expect((await start(issued.code, newKey(), claimOf(verified))).status).toBe(410);
  });

  it('R23 accepts a phone already signed in as the worker, without rotating it, and refuses anyone else', async () => {
    const { worker, other, issued } = await delegated();
    const [own, wrong] = [await computer(worker), await computer(other)];
    expect((await start(issued.code, newKey(), `refreshToken=${wrong.refreshToken}`)).status).toBe(403);
    expect((await post(`${PHONE}/codes/preview`, { code: issued.code }).set('Cookie', `refreshToken=${wrong.refreshToken}`)).status).toBe(403);
    expect((await verify(issued.code, PASSWORD).set('Cookie', `refreshToken=${wrong.refreshToken}`)).status).toBe(403);
    expect((await start(issued.code, newKey(), `refreshToken=${own.refreshToken}`)).status).toBe(201);
    expect((await post('/api/v1/auth/refresh_token', { refreshToken: own.refreshToken })).status).toBe(200);
  });

  it('R23 a signed-out sign-in on the phone is no proof', async () => {
    const { worker, issued } = await delegated();
    const own = await computer(worker);
    await post('/api/v1/auth/logout', { refreshToken: own.refreshToken });
    expect((await start(issued.code, newKey(), `refreshToken=${own.refreshToken}`)).status).toBe(403);
  });

  it('R24 the fifth wrong password ends the code; checking passwords ends no other session', async () => {
    const { worker, issued } = await delegated();
    const desktop = await computer(worker);
    for (let i = 1; i <= 4; i++) {
      const res = await verify(issued.code, 'wrong-password');
      expect([res.status, res.body.attemptsLeft]).toEqual([401, 5 - i]);
    }
    expect((await post(`${PHONE}/codes/preview`, { code: issued.code })).status).toBe(200);
    expect((await verify(issued.code, 'wrong-password')).status).toBe(410);
    expect((await verify(issued.code, PASSWORD)).status).toBe(410);
    expect((await post('/api/v1/auth/refresh_token', { refreshToken: desktop.refreshToken })).status).toBe(200);
  });

  it('R24 wrong passwords count across codes for the same worker', async () => {
    const { worker, accessToken, issued } = await delegated();
    const second = await code(accessToken, { workerId: worker.userId });
    for (const c of [issued.code, second.code]) for (let i = 0; i < 5; i++) await verify(c, 'wrong-password');
    const third = await code(accessToken, { workerId: worker.userId });
    expect((await verify(third.code, PASSWORD)).status).toBe(429);
  });

  it('R24 simultaneous guesses cannot exceed five', async () => {
    const { worker, issued } = await delegated();
    await admin('phone_sessions').where({ id: issued.id }).update({ failed_attempts: 4 });
    const responses = await race(worker.userId, [() => verify(issued.code, 'wrong-a'), () => verify(issued.code, 'wrong-b')]);
    expect(statuses(responses)).toEqual([410, 410]);
    expect((await row(issued.id)).failed_attempts).toBe(5);
  });

  it('a delegated code dies with the issuer\'s access', async () => {
    const { owner, issued } = await delegated();
    const verified = await verify(issued.code, PASSWORD);
    await admin('shop_memberships').where({ user_id: owner.userId }).update({ revoked_at: new Date() });
    expect((await start(issued.code, newKey(), claimOf(verified))).status).toBe(410);
  });
});

describe('R25 Shopify founder without a password', () => {
  it('starts by own code, keeps Shopify provenance and never outlives the Shopify limit', async () => {
    const f = await founder(await newShop());
    const until = new Date(Math.floor(Date.now() / 1000) * 1000 + 600_000);
    const issued = await code((await computer(f, until)).accessToken);
    const started = await start(issued.code, newKey());
    expect(started.status).toBe(201);
    const claims = jwt.decode(started.body.accessToken) as jwt.JwtPayload;
    expect(claims).toMatchObject({ auth_provider: 'shopify', verified_until: until.getTime() / 1000 });
    expect(new Date((await row(issued.id)).ends_at).getTime()).toBeLessThanOrEqual(until.getTime());
    const refreshed = await refresh(cookieValue(started, 'phoneRefreshToken')!, newKey());
    expect(refreshed.status).toBe(200);
    expect(jwt.decode(refreshed.body.accessToken)).toMatchObject({ auth_provider: 'shopify', verified_until: until.getTime() / 1000 });
    const [token] = await activeTokens(issued.id);
    expect(token).toMatchObject({ auth_provider: 'shopify' });
    expect(new Date(token.expires_at).getTime()).toBeLessThanOrEqual(until.getTime());
  });

  it('is never delegable', async () => {
    const shopId = await newShop();
    const [f, manager] = [await founder(shopId), await person(shopId, 'admin')];
    const res = await requestCode((await computer(manager)).accessToken, { workerId: f.userId });
    expect([res.status, res.body.error]).toEqual([409, 'PHONE_WORKER_NEEDS_OWN_CODE']);
  });
});
