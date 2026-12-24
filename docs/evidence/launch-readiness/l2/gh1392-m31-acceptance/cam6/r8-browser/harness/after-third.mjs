import { open, check, save, codes, png, chromium } from './kit2.mjs';
import { readFileSync } from 'node:fs'; import { fileURLToPath } from 'node:url';
const [w, h] = process.argv[2].split('x').map(Number), V = `[${w}x${h}]`, grey = [['#8c8c8c', 0, 0, 1280, 720]];
// Bars are about 245 wide at s .75, so the second spans 807..1052, inside the frame (208..1072). Moving in to s 2.2 puts it at 1130 or beyond: outside.
const pair = ([a, b]) => [{ k: a, x: 640, y: 360, s: .75 }, { k: b, x: 930, y: 360, s: .75 }], small = k => [{ k, x: 640, y: 360, s: .75 }], near = k => [{ k, x: 640, y: 360, s: 2.2 }];
// Only whether the labels can be read is checked here, never what the guard does with them.
const names = []; for (let i = 0; i < 24; i++) { const v = 'RT' + String.fromCharCode(65 + i) + 'MKD'; codes[v] = await png('code128', v); names.push(v); }
const b0 = await chromium.launch(), q = await b0.newPage(); await q.addScriptTag({ content: readFileSync(fileURLToPath(new URL('./p3.js', import.meta.url)), 'utf8') });
const read = items => q.evaluate(async ([codes, floor, items]) => { const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'); for (const [f, x, y, w, h] of floor) { g.fillStyle = f; g.fillRect(x, y, w, h); }
  for (const i of items) { const m = new Image(); m.src = codes[i.k]; await m.decode(); g.drawImage(m, i.x - m.width * i.s / 2, i.y - m.height * i.s / 2, m.width * i.s, m.height * i.s); }
  const d = document.createElement('canvas'); d.width = 960; d.height = 540; const e = d.getContext('2d'); e.drawImage(c, 0, 0, 960, 540); const p = e.getImageData(0, 0, 960, 540).data, l = new Uint8ClampedArray(960 * 540); for (let i = 0; i < l.length; i++) l[i] = (p[i * 4] + 2 * p[i * 4 + 1] + p[i * 4 + 2]) >> 2;
  const f = { luminance: l, width: 960, height: 540 }; return window.L.readTarget(f, window.L.targetIn(f, { wide: .9, tall: .6 })).map(r => r.value).sort(); }, [codes, grey, items]);
let two, third, tried = 0; for (let i = 0; i + 1 < names.length && !two; i += 2) { tried++; const t = names.slice(i, i + 2); if ((await read(pair(t))).join() === t.join()) two = t; }
for (const k of names) if (!third && !two?.includes(k) && (await read(small(k))).join() === k && (await read(near(k))).join() === k) third = k;
await b0.close(); console.log('labels', { two, third, pairsTried: tried }); if (!two || !third) { console.log('NO READABLE LABELS'); process.exit(2); }
const a = await open({ w, h }), p = a.page, status = () => p.locator('[role=status]').allInnerTexts().then(t => t.join('|')), n = () => a.scans().length;
await a.toScanInfo(); await a.camera(); await p.evaluate(x => { window.__floor = x; }, grey);
await a.show(pair(two)); const guarded = await a.until(async () => (await status()).includes('Aim at one barcode.'), 3000); await p.waitForTimeout(500);
check(`${V} precondition: both labels were read together, the worker is told to aim, nothing captured`, guarded && n() === 0, { guarded, got: a.scans() });
await a.show(small(third)); await p.waitForTimeout(1500); const says = await status(), held = n() === 0; await a.shot(`34-third-${w}`);
check(`${V} a different barcode under the mark does not release the guard`, guarded && held && /Aim at one barcode\.|Move closer or type\./.test(says), { held, says, got: a.scans() });
const t = Date.now(); await a.show(near(third)); const ok = await a.until(() => n() > 0, 3000), ms = Date.now() - t; await p.waitForTimeout(600);
check(`${V} moving in until the other is outside the frame reads it once, with no tap`, guarded && held && ok && a.scans().join() === third, { ms, got: a.scans() });
check(`${V} no errors, nothing left the page`, !a.srv.errors.length && !a.srv.leaked.length, { e: a.srv.errors, l: a.srv.leaked });
await a.browser.close(); save(`after-third-${w}x${h}.json`);
