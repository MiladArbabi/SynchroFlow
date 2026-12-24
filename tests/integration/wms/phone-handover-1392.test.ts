/**
 * GH-1392 S2.4 — what the computer needs to hand work to a phone. Run through scripts/ci/local-integration.sh.
 * The QR code itself, whose phone it can be, whether the code was used, cancelling an unused one, the shop's name on
 * the phone, and who is working. Session, proof and task rules are S2.1/S2.2's own suites.
 */
import crypto from 'crypto';
import request from 'supertest';
import knexFactory from 'knex';
import { PNG } from 'pngjs';
import { BinaryBitmap, DecodeHintType, HybridBinarizer, QRCodeReader, RGBLuminanceSource } from '@zxing/library';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { issueAuthTokens } from 'api-src/api/auth/token.service';
import { app, claim, fixture, release, type Fx } from './pick-assign-sf-01.fixture';

jest.setTimeout(180_000);
const admin = knexFactory({ client: 'pg', pool: { min: 0, max: 4 }, connection: {
  host: process.env.PGHOST, port: Number(process.env.PGPORT), database: process.env.PGDATABASE,
  user: process.env.PGMIGRATION_USER, password: process.env.PGMIGRATION_PASSWORD } });

const PHONE = '/api/v1/phone';
const SITE = 'https://warehouse.example.test';
const SHOP = 'Northpine Goods';
type Computer = { id: number; token: string };
let fx: Fx;
let other: Fx;
let owner: Computer; let manager: Computer; let sam: Computer; let founder: Computer;
let ip = 0;
const send = (method: 'get' | 'post', path: string, token?: string) => {
  ip += 1;
  const req = request(app)[method](path).set('X-Forwarded-For', `10.141.0.${ip}`);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};
const answer = (res: request.Response) => [res.status, res.body.error ?? res.body.code];
const newKey = () => crypto.randomBytes(32).toString('base64url');
const code = async (from: Computer, input: object = {}) => {
  const res = await send('post', `${PHONE}/codes`, from.token).send({ scope: { type: 'all' }, ...input });
  expect(res.status).toBe(201);
  return res.body;
};
const start = (secret: string, cookie = '') =>
  send('post', `${PHONE}/sessions/start`).set('Cookie', cookie).send({ code: secret, requestKey: newKey() });
const state = async (from: Computer, id: string) => (await send('get', `${PHONE}/codes/${id}`, from.token)).body;
const cancel = (from: Computer, id: string) => send('post', `${PHONE}/codes/${id}/cancel`, from.token);
const row = (id: string) => admin('phone_sessions').where({ id }).first();

async function member(role: string, first_name: string, appStore = false): Promise<Computer> {
  const { shopId } = fx.shop;
  const id = await withTenant(shopId, async trx => {
    const [user] = await trx('users').insert({ shop_id: shopId, role, first_name, password_hash: (await trx('users')
      .where({ id: fx.A.userId }).first('password_hash')).password_hash,
    email: appStore ? `shopify-install+${crypto.randomUUID()}@lasyncro.internal` : `handover-${crypto.randomUUID()}@test.invalid`,
    ...(appStore ? { entry_channel: 'shopify_app_store' } : {}) }).returning('id');
    await trx('shop_memberships').insert({ shop_id: shopId, user_id: user.id, role });
    return Number(user.id);
  });
  const { accessToken } = await issueAuthTokens({ userId: id, shopId, actorType: 'shop_user', authProvider: 'password',
    shopRoles: [role], scopes: [], tokenVersion: 1 });
  return { id, token: accessToken };
}

beforeAll(async () => {
  process.env.FRONTEND_URL = SITE;
  [fx, other] = [await fixture(), await fixture()];
  await admin('shops').where({ id: fx.shop.shopId }).update({ name: SHOP });
  await admin('shops').where({ id: other.shop.shopId }).update({ name: 'Another Shop' });
  owner = { id: fx.shop.ownerId, token: fx.shop.ownerToken };
  manager = await member('admin', 'Maya');
  sam = await member('operator', 'Sam');
  founder = await member('admin', 'Fern', true);
  expect(await admin('users').where({ id: founder.id }).first('shopify_exclusive_provenance')).toEqual({ shopify_exclusive_provenance: true });
});
afterAll(async () => { await admin.destroy(); await db.destroy(); });

/** Reads the picture. It is exact, so no search for the code: this library's search misses about 1 in 20 perfect codes. */
function read(qr: string): string {
  const { width, height, data } = PNG.sync.read(Buffer.from(qr.replace('data:image/png;base64,', ''), 'base64'));
  const grey = new Uint8ClampedArray(width * height).map((_, i) => data[i * 4]);
  // Cameras need a white border of 4 squares; the first black run, a corner mark's top edge, is 7.
  const dark = [...grey].findIndex(value => value < 128);
  const [border, run] = [dark % width, grey.slice(dark).findIndex(value => value >= 128)];
  expect((border * 7) / run).toBeGreaterThanOrEqual(4);
  return new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(grey, width, height))),
    new Map([[DecodeHintType.PURE_BARCODE, true]])).getText();
}

describe('the code on the computer', () => {
  it('is a QR picture of this site\'s phone page with the code after #, and says who and where it is for', async () => {
    const made = await code(sam);
    expect(made.qr).toMatch(/^data:image\/png;base64,/);
    expect(read(made.qr)).toBe(`${SITE}/phone#${made.code}`);
    expect(made).toMatchObject({ workerId: sam.id, worker: { firstName: 'Sam' }, shop: { name: SHOP }, secondsLeft: 120 });
  });

  it('shows the shop\'s own name on the phone before Start', async () => {
    const made = await code(sam);
    const shown = await send('post', `${PHONE}/codes/preview`).send({ code: made.code });
    expect(shown.body).toMatchObject({ worker: { firstName: 'Sam' }, shop: { name: SHOP } });
    const elsewhere = await send('post', `${PHONE}/codes`, other.A.token).send({ scope: { type: 'all' } });
    expect((await send('post', `${PHONE}/codes/preview`).send({ code: elsewhere.body.code })).body.shop).toEqual({ name: 'Another Shop' });
  });

  it('tells whoever made it whether it was used, and nobody else', async () => {
    const made = await code(manager, { workerId: sam.id });
    expect(await state(manager, made.id)).toEqual({ state: 'waiting' });
    await admin('phone_sessions').where({ id: made.id }).update({ claim_hash: 'a'.repeat(64), claim_expires_at: admin.raw("now() + interval '1 minute'") });
    expect(await state(manager, made.id)).toEqual({ state: 'confirmed' });
    for (const someone of [sam, owner, { id: 0, token: other.shop.ownerToken }]) {
      expect(answer(await send('get', `${PHONE}/codes/${made.id}`, someone.token))).toEqual([404, 'PHONE_SESSION_NOT_FOUND']);
      expect(answer(await cancel(someone, made.id))).toEqual([404, 'PHONE_SESSION_NOT_FOUND']);
    }
    expect((await row(made.id)).ended_at).toBeNull();
    expect(answer(await send('get', `${PHONE}/codes/not-an-id`, manager.token))).toEqual([404, 'PHONE_SESSION_NOT_FOUND']);

    const mine = await code(sam);
    expect((await start(mine.code)).status).toBe(201);
    expect(await state(sam, mine.id)).toEqual({ state: 'started' });
  });

  it('is over once it ran out, also when a password was confirmed for it in time but Start never came', async () => {
    const made = await code(sam);
    await admin('phone_sessions').where({ id: made.id }).update({ created_at: admin.raw("now() - interval '120 seconds'"), code_expires_at: admin.raw('now()') });
    expect(await state(sam, made.id)).toEqual({ state: 'over' });
    await admin('phone_sessions').where({ id: made.id }).update({ claim_hash: 'b'.repeat(64), claim_expires_at: admin.raw("now() + interval '1 minute'") });
    expect(await state(sam, made.id)).toEqual({ state: 'confirmed' });
    await admin('phone_sessions').where({ id: made.id }).update({ claim_expires_at: admin.raw('now()') });
    expect(await state(sam, made.id)).toEqual({ state: 'over' });
  });
});

describe('cancelling', () => {
  it('stops an unused code at once, and repeating it is harmless', async () => {
    const made = await code(sam);
    expect((await cancel(sam, made.id)).body).toEqual({ cancelled: true });
    expect(await state(sam, made.id)).toEqual({ state: 'over' });
    expect(answer(await start(made.code))).toEqual([410, 'PHONE_CODE_UNAVAILABLE']);
    expect((await cancel(sam, made.id)).body).toEqual({ cancelled: true });
    expect(await row(made.id)).toMatchObject({ end_reason: 'cancelled', started_at: null });
  });

  it('never ends a phone that already started', async () => {
    const made = await code(sam);
    const started = await start(made.code);
    expect((await cancel(sam, made.id)).body).toEqual({ cancelled: false });
    expect((await send('get', `${PHONE}/session`, started.body.accessToken)).status).toBe(200);
  });

  it('racing Start, exactly one of them wins and both hear the truth', async () => {
    for (const cancelFirst of [true, false]) {
      const made = await code(sam);
      const lock = await admin.transaction();
      const pending: Array<Promise<request.Response>> = [];
      try {
        await lock.raw('SELECT 1 FROM users WHERE id = ? FOR UPDATE', [sam.id]);
        const pid = Number((await lock.raw('SELECT pg_backend_pid() AS pid')).rows[0].pid);
        for (const fire of cancelFirst ? [() => cancel(sam, made.id), () => start(made.code)] : [() => start(made.code), () => cancel(sam, made.id)]) {
          pending.push(Promise.resolve(fire()));
          let waiting = 0;
          for (let i = 0; i < 400 && waiting < pending.length; i++) {
            waiting = (await admin.raw(`WITH RECURSIVE chain(pid) AS (
                SELECT a.pid FROM pg_stat_activity a WHERE ? = ANY(pg_blocking_pids(a.pid))
                UNION SELECT a.pid FROM pg_stat_activity a JOIN chain c ON c.pid = ANY(pg_blocking_pids(a.pid)))
              SELECT count(DISTINCT pid)::int AS n FROM chain`, [pid])).rows[0].n;
            if (waiting < pending.length) await new Promise(r => setTimeout(r, 25));
          }
          expect(waiting).toBe(pending.length);
        }
      } finally { await lock.commit(); }
      const [first, second] = await Promise.all(pending);
      const [cancelled, started] = cancelFirst ? [first, second] : [second, first];
      expect(cancelled.body).toEqual({ cancelled: cancelFirst });
      expect(started.status).toBe(cancelFirst ? 410 : 201);
      expect(!!(await row(made.id)).ended_at).toBe(cancelFirst);
    }
  });
});

describe('who may use the phone', () => {
  const workers = async (from: Computer) => {
    const res = await send('get', `${PHONE}/workers`, from.token);
    expect(res.status).toBe(200);
    return res.body.workers as Array<{ id: number; name: string | null; role: string; me: boolean }>;
  };

  it('owners and admins choose from the current team; an operator is only offered themself', async () => {
    const partner = await member('owner', 'Olga');
    const team = await workers(manager);
    expect(team[0]).toEqual({ id: manager.id, name: 'Maya', role: 'admin', me: true });
    expect(team).toContainEqual({ id: sam.id, name: 'Sam', role: 'operator', me: false });
    expect(team.map(w => w.id)).toEqual(expect.arrayContaining([partner.id, fx.A.userId]));
    // This fixture's own owner installed from Shopify and has no password.
    expect(team.map(w => w.id)).not.toContain(owner.id);
    expect(team.map(w => w.id)).not.toContain(other.A.userId);
    expect((await workers(owner)).map(w => w.id)).toEqual(expect.arrayContaining([manager.id, sam.id]));
    expect(await workers(sam)).toEqual([{ id: sam.id, name: 'Sam', role: 'operator', me: true }]);
  });

  it('a founder without a password is offered to themself only (R25), and never by their placeholder address', async () => {
    expect((await workers(manager)).map(w => w.id)).not.toContain(founder.id);
    const own = await workers(founder);
    expect(own[0]).toMatchObject({ id: founder.id, me: true });
    expect(JSON.stringify(own)).not.toContain('lasyncro.internal');
  });

  it('someone who was removed is no longer offered, and everyone offered can be given a code', async () => {
    const leaver = await member('operator', 'Lee');
    expect((await workers(manager)).map(w => w.id)).toContain(leaver.id);
    await admin('shop_memberships').where({ user_id: leaver.id }).update({ revoked_at: new Date() });
    const team = await workers(manager);
    expect(team.map(w => w.id)).not.toContain(leaver.id);
    for (const worker of team) expect((await code(manager, { workerId: worker.id })).workerId).toBe(worker.id);
  });
});

describe('the computer while a phone has the task', () => {
  it('names the person working, and take back is offered to them and to managers only', async () => {
    const { batchId } = await release(fx);
    expect((await claim(sam.token, batchId)).status).toBe(200);
    const made = await code(sam, { scope: { type: 'task', taskType: 'pick', taskId: batchId } });
    const started = await start(made.code);
    const device = (who: Computer) => send('get', `${PHONE}/tasks/pick/${batchId}`, who.token);
    expect((await device(sam)).body).toEqual({ onPhone: false });
    expect((await send('post', `${PHONE}/tasks/activate`, started.body.accessToken).send({ taskType: 'pick', taskId: batchId })).status).toBe(200);
    for (const who of [sam, manager]) {
      expect((await device(who)).body).toMatchObject({ onPhone: true, signedIn: true, worker: { id: sam.id, firstName: 'Sam' } });
    }
    expect((await device({ id: fx.B.userId, token: fx.B.token })).status).toBe(403);
    // The phone cannot reach any of the computer's routes.
    for (const [method, path] of [['get', 'workers'], ['get', `codes/${made.id}`], ['post', `codes/${made.id}/cancel`], ['post', 'codes'],
      ['post', 'tasks/take-back']] as const) {
      expect((await send(method, `${PHONE}/${path}`, started.body.accessToken).send({})).status).toBe(403);
    }
  });
});
