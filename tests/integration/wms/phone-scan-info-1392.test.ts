/**
 * GH-1392 M3.1 — Scan Info from a phone. Run through scripts/ci/local-integration.sh.
 * An all-work phone session may look up its own shop's codes and change nothing; a one-task session may not. No other
 * lookup is opened to phones. Real createApp() boundary, forced RLS.
 */
import crypto from 'crypto';
import request from 'supertest';
import db, { withTenant } from '@lasyncro/backend-core/db.js';
import { issueAuthTokens } from 'api-src/api/auth/token.service';
import { app, claim, createMember, fixture, release, type Fx } from './pick-assign-sf-01.fixture';

jest.setTimeout(180_000);
const PHONE = '/api/v1/phone';
const WMS = '/api/v1/wms';
let fx: Fx;
let other: Fx;
let ip = 0;
const send = (method: 'get' | 'post', path: string, token?: string) => {
  ip += 1;
  const req = request(app)[method](path).set('X-Forwarded-For', `10.142.0.${ip}`);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};
const computer = async (shopId: number, userId: number) => (await issueAuthTokens({ userId, shopId,
  actorType: 'shop_user', authProvider: 'password', shopRoles: ['operator'], scopes: [], tokenVersion: 1 })).accessToken;
async function phoneFor(userId: number, scope: object = { type: 'all' }): Promise<string> {
  const issued = await send('post', `${PHONE}/codes`, await computer(fx.shop.shopId, userId)).send({ scope });
  expect(issued.status).toBe(201);
  const started = await send('post', `${PHONE}/sessions/start`)
    .send({ code: issued.body.code, requestKey: crypto.randomBytes(32).toString('base64url') });
  expect(started.status).toBe(201);
  return started.body.accessToken;
}
const look = (token: string, scan: string) => send('get', `${WMS}/scan-info`, token).query({ scan });
const label = async (f: Fx, barcode: string) => withTenant(f.shop.shopId, trx => trx('variants')
  .where({ shop_id: f.shop.shopId, lasyncro_variant_id: f.variants[0].lasyncro_variant_id }).update({ barcode }));
const state = () => withTenant(fx.shop.shopId, async trx => {
  const rows: Record<string, unknown> = {};
  for (const table of ['inventory_truth', 'inventory_movements', 'inventory_units', 'pick_batches', 'inventory_recount_tasks', 'task_device_locks']) {
    rows[table] = (await trx(table).where({ shop_id: fx.shop.shopId })).map(row => JSON.stringify(row)).sort();
  }
  return rows;
});

const mine = `EAN-M31-${crypto.randomBytes(5).toString('hex')}`;
const theirs = `EAN-M31-${crypto.randomBytes(5).toString('hex')}`;
beforeAll(async () => {
  fx = await fixture();
  other = await fixture();
  await label(fx, mine);
  await label(other, theirs);
});
afterAll(async () => { await db.destroy(); });

it('an all-work phone finds its own shop\'s product, without cost, and changes nothing (SI-1, SI-2)', async () => {
  const phone = await phoneFor(fx.A.userId);
  const before = await state();
  const found = await look(phone, mine);
  expect(found.status).toBe(200);
  expect(found.body.status).toBe('found');
  expect(found.body.matches).toHaveLength(1);
  expect(found.body.matches[0]).toMatchObject({ kind: 'product', variant_id: fx.variants[0].lasyncro_variant_id, barcode: mine });
  expect(JSON.stringify(found.body)).not.toMatch(/cost|price/i);
  expect(found.headers['cache-control']).toBe('no-store');
  const foreign = await look(phone, theirs);
  expect(foreign.status).toBe(200);
  expect(foreign.body).toEqual({ status: 'not_found', matches: [] });
  expect(await state()).toEqual(before);
});

it('a one-task phone is refused, while the computer still looks things up (SI-3)', async () => {
  const batchId = (await release(fx)).batchId;
  expect((await claim(fx.B.token, batchId)).status).toBe(200);
  const phone = await phoneFor(fx.B.userId, { type: 'task', taskType: 'pick', taskId: batchId });
  const refused = await look(phone, mine);
  expect([refused.status, refused.body.error]).toEqual([403, 'PHONE_ROUTE_FORBIDDEN']);
  expect((await look(fx.B.token, mine)).status).toBe(200);
});

it('no other lookup is open to a phone (AU-1)', async () => {
  const phone = await phoneFor(fx.A.userId);
  for (const [method, path] of [['post', `${WMS}/barcode/resolve`], ['post', `${WMS}/scan/resolve`]] as const) {
    const res = await send(method, path, phone).send({ scanned_value: mine });
    expect([path, res.status, res.body.error]).toEqual([path, 403, 'PHONE_ROUTE_FORBIDDEN']);
  }
});

it('a removed worker\'s phone stops looking things up at once (AU-2)', async () => {
  const gone = await createMember(fx.shop.shopId, 'phone-scan-gone');
  const phone = await phoneFor(gone.userId);
  expect((await look(phone, mine)).status).toBe(200);
  await withTenant(fx.shop.shopId, trx => trx('shop_memberships')
    .where({ shop_id: fx.shop.shopId, user_id: gone.userId }).update({ revoked_at: new Date() }));
  const res = await look(phone, mine);
  expect([401, 403]).toContain(res.status);
});
