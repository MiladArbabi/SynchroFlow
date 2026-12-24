// GH-1392 M3.4 acceptance helpers: real backend, simulated camera, merchant gate opened only inside the test browser.
import { createRequire } from 'node:module'; import fs from 'node:fs';
const require = createRequire(import.meta.url);
export const { chromium } = require('playwright'); const bwip = require('bwip-js');
export const O = 'http://127.0.0.1:5491'; const DIR = new URL('./', import.meta.url).pathname; export const SHOTS = `${DIR}shots/`; fs.mkdirSync(SHOTS, { recursive: true });
export const ctl = async code => { const r = await fetch('http://127.0.0.1:13993/', { method: 'POST', body: code }); const j = await r.json(); if (!r.ok) throw new Error(`CONTROL ${j.error}`); return j; };
export const png = async t => 'data:image/png;base64,' + (await bwip.toBuffer({ bcid: 'code128', text: t, scale: 3, height: 18, backgroundcolor: 'FFFFFF', paddingwidth: 12, paddingheight: 6 })).toString('base64');
export const GATE = `import { PhonePickPage } from '/src/phone/PhonePickPage.tsx'; import { PhoneCountPage } from '/src/phone/PhoneCountPage.tsx'; export const PHONE_WORKFLOWS = { pick: PhonePickPage, count: PhoneCountPage };`;
export const results = []; let area = '';
export const section = n => { area = n; console.log(`\n== ${n} ${new Date().toTimeString().slice(0, 8)}`); };
export const check = (n, ok, d = '') => { results.push({ area, n, ok: !!ok, d }); console.log(ok ? 'PASS' : 'FAIL', n, ok ? '' : typeof d === 'string' ? d : JSON.stringify(d)); return !!ok; };
/** One journey that breaks does not stop the others. */
export const journey = async (n, page, run) => { section(n); try { await run(); } catch (e) { check(`${n}: stopped`, false, String(e).split('\n').slice(0, 5).join(' | ')); try { await page()?.screenshot({ path: `${SHOTS}stop-${n.replace(/\W+/g, '-')}.png` }); console.log('ON SCREEN:', (await page().locator('body').innerText()).replace(/\n+/g, ' | ').slice(0, 500)); } catch { /* closed */ } } };
let nIp = 0; const PHOTO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#e9e2d6"/><path d="M70 30h50v80l40 30-20 30-70-40z" fill="#a4553a"/></svg>';
async function common(ctx) {
  await ctx.setExtraHTTPHeaders({ 'X-Forwarded-For': `10.150.${Math.floor(++nIp / 250)}.${nIp % 250 + 1}` });
  await ctx.route(u => !u.href.startsWith(O) && !/^(data|blob):/.test(u.href), r => /^fonts\./.test(new URL(r.request().url()).hostname) ? r.continue() : r.abort());
  await ctx.route(u => u.pathname.endsWith('/phone/phoneWorkflows.ts'), r => r.fulfill({ contentType: 'application/javascript', body: GATE }));
  await ctx.route(u => u.pathname === '/m34-photo.svg', r => r.fulfill({ contentType: 'image/svg+xml', body: PHOTO }));
}
/** A phone: viewport, touch, simulated camera, recorded requests and one-shot network faults that still reach the real server. */
export async function phone(browser, { size = '390x844', theme = 'light', codes = {}, textScale } = {}) {
  const [w, h] = size.split('x').map(Number);
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['camera'], colorScheme: theme });
  await common(ctx); const page = await ctx.newPage(); const p = { ctx, page, errors: [], sent: [], answers: [], lose: null, down: false, size, theme };
  page.setDefaultTimeout(9000); page.on('pageerror', e => p.errors.push(String(e)));
  await ctx.route(u => u.href.startsWith(`${O}/api/`), async r => {
    const q = r.request(), path = new URL(q.url()).pathname.replace('/api/v1', ''); const write = q.method() !== 'GET';
    if (p.down) return r.abort('connectionfailed').catch(() => {});
    const hit = p.lose && p.lose.match.test(path) && write ? p.lose : null; if (hit) p.lose = null;
    if (write) p.sent.push({ path, body: q.postDataJSON?.() ?? null });
    if (hit?.when === 'before') return r.abort('connectionfailed').catch(() => {});
    try { const res = await r.fetch(); const text = await res.text(); p.answers.push({ method: q.method(), path, status: res.status(), text: text.slice(0, 60000) });
      if (hit?.when === 'after') { if (hit.then === 'down') p.down = true; return await r.abort('connectionfailed'); } await r.fulfill({ response: res, body: text }); } catch { r.abort().catch(() => {}); } });
  await page.addInitScript(([t, scale]) => { localStorage.setItem('lasyncro.phone.theme', t); if (scale) addEventListener('DOMContentLoaded', () => { document.documentElement.style.setProperty('-webkit-text-size-adjust', `${scale}%`); }); }, [theme, textScale]);
  const img = {}; for (const [k, v] of Object.entries(codes)) img[k] = await png(v);
  await page.addInitScript(codes => { const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'), img = {}; for (const [k, s] of Object.entries(codes)) { img[k] = new Image(); img[k].src = s; }
    window.__item = null; const real = window.requestAnimationFrame.bind(window); const paint = () => { g.fillStyle = '#b9a88e'; g.fillRect(0, 0, 1280, 720); const m = img[window.__item]; if (m) { const k = Math.min(1.4, 900 / m.width); g.drawImage(m, 640 - m.width * k / 2, 360 - m.height * k / 2, m.width * k, m.height * k); } real(paint); }; paint();
    navigator.mediaDevices.getUserMedia = async () => c.captureStream(30); }, img);
  p.btn = n => page.getByRole('button', { name: n, exact: typeof n === 'string' }); p.tap = n => p.btn(n).first().tap({ timeout: 8000 });
  p.text = t => page.getByText(t, typeof t === 'string' ? { exact: true } : undefined).first().waitFor({ timeout: 8000 }); p.head = n => page.getByRole('heading', { name: n }).first().waitFor({ timeout: 8000 });
  p.has = async t => await page.getByText(t).count() > 0;
  p.hold = c => page.evaluate(c => { window.__item = c; }, c);
  p.show = async (c, t) => { await p.hold(c); try { await p.text(t); } finally { await p.hold(null); } await page.waitForTimeout(1200); };
  p.camera = async () => { await p.tap('Start camera'); await page.getByLabel('Starting camera').waitFor({ state: 'detached', timeout: 15000 }); await page.locator('video').waitFor({ timeout: 8000 }); };
  p.type = async v => { const f = page.getByLabel('Type a code'); await f.fill(v, { timeout: 8000 }); await f.press('Enter'); };
  p.writes = re => p.sent.filter(s => re.test(s.path));
  p.open = async link => { await page.goto(link, { timeout: 60000 }); };
  p.measure = async (name, visual) => { await page.waitForTimeout(350); const m = await page.evaluate(() => { const LIT = '[data-destination-tone],[data-level-destination]', d = document.querySelector('[role=dialog]'), root = d ?? document.querySelector('[data-testid=phone-workflow]') ?? document.querySelector('[data-testid=phone-layout]'); if (!root) return null;
      const over = [root, ...root.querySelectorAll('*')].filter(e => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1).map(e => e.scrollHeight - e.clientHeight);
      const b = [...root.querySelectorAll('button,input,a')].filter(e => e.offsetParent && !e.disabled), small = b.filter(e => e.tagName !== 'INPUT' && (e.offsetHeight < 44 || e.offsetWidth < 44)).map(e => `${e.innerText || e.ariaLabel} ${e.offsetWidth}x${e.offsetHeight}`);
      const cut = b.filter(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1 || r.bottom > innerHeight + 1 || r.top < -1); }).map(e => e.innerText || e.ariaLabel);
      const vis = [...root.querySelectorAll('button')].filter(e => e.offsetParent && e.innerText); const overlap = []; for (let i = 0; i < vis.length; i++) for (let j = i + 1; j < vis.length; j++) { const a = vis[i].getBoundingClientRect(), c = vis[j].getBoundingClientRect(); if (Math.min(a.right, c.right) - Math.max(a.left, c.left) > 2 && Math.min(a.bottom, c.bottom) - Math.max(a.top, c.top) > 2) overlap.push(`${vis[i].innerText}/${vis[j].innerText}`); }
      const box = e => { if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }; const v = document.querySelector('[data-testid^=phone-visual]');
      return { over, wide: document.documentElement.scrollWidth > innerWidth, small, cut, overlap, visual: v && [v.dataset.testid.slice(13), ...box(v)], lit: document.querySelectorAll(LIT).length, bin: box(document.querySelector(LIT)), camera: box(document.querySelector('video')), bg: getComputedStyle(root).backgroundColor }; });
    await page.screenshot({ path: `${SHOTS}${name}-${size}-${theme}${textScale ? `-text${textScale}` : ''}.png` });
    check(`${name} ${size} ${theme}${textScale ? ` text ${textScale}%` : ''}: no scrolling, nothing cut off, 44px targets${visual ? `, ${visual} shown` : ''}`, m && !m.over.length && !m.wide && !m.small.length && !m.cut.length && !m.overlap.length && (!visual || (m.visual?.[0] === visual && m.visual[2] >= 44)) && (visual !== 'map' || m.lit === 1), m); return m; };
  return p;
}
export async function computer(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } }); await common(ctx); const page = await ctx.newPage(); const c = { ctx, page, errors: [], answers: [] };
  page.setDefaultTimeout(15000); page.on('pageerror', e => c.errors.push(String(e)));
  page.on('response', r => { if (r.url().includes('/api/')) c.answers.push([r.request().method(), new URL(r.url()).pathname, r.status()]); }); return c;
}
export const save = f => fs.writeFileSync(`${DIR}${f}`, JSON.stringify(results, null, 1));

export async function login(c, name) { const people = await ctl('return people'); const { page } = c; await page.goto(`${O}/login`, { timeout: 60000 }); await page.locator('input').first().fill(people[name].email); await page.locator('input[type=password]').first().fill(people[name].password);
  await page.keyboard.press('Enter'); await page.getByRole('button', { name: 'Use phone' }).first().waitFor({ timeout: 30000 }); }
/** Reads the QR picture that the computer shows, as a phone camera would. */
export async function readQr(browser, c) { const src = await c.page.getByAltText('Code to scan with the phone').getAttribute('src', { timeout: 10000 }); const ctx = await browser.newContext(); const page = await ctx.newPage();
  await page.addScriptTag({ path: new URL('../../../../../node_modules/@zxing/library/umd/index.min.js', import.meta.url).pathname });
  const link = await page.evaluate(async s => { const i = new Image(); i.src = s; await i.decode(); const why = []; for (const k of [1, 2, 3, 0.75, 1.5, 0.5]) { const c = document.createElement('canvas'), pad = 40; c.width = i.width * k + 2 * pad; c.height = i.height * k + 2 * pad; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingEnabled = k < 1; g.drawImage(i, pad, pad, i.width * k, i.height * k);
    try { return (await new ZXing.BrowserQRCodeReader().decodeFromImageUrl(c.toDataURL())).getText(); } catch (e) { why.push(`${k}:${e?.name ?? e}`); } } throw new Error(`QR ${i.width}px not decoded ${why}`); }, src); await ctx.close(); return link; }
export const isOnce = async (id, before, want) => { const s = await ctl(`return ctx.state('${id}')`); return s; };
/** The same live screen at both sizes, normal and enlarged text, without leaving the step. */
export async function matrix(p, name, visual, sizes = ['360x640', '390x844'], texts = [100, 130]) { const was = p.page.viewportSize();
  for (const s of sizes) for (const t of texts) { const [width, height] = s.split('x').map(Number); await p.page.setViewportSize({ width, height }); await p.page.evaluate(t => document.documentElement.style.setProperty('-webkit-text-size-adjust', `${t}%`), t); await p.page.waitForTimeout(450);
    const m = await p.page.evaluate(() => { const root = document.querySelector('[role=dialog]') ?? document.querySelector('[data-testid=phone-workflow]') ?? document.querySelector('[data-testid=phone-layout]'); const seen = e => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden'; }; const name = e => (e.innerText || e.ariaLabel || e.placeholder || '').trim();
      const over = [root, ...root.querySelectorAll('*')].filter(e => /auto|scroll/.test(getComputedStyle(e).overflowY) && e.scrollHeight > e.clientHeight + 1).map(e => e.scrollHeight - e.clientHeight); const b = [...root.querySelectorAll('button,input:not([type=checkbox])')].filter(seen);
      const small = b.filter(e => e.tagName === 'BUTTON' && !e.disabled && (e.offsetHeight < 44 || e.offsetWidth < 44)).map(e => `${name(e)} ${e.offsetWidth}x${e.offsetHeight}`); const cut = b.filter(e => { const r = e.getBoundingClientRect(); return r.right > innerWidth + 1 || r.left < -1 || r.bottom > innerHeight + 1 || r.top < -1; }).map(name);
      const clip = b.filter(e => e.scrollWidth > e.clientWidth + 2 || e.scrollHeight > e.clientHeight + 4).map(name); const hit = b.filter(e => !e.disabled).filter(e => { const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return top && !e.contains(top) && !top.contains(e) && !e.parentElement.contains(top); }).map(name);
      const v = document.querySelector('[data-testid^=phone-visual]'), r = v?.getBoundingClientRect(), h = document.querySelector('h1'); return { over, wide: document.documentElement.scrollWidth > innerWidth, small, cut, clip, covered: hit, visual: v && r.height ? [v.dataset.testid.slice(13), Math.round(r.width), Math.round(r.height)] : null, h1: h && getComputedStyle(h).fontSize, lit: document.querySelectorAll('[data-destination-tone],[data-level-destination]').length }; });
    await p.page.screenshot({ path: `${SHOTS}m-${name}-${s}-${p.theme}-${t}.png` }); const bad = m.over.length || m.wide || m.small.length || m.cut.length || m.covered.length || m.clip.length;
    check(`${name} ${s} ${p.theme} text ${t}%: no scrolling, nothing cut or covered, 44px targets${visual && t === 100 ? `, ${visual} shown` : ''}`, !bad && (!visual || t !== 100 || m.visual?.[0] === visual), m); }
  await p.page.setViewportSize(was); await p.page.evaluate(() => document.documentElement.style.removeProperty('-webkit-text-size-adjust')); await p.page.waitForTimeout(300); }
/** Every message the worker was shown, with how long it stayed. */
export const watchSays = page => page.evaluate(() => { window.__says = []; const now = new Map(); const look = () => { const on = new Set([...document.querySelectorAll('.MuiAlertTitle-root')].map(e => e.textContent)); for (const t of on) if (!now.has(t)) now.set(t, performance.now()); for (const [t, at] of now) if (!on.has(t)) { window.__says.push([t, Math.round(performance.now() - at)]); now.delete(t); } }; new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true }); });
export const says = page => page.evaluate(() => window.__says);
