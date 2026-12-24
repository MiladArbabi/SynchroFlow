import { open, check, save, codes, png } from './kit2.mjs';
// A fresh label for every scene: a label already read stays read while anything still resembles it.
const fresh = []; for (let i = 0; i < 60; i++) { const v = 'QX' + [i / 26 | 0, i % 26].map(n => String.fromCharCode(65 + n)).join('') + 'ZW'; codes[v] = await png('code128', v); fresh.push(v); }
const next = () => fresh.shift();
const [w, h] = process.argv[2].split('x').map(Number), V = `[${w}x${h}]`;
const full = c => [[c, 0, 0, 1280, 720]];
const shelf = Array.from({ length: 24 }, (_, i) => [['#a33', '#357', '#ddd', '#563', '#caa', '#222'][i % 6], (i % 8) * 160 + 10, Math.floor(i / 8) * 240 + 10, 130, 200]);
const floors = { grey: full('#8c8c8c'), dark: full('#33363c'), 'carton with tape': [...full('#b08d5f'), ['#d8c9a5', 0, 330, 1280, 60]], white: full('#e8e8e4'), shelf: [...full('#7c7468'), ...shelf] };
// `zoom`: how far the worker moves in on the second label; `dy`: where on it they aim, away from the first.
const lays = { 'one above the other': { two: [{ k: 'MUG111', x: 640, y: 240, s: .9 }, { k: 'BIN007', x: 640, y: 470, s: .9 }], zoom: 1.9, dy: 0 },
  'small, close': { two: [{ k: 'MUG111', x: 640, y: 285, s: .8 }, { k: 'BIN007', x: 640, y: 435, s: .8 }], zoom: 2.1, dy: -90 },
  'one under the mark': { two: [{ k: 'MUG111', x: 640, y: 490, s: .8 }, { k: 'BIN007', x: 640, y: 330, s: .8 }], zoom: 2.1, dy: 90 },
  'two sizes': { two: [{ k: 'MUG111', x: 430, y: 300, s: 1 }, { k: 'BIN007', x: 880, y: 400, s: .75 }], zoom: 2.6, dy: 0 } };
const a = await open({ w, h }), p = a.page, status = () => p.locator('[role=status]').allInnerTexts().then(t => t.join('|'));
const floor = f => p.evaluate(x => { window.__floor = x; }, f), says = t => a.until(async () => (await status()).includes(t), 3000), n = () => a.scans().length;
const clear = async () => { await a.show([]); await p.waitForTimeout(700); if (await p.getByRole('dialog').count()) { await p.keyboard.press('Escape'); await p.getByRole('dialog').waitFor({ state: 'detached' }); } };
await a.toScanInfo(); await a.camera(); await floor(floors.grey);
// The drawn frame against the picture: same place, and the edge decides.
const r = await p.evaluate(() => { const v = document.querySelector('video').getBoundingClientRect(), f = document.querySelector('[data-testid=scan-frame]').getBoundingClientRect(); const z = Math.max(v.width / 1280, v.height / 720), x0 = v.x + v.width / 2 - 640 * z, y0 = v.y + v.height / 2 - 360 * z; return { left: (f.left - x0) / z, top: (f.top - y0) / z, right: (f.right - x0) / z, bottom: (f.bottom - y0) / z, seenLeft: (v.left - x0) / z }; });
check(`${V} drawn frame lies on the scanned area (208, 144, 1072, 576)`, Math.abs(r.left - 208) < 4 && Math.abs(r.top - 144) < 4 && Math.abs(r.right - 1072) < 4 && Math.abs(r.bottom - 576) < 4, r);
await a.shot(`30-frame-${w}`);
await a.show([{ k: 'BIN007', x: 80, y: 360, s: .36 }]); await p.waitForTimeout(1000); check(`${V} outside the preview: not read, no message`, n() === 0 && !(await status()).includes('Aim'), await status());
await a.show([{ k: 'BIN007', x: 640, y: r.bottom + 60, s: .5 }]); await p.waitForTimeout(1000); check(`${V} visible, below the frame: not read, no message`, n() === 0 && !(await status()).includes('Aim'), await status());
await a.show([{ k: 'BIN007', x: 640, y: 480, s: .8 }]); check(`${V} in the frame, off the mark: told to aim, not read`, await says('Aim at one barcode.') && (await p.waitForTimeout(700), n() === 0), await status()); await a.shot(`31-aim-${w}`); await clear();
for (const [fn, f] of Object.entries(floors)) { await floor(f); const b = n(), t = Date.now(); const k = next(); await a.show({ k, s: 1.2 }); const ok = await a.until(() => n() > b, 3000), ms = Date.now() - t; await p.waitForTimeout(500); check(`${V} ${fn}: one barcode under the mark, read once with no tap`, ok && a.scans().slice(b).join() === k, { ms, got: a.scans().slice(b) }); await clear(); }
let first = true;
for (const [fn, f] of Object.entries(floors)) for (const [ln, { two: lay, zoom, dy }] of Object.entries(lays)) {
  const two = lay.map(l => ({ ...l, k: next() })); await floor(f); const b = n(); await a.show(two); const aim = await says('Aim at one barcode.'); await p.waitForTimeout(500); const q1 = n() === b; if (first) await a.shot(`32-two-${w}`);
  await a.show([{ ...two[0], b: 14 }, two[1]]); await p.waitForTimeout(600); const q2 = n() === b; await a.show([two[0], { ...two[1], b: 14 }]); await p.waitForTimeout(600); const q3 = n() === b;
  check(`${V} ${fn}, ${ln}: told to aim, nothing read, also with either blurred`, aim && q1 && q2 && q3, { aim, q1, q2, q3, got: a.scans().slice(b) });
  if (first) { await a.show(two[1]); const said = await says('Move closer or type.'); await p.waitForTimeout(3000); check(`${V} other taken away, phone still: not read, told to move closer`, said && n() === b, { said, got: a.scans().slice(b) }); await a.shot(`33-closer-${w}`); first = false; }
  const c = two[1], at = l => ({ ...l, x: 640 + (l.x - c.x) * zoom, y: 360 + dy + (l.y - c.y) * zoom, s: l.s * zoom }); const t = Date.now(); await a.show([at(two[0]), at(c)]); const ok = await a.until(() => n() > b, 3000), ms = Date.now() - t; await p.waitForTimeout(300);
  check(`${V} ${fn}, ${ln}: moving in on one reads it, with no tap`, ok && a.scans().slice(b).join() === c.k, { ms, got: a.scans().slice(b), says: await status() }); await clear(); }
{ await floor(floors.grey); const b = n(); await a.show([{ k: next(), x: 640, y: 360, s: .75 }, { k: next(), x: 930, y: 360, s: .75 }]); await says('Aim at one barcode.'); const third = next(); await a.show({ k: third, s: .75 }); await p.waitForTimeout(1500); const held = n() === b; const says3 = await status(); await a.show({ k: third, s: 1.95 }); const ok = await a.until(() => n() > b, 3000); check(`${V} a third barcode waits for position, then is read`, held && ok && a.scans().slice(b).join() === third, { held, says3, got: a.scans().slice(b) }); await clear(); }
{ await floor(floors.shelf); const b = n(), f = p.getByRole('textbox', { name: 'Type a code' }); await a.show({ k: next(), s: 1.2 }); await p.waitForTimeout(600); await f.fill('BIN007'); await f.press('Enter'); check(`${V} typing works with the camera on the shelf surface`, await a.until(() => a.scans().slice(b).includes('BIN007'), 3000), a.scans().slice(b)); await clear(); await floor(floors.grey); }
{ const b = n(); await a.show({ k: 'EAN', s: 1.2 }); await a.until(() => n() > b, 3000); await clear(); await a.show({ k: 'QR', s: 1 }); await a.until(() => n() > b + 1, 3000); check(`${V} EAN-13 and QR read under the mark`, a.scans().slice(b).join() === '7350012340018,LSU-QR-1', a.scans().slice(b)); }
check(`${V} no errors, nothing left the page`, !a.srv.errors.length && !a.srv.leaked.length, { e: a.srv.errors, l: a.srv.leaked });
await a.browser.close(); save(`after-target-${w}x${h}.json`);
