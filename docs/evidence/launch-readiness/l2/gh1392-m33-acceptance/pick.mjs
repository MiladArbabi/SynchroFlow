// GH-1392 M3.3b browser acceptance. Mocked API; the merchant gate is opened only inside this browser, by replacing the served module.
// node pick.mjs 360x640|390x844 light|dark small|large
import { createRequire } from 'node:module'; import fs from 'node:fs';
const root = process.env.REPO_ROOT; const require = createRequire(`${root}/package.json`);
const { chromium } = require('playwright'); const bwip = require('bwip-js');
const [, , size, theme = 'light', floor = 'small'] = process.argv, tag = `${size}-${theme}-${floor}`;
const O = 'http://127.0.0.1:5391', [w, h] = size.split('x').map(Number), SHOTS = new URL('./shots/', import.meta.url).pathname; // joined into screens-*.png afterwards
const T = '22222222-2222-4222-8222-222222222222', G = '33333333-3333-4333-8333-333333333333', id = n => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const png = async t => 'data:image/png;base64,' + (await bwip.toBuffer({ bcid: 'code128', text: t, scale: 3, height: 18, backgroundcolor: 'FFFFFF', paddingwidth: 12, paddingheight: 6 })).toString('base64');
const codes = {}; for (const c of ['C-12', 'SOCKS', 'LSU-A', 'LSU-B']) codes[c] = await png(c);
const photo = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#e9e2d6"/><path d="M70 30h50v80l40 30-20 30-70-40z" fill="#a4553a"/></svg>')}`;
const line = (n, bin, p, v, q, x = {}) => ({ lasyncro_line_item_id: id(n), lasyncro_variant_id: id(n + 3), lasyncro_order_id: id(9), reservation_allocation_id: `a${id(n).slice(1)}`, sku: `S${n}`, product_title: p, variant_title: v, quantity: q, location_code: bin, location_pickable: true, location_scan_required: true, unit_scan_required: 0, visual_pick_eligible: false, image_url: null, unit_ids: null, ...x });
const lines = [line(1, 'C-12', 'Merino Wool Hiking Socks', 'Rust, 40–43', 3, { image_url: photo, unit_scan_required: 2 }),
  line(2, 'E-07-L2', 'Insulated Expedition Bottle with Bamboo Lid and Carry Strap', '1 litre, midnight blue', 2, { image_url: `${O}/missing.png` }), line(3, 'D-01', 'Camp Mug', 'Enamel, cream', 1)];
const at = (code, x, y, o = {}) => ({ location_code: code, type: 'bin', parent_location_code: null, active: true, position_x: x, position_y: y, width: 1, depth: 1, orientation: 0, rack_levels: 1, rack_level: null, zone_type: 'pick', ...o });
const cols = floor === 'small' ? 5 : 30, rows = floor === 'small' ? 4 : 16;
const locations = [at('C-12', 0, 0), at('D-01', 2, 2), at('E-07', 4, 0, { rack_levels: 3, zone_type: 'storage' }), { ...at('E-07-L2', null, null), parent_location_code: 'E-07', rack_level: 2 }];
for (let x = 0; x < cols; x++) for (let y = 0; y < rows; y++) if (!(y % 2) && !locations.some(l => l.position_x === x * 2 && l.position_y === y)) locations.push(at(`B-${x}-${y}`, x * 2, y, { zone_type: y % 4 ? 'storage' : 'pick' }));
const map = { SOCKS: [4], 'LSU-A': [4, 1], 'LSU-B': [4, 1], BOTTLE: [5], MUG: [6] };
let results = new Map(), sent = [], lose = null, state = 'picking', seen = [];
const receipt = b => ({ status: 'recorded', operation_type: b.exception_type ? 'exception' : 'pick', pick_batch_id: T, operation_identity: b.exception_type ? `exception:${b.device_event_id}` : `pick:${T}:${b.reservation_allocation_id}`, operator_id: 9, lasyncro_line_item_id: b.lasyncro_line_item_id, reservation_allocation_id: b.reservation_allocation_id, lasyncro_variant_id: b.lasyncro_variant_id, location_code: b.location_code, quantity_required: b.quantity_required ?? b.quantity_confirmed, quantity_confirmed: b.quantity_confirmed ?? b.quantity_found, lasyncro_unit_ids: b.lasyncro_unit_ids ?? [], scan_id: 's', inventory_movement_id: 'm', pick_exception_id: b.exception_type ? 'e' : null, exception_type: b.exception_type ?? null, device_event_id: b.exception_type ? b.device_event_id : null });
const out = []; const check = (n, ok, d = '') => { out.push({ n, ok: !!ok, d }); console.log(ok ? 'PASS' : 'FAIL', n, typeof d === 'string' ? d : JSON.stringify(d)); };
const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream'] });
const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['camera'], colorScheme: theme });
const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(String(e)));
await ctx.route(u => !u.href.startsWith(O) && !/^(data|blob):/.test(u.href), r => /^fonts\./.test(new URL(r.request().url()).hostname) ? r.continue() : r.abort());
await ctx.route(`${O}/missing.png`, r => r.fulfill({ status: 404, body: '' }));
await ctx.route(u => u.pathname.endsWith('/phone/phoneWorkflows.ts'), r => r.fulfill({ contentType: 'application/javascript', body: `import { PhonePickPage } from '/src/phone/PhonePickPage.tsx'; export const PHONE_WORKFLOWS = { pick: PhonePickPage };` }));
await ctx.route(u => u.href.startsWith(`${O}/api/`), async r => {
  const q = r.request(), u = new URL(q.url()), p = u.pathname.replace('/api/v1', ''), b = q.postDataJSON?.() ?? {}, later = new Date(Date.now() + 36e5).toISOString();
  const j = (status, json) => r.fulfill({ status, json }).catch(() => {}), left = () => lines.filter(l => !results.has(l.reservation_allocation_id));
  if (p === '/phone/codes/preview') return j(200, { worker: { firstName: 'Sam' }, shop: { name: 'Northside' }, scope: { type: 'all' }, proof: 'none' });
  if (p === '/phone/sessions/start') return j(201, { accessToken: 'a', endsAt: later }); if (p === '/phone/sessions/refresh') return j(200, { accessToken: 'a' });
  if (p === '/phone/session') return j(200, { id: 's1', shopId: 7, worker: { id: 9, firstName: 'Sam' }, scope: { type: 'all' }, endsAt: later, idleEndsAt: later });
  if (p === '/phone/session/activity') return j(200, {}); if (p === '/wms/recount-tasks') return j(200, { tasks: [] });
  if (p === '/wms/batches') return j(200, { batches: [{ pick_batch_id: T, status: 'picking', total_units: 6 }] });
  if (p === '/phone/tasks/activate') return j(200, { claimGeneration: G }); if (p === '/floor-planning/grid') return j(200, { locations });
  if (p.endsWith('/line-items')) return j(200, { line_items: left() });
  if (p.endsWith('/pick-session')) { if (state !== 'picking') return j(409, { error: 'x', code: 'PICK_BATCH_NOT_PICKING', status: state }); const s = results.get(u.searchParams.get('reservation_allocation_id'));
    return j(200, { pick_claim_generation: G, custody_ack_required: false, units_picked: 0, ...(u.searchParams.get('operation_type') && { outcome: s ? receipt(s) : { status: 'unresolved', operation_identity: '' } }) }); }
  if (p === '/wms/pick/location/verify') { seen.push(b.scanned_value); return b.scanned_value === b.location_code ? j(200, { verified: true }) : j(422, { error: 'x', code: 'PICK_LOCATION_MISMATCH' }); }
  if (p === '/wms/barcode/resolve') { seen.push(b.scanned_value); const m = map[b.scanned_value]; return m ? j(200, { lasyncro_variant_id: id(m[0]), ...(m[1] ? { resolution_method: 'unit_barcode', lasyncro_unit_id: b.scanned_value } : { resolution_method: 'barcode' }) }) : j(404, { error: 'No variant found for scanned value' }); }
  if (p.endsWith('/pick-complete')) { if (state !== 'picking') return j(409, { error: 'x', code: 'PICK_BATCH_NOT_PICKING', status: state }); if (left().length) return j(409, { error: 'INCOMPLETE' }); state = 'pick_complete'; if (lose === 'finish') { lose = null; return r.abort('connectionfailed'); } return j(200, {}); }
  if (p !== '/wms/pick/scan' && !p.endsWith('/exception')) return j(599, {});
  sent.push(b); if (lose === 'before') { lose = null; return r.abort('connectionfailed'); }
  if (results.has(b.reservation_allocation_id)) return j(409, { error: 'x', code: 'PICK_SCAN_ALREADY_RECORDED' });
  results.set(b.reservation_allocation_id, b); if (lose === 'after') { lose = null; return r.abort('connectionfailed'); } return j(200, {}); });
await page.addInitScript(t => localStorage.setItem('lasyncro.phone.theme', t), theme);
await page.addInitScript(codes => { const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'), img = {}; for (const [k, s] of Object.entries(codes)) { img[k] = new Image(); img[k].src = s; }
  window.__item = null; const real = window.requestAnimationFrame.bind(window); const paint = () => { g.fillStyle = '#b9a88e'; g.fillRect(0, 0, 1280, 720); const m = img[window.__item]; if (m) g.drawImage(m, 640 - m.width * .8, 360 - m.height * .8, m.width * 1.6, m.height * 1.6); real(paint); }; paint();
  navigator.mediaDevices.getUserMedia = async () => c.captureStream(30); }, codes);
const btn = n => page.getByRole('button', { name: n, exact: typeof n === 'string' }), tap = n => btn(n).tap({ timeout: 10000 }), text = t => page.getByText(t, { exact: true }).first().waitFor({ timeout: 10000 });
const head = n => page.getByRole('heading', { name: n }).waitFor({ timeout: 10000 });
const show = async (c, t) => { await page.evaluate(c => { window.__item = c; }, c); await text(t); await page.evaluate(() => { window.__item = null; }); await page.waitForTimeout(1200); };
const type = async v => { await page.getByLabel('Type a code').fill(v); await page.getByLabel('Type a code').press('Enter'); };
const measure = async (name, visual) => { await page.waitForTimeout(350); const m = await page.evaluate(() => { const LIT = '[data-destination-tone],[data-level-destination]', d = document.querySelector('[role=dialog]'), root = d ?? document.querySelector('[data-testid=phone-workflow]'); if (!root) return null;
    const over = [root, ...root.querySelectorAll('*')].filter(e => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1).map(e => e.scrollHeight - e.clientHeight);
    const b = [...root.querySelectorAll('button,input')].filter(e => e.offsetParent && !e.disabled), small = b.filter(e => e.tagName === 'BUTTON' && (e.offsetHeight < 44 || e.offsetWidth < 44)).map(e => `${e.innerText || e.ariaLabel} ${e.offsetWidth}x${e.offsetHeight}`);
    const box = e => { if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; };
    const v = document.querySelector('[data-testid^=phone-visual]'); return { over, wide: document.documentElement.scrollWidth > innerWidth, small, visual: v && [v.dataset.testid.slice(13), ...box(v)], bin: box(document.querySelector(LIT)),
      tone: document.querySelector(LIT)?.dataset.destinationTone ?? document.querySelector(LIT)?.dataset.levelDestination, lit: document.querySelectorAll(LIT).length, camera: box(document.querySelector('video')) }; });
  await page.screenshot({ path: `${SHOTS}${name}-${tag}.png` }); check(`${name}: no scrolling, fits, 44px targets${visual ? `, ${visual} shown` : ''}`, m && !m.over.length && !m.wide && !m.small.length && (!visual || (m.visual?.[0] === visual && m.visual[2] >= 56)) && (visual !== 'map' || m.lit === 1), m); };
process.on('uncaughtException', async e => { console.log('STOPPED', String(e).split('\n').slice(0, 4).join(' | '), 'seen', JSON.stringify(seen), 'errors', JSON.stringify(errors)); await page.screenshot({ path: `${SHOTS}failed-${tag}.png` }); process.exit(1); });
await page.goto(`${O}/phone#${'c0de'.padEnd(43, 'A')}`); await btn('Start').tap({ timeout: 90000 }); await tap(/Pick 6 units/); await tap('Start picking');
await head('C-12'); await page.getByLabel('Map of C-12').waitFor({ timeout: 10000 }); await measure('01-bin', 'map'); await tap('Start camera'); await page.getByLabel('Starting camera').waitFor({ state: 'detached', timeout: 30000 }); await measure('02-bin-camera', 'map');
await page.evaluate(() => { window.__item = 'C-12'; }); await text('Bin C-12'); check('accepted bin turns confirmed', await page.locator('[data-destination-tone=confirmed]').count() === 1); await page.evaluate(() => { window.__item = null; }); await page.waitForTimeout(1200);
await head(/Merino/); await measure('03-item', 'product'); await show('SOCKS', 'Scan the label on the item'); await show('LSU-A', '1 of 2 labels scanned'); await measure('04-number', 'product'); await show('LSU-A', 'Already scanned'); await show('LSU-B', '2 of 2 labels scanned'); await tap('One more'); await measure('05-full', 'product');
check('camera scans sent nothing', sent.length === 0, seen); lose = 'before'; await tap('Confirm 3 picked'); await page.getByText('Your last save isn’t confirmed').or(page.getByText('Paused, no connection')).first().waitFor({ timeout: 10000 }); await page.waitForTimeout(2500); await measure('06-unknown');
check('never-arrived save is not repeated by itself', sent.length === 1); await page.getByText('Your last save isn’t confirmed').waitFor({ timeout: 10000 }); await tap('Try again'); await text('Picked 3'); check('try again repeats the same request once', sent.length === 2 && JSON.stringify(sent[0]) === JSON.stringify(sent[1]) && results.size === 1);
await head('E-07-L2'); await measure('07-rack-level', 'map'); await type('E-07-L2'); await head(/Insulated/); await page.waitForTimeout(800); await type('BOTTLE'); await text('Right item'); await tap('One more'); await measure('08-long-name', 'product');
await tap('Confirm 1 of 2 picked'); await text('Look in E-07-L2 once more.'); await measure('09-missing'); lose = 'after'; await tap('Report 1 missing'); await head('D-01'); check('lost answer: reported once', sent.filter(s => s.exception_type).length === 1);
await tap('Report problem'); await measure('10-problem'); await page.keyboard.press('Escape'); await btn('Item not found').waitFor({ state: 'detached', timeout: 10000 });
await page.reload(); await tap('Start picking'); await head('D-01'); check('reload continues at the first remaining item', true); await type('D-01'); await head('Camp Mug'); await page.waitForTimeout(800); await measure('11-one-unit', 'product'); await type('MUG'); await btn('Finish picking').waitFor({ timeout: 10000 }); await measure('12-finish');
lose = 'finish'; await tap('Finish picking'); await head('Picking done'); await page.screenshot({ path: `${SHOTS}13-done-${tag}.png` }); check('lost finish answer ends finished', state === 'pick_complete'); check('one result for each item', results.size === 3 && sent.length === 4); check('no page errors', !errors.length, errors);
fs.writeFileSync(new URL(`./result-${tag}.json`, import.meta.url), JSON.stringify(out, null, 1)); await browser.close();
