import { createRequire } from 'node:module'; import fs from 'node:fs';
const root = process.env.REPO_ROOT ?? process.cwd();
const require = createRequire(`${root}/package.json`);
export const { chromium } = require('playwright'); const bwip = require('bwip-js');
export const ORIGIN = 'http://127.0.0.1:5391';
export const SHOTS = new URL('./shots-after/', import.meta.url).pathname;
const png = async (bcid, text, o = {}) => 'data:image/png;base64,' + (await bwip.toBuffer({ bcid, text, scale: 3, ...(bcid === 'qrcode' ? {} : { height: 18 }), backgroundcolor: 'FFFFFF', paddingwidth: 12, paddingheight: 6, ...o })).toString('base64');
export const codes = {
  MUG111: await png('code128', 'MUG111'), BIN007: await png('code128', 'BIN007'), TWO222: await png('code128', 'TWO222'),
  NOPE99: await png('code128', 'NOPE99'), BIG888: await png('code128', 'BIG888'), EAN: await png('ean13', '7350012340018'), QR: await png('qrcode', 'LSU-QR-1', { scale: 6, paddingwidth: 5, paddingheight: 5 }),
};
const mug = { kind: 'product', variant_id: 'v1', product_name: 'Camp Mug', variant: 'Enamel, cream', image_url: null, sku: 'MUG-1', barcode: 'MUG111',
  stock: { state: 'positive', quantity: 24, locations: [{ location_code: 'B-04', quantity: 18 }, { location_code: 'A-11', quantity: 6 }] } };
const bottle = { ...mug, variant_id: 'v2', product_name: 'Trail Bottle', variant: '750 ml, slate', sku: 'TB-750-SLT', barcode: '7350012340018' };
const bin = { kind: 'location', location_code: 'B-07', contents: [] };
const big = { ...mug, variant_id: 'v3', product_name: 'Insulated Expedition Bottle with Bamboo Lid', variant: '1 litre, midnight blue', sku: 'IEB-1000-MBL', stock: { state: 'positive', quantity: 1248, locations: Array.from({ length: 12 }, (_, i) => ({ location_code: `C-${10 + i}`, quantity: 104 })) } };
const answers = { BIG888: { status: 'found', matches: [big] }, MUG111: { status: 'found', matches: [mug] }, BIN007: { status: 'found', matches: [bin] }, '7350012340018': { status: 'found', matches: [bottle] },
  'LSU-QR-1': { status: 'found', matches: [{ ...mug, kind: 'lsu', stock: undefined, lsu: { identity: 'LSU-QR-1', status: 'stored', location_code: 'B-07' } }] },
  TWO222: { status: 'ambiguous', matches: [mug, bottle] } };
export const IDLE = 30 * 60_000;
// The mock server follows the real policy: only POST /phone/session/activity moves lastActivity (phoneSession.service.ts recordPhoneActivity).
export async function open({ w = 390, h = 844, scene = true, reduced = false, permission = true, clock = false, init } = {}) {
  const browser = await chromium.launch({ ...(scene ? {} : { channel: 'chromium' }), args: ['--use-fake-device-for-media-stream'] });
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    reducedMotion: reduced ? 'reduce' : 'no-preference', permissions: permission ? ['camera'] : [] });
  const page = await ctx.newPage(); if (clock) await page.clock.install();
  const srv = { log: [], down: false, delay: 0, skew: 0, last: Date.now(), ended: false, errors: [], leaked: [], status: 0 };
  srv.now = () => Date.now() + srv.skew;
  page.on('pageerror', e => srv.errors.push(String(e))); page.on('console', m => { if (m.type() === 'error') srv.errors.push(m.text()); });
  await ctx.route(u => !u.href.startsWith(ORIGIN) && !/^(data|blob):/.test(u.href), r => {
    const host = new URL(r.request().url()).hostname;
    if (/^fonts\.(googleapis|gstatic)\.com$/.test(host)) return r.continue();
    srv.leaked.push(host); return r.abort(); });
  await ctx.route(u => u.href.startsWith(`${ORIGIN}/api/`), async r => {
    const q = r.request(), u = new URL(q.url()), p = u.pathname.replace('/api/v1', ''), scan = u.searchParams.get('scan');
    srv.log.push({ t: srv.now(), m: q.method(), p, scan });
    if (srv.down) return r.abort('connectionfailed');
    if (srv.delay) await new Promise(d => setTimeout(d, srv.delay));
    const j = (status, body) => r.fulfill({ status, json: body }).catch(() => {});
    const at = ms => new Date(ms).toISOString(), over = srv.ended || srv.now() - srv.last >= IDLE;
    if (p === '/phone/codes/preview') return j(200, { worker: { firstName: 'Sam' }, shop: { name: 'Northside' }, scope: { type: 'all' }, proof: 'none' });
    if (p === '/phone/sessions/start') { srv.last = srv.now(); return j(201, { accessToken: 'a', endsAt: at(srv.now() + 12 * 36e5) }); }
    if (over) return j(401, { error: 'PHONE_SESSION_ENDED' });
    if (p === '/phone/sessions/refresh') return j(200, { accessToken: 'a' });
    if (p === '/phone/session') return j(200, { id: 's1', worker: { id: 7, firstName: 'Sam' }, scope: { type: 'all' }, endsAt: at(srv.now() + 12 * 36e5), idleEndsAt: at(srv.last + IDLE) });
    if (p === '/phone/session/activity') { srv.last = srv.now(); return j(200, { recorded: true }); }
    if (p === '/wms/batches') return j(200, { batches: [] }); if (p === '/wms/recount-tasks') return j(200, { tasks: [] });
    if (p === '/wms/scan-info') return srv.status ? j(srv.status, {}) : j(200, answers[scan] ?? { status: 'not_found', matches: [] });
    return j(599, { error: 'UNMOCKED' }); });
  await page.addInitScript(({ scene, codes }) => {
    window.__buzz = []; navigator.vibrate = p => { window.__buzz.push(p); return true; };
    window.__tones = 0; const A = window.AudioContext; if (A) { const o = A.prototype.createOscillator; A.prototype.createOscillator = function () { window.__tones += 1; return o.call(this); }; }
    window.__tracks = [];
    const native = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    if (!scene) { navigator.mediaDevices.getUserMedia = async c => { const s = await native(c); window.__tracks.push(...s.getTracks()); return s; }; return; }
    const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'); const img = {};
    for (const [k, src] of Object.entries(codes)) { img[k] = new Image(); img[k].src = src; }
    let items = [], blur = 0; window.__show = (n, b = 0) => { items = n; blur = b; }; window.__floor = null;
    const real = window.requestAnimationFrame.bind(window);
    const paint = () => { g.filter = 'none'; g.fillStyle = '#8a7f72'; g.fillRect(0, 0, 1280, 720); g.fillStyle = '#b9a88e'; g.fillRect(160, 90, 960, 540); for (const [c, x, y, w, h] of window.__floor ?? []) { g.fillStyle = c; g.fillRect(x, y, w, h); }
      g.filter = blur ? `blur(${blur}px)` : 'none';
      for (const i of items) { const m = img[i.k], s = i.s ?? 1.6; if (i.b) g.filter = `blur(${i.b}px)`; g.drawImage(m, (i.x ?? 640) - m.width * s / 2, (i.y ?? 360) - m.height * s / 2, m.width * s, m.height * s); if (i.b) g.filter = blur ? `blur(${blur}px)` : 'none'; }
      real(paint); }; paint();
    navigator.mediaDevices.getUserMedia = async () => { const s = c.captureStream(30); window.__tracks.push(...s.getTracks()); return s; };
  }, { scene, codes });
  if (init) await page.addInitScript(init);
  const scans = () => srv.log.filter(x => x.p === '/wms/scan-info').map(x => x.scan);
  const show = (n, b) => page.evaluate(([n, b]) => window.__show(n, b), [[].concat(n).map(x => typeof x === 'string' ? { k: x } : x), b]);
  const until = async (f, ms = 15000) => { const e = Date.now() + ms; while (Date.now() < e) { if (await f()) return true; await new Promise(r => setTimeout(r, 25)); } return false; };
  const shot = n => page.screenshot({ path: `${SHOTS}${n}-${w}x${h}.png` });
  const toScanInfo = async () => { await page.goto(`${ORIGIN}/phone#${'c0de'.padEnd(43, 'A')}`); await page.getByRole('button', { name: 'Start' }).tap({ timeout: 120000 });
    await page.getByRole('link', { name: 'Scan Info' }).tap(); await page.getByRole('heading', { name: 'Scan Info' }).waitFor(); };
  const camera = async () => { await page.getByRole('button', { name: 'Start camera' }).tap(); await page.getByLabel('Starting camera').waitFor({ state: 'detached', timeout: 60000 }); await page.waitForTimeout(400); };
  const live = () => page.evaluate(() => window.__tracks.map(t => t.readyState));
  return { browser, ctx, page, srv, scans, show, until, shot, toScanInfo, camera, live };
}
const out = []; export const check = (name, ok, detail = '') => { out.push({ name, ok, detail }); console.log(`${ok === null ? 'NOTE' : ok ? 'PASS' : 'FAIL'}  ${name}  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`); };
export const save = f => fs.writeFileSync(new URL(`./${f}`, import.meta.url), JSON.stringify(out, null, 1));
