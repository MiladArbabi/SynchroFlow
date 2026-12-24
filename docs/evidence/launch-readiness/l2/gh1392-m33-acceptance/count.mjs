// GH-1392 M3.3c browser acceptance: the M3.2b Count journey, unchanged, with the map and product image measured.
// node count.mjs 360x640|390x844 light|dark small|large. Mocked API; the merchant gate is opened only inside this browser, by replacing the served module.
import { createRequire } from 'node:module'; import fs from 'node:fs';
const root = process.env.REPO_ROOT; const require = createRequire(`${root}/package.json`);
const { chromium } = require('playwright'); const bwip = require('bwip-js');
const [, , size, theme = 'light', floor = 'small'] = process.argv, tag = `${size}-${theme}-${floor}`;
const O = 'http://127.0.0.1:5391', [w, h] = size.split('x').map(Number), SHOTS = new URL('./shots/', import.meta.url).pathname;
const T = '22222222-2222-4222-8222-222222222222', G = '33333333-3333-4333-8333-333333333333', id = n => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const png = async t => 'data:image/png;base64,' + (await bwip.toBuffer({ bcid: 'code128', text: t, scale: 3, height: 18, backgroundcolor: 'FFFFFF', paddingwidth: 12, paddingheight: 6 })).toString('base64');
const codes = {}; for (const c of ['C-12', 'SOCKS', 'LSU-A', 'HAT']) codes[c] = await png(c);
const photo = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#e9e2d6"/><path d="M70 30h50v80l40 30-20 30-70-40z" fill="#a4553a"/></svg>')}`;
const at = (code, x, y, o = {}) => ({ location_code: code, type: 'bin', parent_location_code: null, active: true, position_x: x, position_y: y, width: 1, depth: 1, orientation: 0, rack_levels: 1, rack_level: null, zone_type: 'pick', ...o });
const cols = floor === 'small' ? 5 : 30, rows = floor === 'small' ? 4 : 16;
const locations = [at('C-12', 0, 0), at('D-01', 2, 2), at('E-07', 4, 0, { rack_levels: 3, zone_type: 'storage' }), { ...at('E-07-L2', null, null), parent_location_code: 'E-07', rack_level: 2 }];
for (let x = 0; x < cols; x++) for (let y = 0; y < rows; y++) if (!(y % 2) && !locations.some(l => l.position_x === x * 2 && l.position_y === y)) locations.push(at(`B-${x}-${y}`, x * 2, y, { zone_type: y % 4 ? 'storage' : 'pick' }));
const line = (n, bin, p, v, x = {}) => ({ recount_line_id: id(n), lasyncro_variant_id: id(n + 3), location_code: bin, product_title: p, variant_title: v, sku: `S${n}`, counted_at: null, counted_quantity: null, skipped_at: null, ...x });
let lines, receipts = new Map(), applied = [], lose = null, seen = [];
const reset = () => { lines = [line(1, 'C-12', 'Merino Wool Hiking Socks', 'Rust, 40–43', { image_url: photo }), line(2, 'C-12', 'Insulated Expedition Bottle with Bamboo Lid', '1 litre, midnight blue', { image_url: `${O}/missing.png` }), line(3, 'D-01', 'Camp Mug', 'Enamel, cream', { capture_required: true, identity_sealed: false })]; };
reset();
const map = { SOCKS: id(4), 'LSU-A': id(4), BOTTLE: id(5), MUG: id(6) };
const out = []; const check = (n, ok, d = '') => { out.push({ n, ok, d }); console.log(ok ? 'PASS' : 'FAIL', n, typeof d === 'string' ? d : JSON.stringify(d)); };
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream'] });
const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['camera'], colorScheme: theme });
const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(String(e)));
await ctx.route(u => !u.href.startsWith(O) && !/^(data|blob):/.test(u.href), r => /^fonts\./.test(new URL(r.request().url()).hostname) ? r.continue() : r.abort());
await ctx.route(`${O}/missing.png`, r => r.fulfill({ status: 404, body: '' }));
await ctx.route(u => u.pathname.endsWith('/phone/phoneWorkflows.ts'), r => r.fulfill({ contentType: 'application/javascript', body: `import { PhoneCountPage } from '/src/phone/PhoneCountPage.tsx'; export const PHONE_WORKFLOWS = { count: PhoneCountPage };` }));
await ctx.route(u => u.href.startsWith(`${O}/api/`), async r => {
  const q = r.request(), p = new URL(q.url()).pathname.replace('/api/v1', ''), b = q.postDataJSON?.() ?? {}, later = new Date(Date.now() + 36e5).toISOString();
  const j = (status, json) => r.fulfill({ status, json }).catch(() => {});
  if (p === '/phone/codes/preview') return j(200, { worker: { firstName: 'Sam' }, shop: { name: 'Northside' }, scope: { type: 'all' }, proof: 'none' });
  if (p === '/phone/sessions/start') return j(201, { accessToken: 'a', endsAt: later }); if (p === '/phone/sessions/refresh') return j(200, { accessToken: 'a' });
  if (p === '/phone/session') return j(200, { id: 's1', shopId: 7, worker: { id: 9, firstName: 'Sam' }, scope: { type: 'all' }, endsAt: later, idleEndsAt: later });
  if (p === '/phone/session/activity') return j(200, {}); if (p === '/wms/batches') return j(200, { batches: [] });
  if (p === '/wms/recount-tasks') return j(200, { tasks: [{ recount_task_id: T, label: 'CNT-7', line_count: 3, scope_location_code: null, claimed_by: 9 }] });
  if (p === '/floor-planning/grid') return j(200, { locations }); if (p === '/phone/tasks/activate') return j(200, { claimGeneration: G }); if (p.endsWith('/lines')) return j(200, { lines });
  if (p === '/wms/barcode/resolve') { seen.push(b.scanned_value); if (b.purpose && b.scanned_value === 'HAT') return j(200, { lasyncro_variant_id: id(9), resolution_method: 'barcode', product_title: 'Sun Hat', variant_title: 'One size' });
    return map[b.scanned_value] ? j(200, { lasyncro_variant_id: map[b.scanned_value], resolution_method: 'barcode' }) : j(404, { error: 'No variant found for scanned value' }); }
  const op = p.match(/\/operations\/([^/]+)(\/resolve)?$/);
  if (op) { if (op[2] && !receipts.has(op[1])) receipts.set(op[1], { status: 'not_committed', shop_id: 7, operator_id: 9, operation_identity: op[1], request: b }); return j(200, receipts.get(op[1]) ?? { status: 'unresolved', operation_identity: op[1] }); }
  const m = p.match(/\/(count|skip|findings|close)$/); if (!m) return j(599, {});
  if (lose === 'before') { lose = null; return r.abort('connectionfailed'); }
  const action = { count: 'count', skip: 'skip', findings: 'finding', close: 'finish' }[m[1]], line_id = p.split('/lines/')[1]?.split('/')[0]; const { operation_id, claim_generation, recount_line_id, ...rest } = b;
  let payload = action === 'finding' ? { line_id: null, notes: null, ...rest } : action === 'finish' ? {} : { line_id, ...rest }; if (action === 'count') payload.scan_count ??= null; if (action === 'skip') payload.notes ??= null;
  const { client_event_id, line_id: _l, ...f } = payload; const at = new Date().toISOString(), L = lines.find(x => x.recount_line_id === line_id);
  const result = action === 'count' ? { recount_line_id: line_id, recorded: true } : action === 'skip' ? { recount_line_id: line_id, skip_reason: b.skip_reason } : action === 'finish' ? { finished: true } : { ...f, recount_finding_id: id(8), recount_task_id: T, recount_line_id: null, reported_by: 9, reported_at: at };
  if (action === 'count') Object.assign(L, { counted_at: at, counted_quantity: b.counted_quantity }); if (action === 'skip') L.skipped_at = at;
  applied.push({ action, ...payload }); receipts.set(operation_id, { status: 'recorded', shop_id: 7, operator_id: 9, operation_identity: operation_id, result, request: { operation_id, task_id: T, action, claim_generation, payload } });
  if (lose === 'after') { lose = null; return r.abort('connectionfailed'); } return j(200, result); });
await page.addInitScript(t => localStorage.setItem('lasyncro.phone.theme', t), theme);
await page.addInitScript(codes => { const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'), img = {}; for (const [k, s] of Object.entries(codes)) { img[k] = new Image(); img[k].src = s; }
  window.__item = null; const real = window.requestAnimationFrame.bind(window); const paint = () => { g.fillStyle = '#b9a88e'; g.fillRect(0, 0, 1280, 720); const m = img[window.__item]; if (m) g.drawImage(m, 640 - m.width * .8, 360 - m.height * .8, m.width * 1.6, m.height * 1.6); real(paint); }; paint();
  navigator.mediaDevices.getUserMedia = async () => c.captureStream(30); }, codes);
const btn = n => page.getByRole('button', { name: n, exact: typeof n === 'string' }), tap = n => btn(n).tap({ timeout: 15000 }), text = t => page.getByText(t, { exact: true }).first().waitFor({ timeout: 15000 });
const head = n => page.getByRole('heading', { name: n }).waitFor({ timeout: 15000 });
const show = async (c, t) => { await page.evaluate(c => { window.__item = c; }, c); await text(t); await page.evaluate(() => { window.__item = null; }); await page.waitForTimeout(1500); };
const type = async v => { await page.getByLabel('Type a code').fill(v); await page.getByLabel('Type a code').press('Enter'); };
const measure = async (name, visual) => { await page.waitForTimeout(350); const m = await page.evaluate(() => { const d = document.querySelector('[role=dialog]'), root = d ?? document.querySelector('[data-testid=phone-workflow]'); if (!root) return null;
    const over = [root, ...root.querySelectorAll('*')].filter(e => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1).map(e => e.scrollHeight - e.clientHeight);
    const wide = document.documentElement.scrollWidth > innerWidth; const b = [...root.querySelectorAll('button,input')].filter(e => e.offsetParent && !e.disabled);
    const small = b.filter(e => e.tagName === 'BUTTON' && (e.offsetHeight < 44 || e.offsetWidth < 44)).map(e => e.innerText || e.ariaLabel); const last = b.at(-1)?.getBoundingClientRect();
    const LIT = '[data-destination-tone],[data-level-destination]', bin = document.querySelector(LIT), box = e => { if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }, v = document.querySelector('[data-testid^=phone-visual]');
    return { visual: v && [v.dataset.testid.slice(13), ...box(v)], bin: box(bin), tone: bin?.dataset.destinationTone, lit: document.querySelectorAll(LIT).length, asked: /×/.test(document.body.innerText), camera: box(document.querySelector('video')), image: box(v?.querySelector('img,[role=img]')?.closest('[data-testid=phone-visual-product] > div')), over, wide, small, bottom: last && Math.round(innerHeight - last.bottom) }; });
  await page.screenshot({ path: `${SHOTS}${name}-${tag}.png` }); check(`${name}: no scrolling, fits, 44px targets, no quantity on the visual${visual ? `, ${visual} shown` : ''}`, m && !m.asked && !m.over.length && !m.wide && !m.small.length && (!visual || (m.visual?.[0] === visual && m.visual[2] >= 44)) && (visual !== 'map' || m.lit === 1) && (visual !== 'product' || m.image?.[1] >= 44), m); };
process.on('uncaughtException', async e => { console.log('STOPPED', String(e).split('\n').slice(0, 4).join(' | '), 'seen', JSON.stringify(seen), 'errors', JSON.stringify(errors)); await page.screenshot({ path: `${SHOTS}failed-${tag}.png` }); process.exit(1); });
await page.goto(`${O}/phone#${'c0de'.padEnd(43, 'A')}`); await btn('Start').tap({ timeout: 120000 }); await tap(/Count 3 products/); await tap('Start counting');
await head('C-12'); await page.getByLabel('Map of C-12').waitFor({ timeout: 15000 }); await measure('1-bin', 'map'); await tap('Start camera'); await page.getByLabel('Starting camera').waitFor({ state: 'detached', timeout: 60000 }); await page.waitForTimeout(500); await measure('2-bin-camera', 'map');
await show('C-12', 'Bin C-12'); await head('Scan a product'); await measure('3-item', 'map'); check('accepted bin is confirmed', await page.locator('[data-destination-tone=confirmed]').count() === 1);
await show('SOCKS', '1 counted'); await measure('4-number', 'product'); await show('SOCKS', '2 counted'); await show('LSU-A', '3 counted'); await show('LSU-A', 'Already scanned'); await measure('5-duplicate');
check('camera scans counted 3', await btn('Save count of 3').isVisible(), seen);
await show('HAT', 'Not expected in C-12'); await measure('6-unexpected'); await tap('Report this item'); await text('Sun Hat, One size in C-12'); await measure('7-report'); await tap('Report 1'); await text('Reported');
await tap('Type a number'); await page.getByLabel('Quantity counted').fill('24'); await measure('8-type'); await tap('Use this number'); await tap('Exit'); await head('Leave without saving?'); await measure('9-leave'); await tap('Keep counting');
lose = 'after'; await tap('Save count of 24'); await text('Paused, no connection'); await measure('10-paused'); await tap('Try again'); await text('Saved'); check('lost answer: counted once', applied.filter(a => a.action === 'count').length === 1, applied);
await tap('Choose a product'); await measure('11-choose'); await tap(/Insulated/); await measure('12-long-name', 'product'); await tap('Can’t count'); await measure('13-skip'); await tap('Stock is moving'); await head('D-01'); await type('LOC-D-01'); await head('Scan a product'); await type('MUG'); await text('1 counted');
await page.reload(); await tap('Start counting'); check('reload keeps the unsaved number', await btn('Save count of 1').waitFor({ timeout: 15000 }).then(() => true, () => false)); await tap('Save count of 1');
await head('Continue on the computer'); await measure('14-computer'); check('no finish while labels remain', !applied.some(a => a.action === 'finish'));
await tap('Done here'); reset(); lines.forEach(l => { l.counted_at = new Date().toISOString(); l.capture_required = false; }); await tap('Start counting'); await btn('Finish count').waitFor(); await measure('15-finish'); await tap('Finish count'); await head('Count finished'); await page.screenshot({ path: `${SHOTS}16-done-${tag}.png` });
check('finished once', applied.filter(a => a.action === 'finish').length === 1); check('no page errors', !errors.length, errors);
fs.writeFileSync(new URL(`./count-result-${tag}.json`, import.meta.url), JSON.stringify(out, null, 1)); await browser.close();
