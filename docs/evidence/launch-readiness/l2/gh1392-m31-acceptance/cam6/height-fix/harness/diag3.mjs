import { chromium, codes, png } from './kit2.mjs'; import { readFileSync } from 'node:fs'; import { fileURLToPath } from 'node:url';
const src = readFileSync(fileURLToPath(new URL('./after-target.mjs', import.meta.url)), 'utf8'); const pick = src.slice(src.indexOf('const full ='), src.indexOf('const a = await open'));
const { floors, lays } = new Function(pick + 'return { floors, lays };')();
for (const v of ['QXBTZW', 'QXBUZW', 'QXBVZW']) codes[v] = await png('code128', v);
const b = await chromium.launch(), p = await b.newPage(); await p.addScriptTag({ content: readFileSync(fileURLToPath(new URL('./p3.js', import.meta.url)), 'utf8') });
console.log((await p.evaluate(async ([codes, floors, lays]) => {
  const L = window.L, img = {}, out = []; for (const k in codes) { img[k] = new Image(); img[k].src = codes[k]; await img[k].decode(); }
  const frame = (f, items) => { const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'); for (const [q, x, y, w, h] of f) { g.fillStyle = q; g.fillRect(x, y, w, h); } for (const i of items) { const m = img[i.k], s = i.s ?? 1.6; g.drawImage(m, (i.x ?? 640) - m.width * s / 2, (i.y ?? 360) - m.height * s / 2, m.width * s, m.height * s); }
    const d = document.createElement('canvas'); d.width = 960; d.height = 540; const e = d.getContext('2d'); e.drawImage(c, 0, 0, 960, 540); const q = e.getImageData(0, 0, 960, 540).data, l = new Uint8ClampedArray(960 * 540); for (let i = 0; i < l.length; i++) l[i] = (q[i * 4] + 2 * q[i * 4 + 1] + q[i * 4 + 2]) >> 2; return { luminance: l, width: 960, height: 540 }; };
  const say = r => r.map(d => d.value).join('+') || 'NONE'; const names = Object.keys(floors); let T;
  const R = x => Object.values(x).map(Math.round).join(','), F = floors.grey; T = L.targetIn({ width: 960, height: 540 }, { wide: .9, tall: .6 });
  const pair = [{ k: 'QXBTZW', x: 640, y: 360, s: .75 }, { k: 'QXBUZW', x: 930, y: 360, s: .75 }], C = [{ k: 'QXBVZW', s: .75 }];
  let known = []; for (const [n, items] of [['pair', pair], ['pair', pair], ['third', C], ['third', C]]) { const f = frame(F, items), q = L.readTarget(f, T); known = L.stillInFrame(known, q, T); out.push(`${n}: read ${q.map(d => d.value + ' ' + R(d.place) + (L.underMark(d, T) ? ' UNDER MARK' : '')).join(' ; ') || 'none'} | whole picture ${say(L.readBarcodes(f))} | guard ${known.map(d => d.value + ' ' + R(d.box)).join(' ; ') || 'off'}`); }
  for (const k of ['QXBTZW', 'QXBUZW']) out.push(`${k} alone at the mark: ${say(L.readTarget(frame(F, [{ k, s: .75 }]), T))}`);
  { const f = frame(floors.shelf, [{ k: 'QXBTZW', s: 1.2 }]); out.push(`shelf single: frame ${say(L.readTarget(f, T))}, whole picture ${say(L.readBarcodes(f))}`); }
  return out.join('\n'); }, [codes, floors, lays]))); await b.close();
