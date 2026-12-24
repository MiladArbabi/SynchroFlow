import { chromium, codes } from './kit2.mjs'; import { readFileSync } from 'node:fs'; import { fileURLToPath } from 'node:url';
const src = readFileSync(fileURLToPath(new URL('./after-target.mjs', import.meta.url)), 'utf8'); const pick = src.slice(src.indexOf('const full ='), src.indexOf('const a = await open'));
const { floors, lays } = new Function(pick + 'return { floors, lays };')();
const b = await chromium.launch(), p = await b.newPage(); await p.addScriptTag({ content: readFileSync(fileURLToPath(new URL('./p3.js', import.meta.url)), 'utf8') });
console.log((await p.evaluate(async ([codes, floors, lays]) => {
  const L = window.L, img = {}, out = []; for (const k in codes) { img[k] = new Image(); img[k].src = codes[k]; await img[k].decode(); }
  const frame = (f, items) => { const c = document.createElement('canvas'); c.width = 1280; c.height = 720; const g = c.getContext('2d'); for (const [q, x, y, w, h] of f) { g.fillStyle = q; g.fillRect(x, y, w, h); } for (const i of items) { const m = img[i.k], s = i.s ?? 1.6; g.drawImage(m, (i.x ?? 640) - m.width * s / 2, (i.y ?? 360) - m.height * s / 2, m.width * s, m.height * s); }
    const d = document.createElement('canvas'); d.width = 960; d.height = 540; const e = d.getContext('2d'); e.drawImage(c, 0, 0, 960, 540); const q = e.getImageData(0, 0, 960, 540).data, l = new Uint8ClampedArray(960 * 540); for (let i = 0; i < l.length; i++) l[i] = (q[i * 4] + 2 * q[i * 4 + 1] + q[i * 4 + 2]) >> 2; return { luminance: l, width: 960, height: 540 }; };
  const say = r => r.map(d => d.value).join('+') || 'NONE'; const names = Object.keys(floors); let T;
  names.forEach((fn, n) => { const F = floors[fn], empty = frame(F, []); T = L.targetIn(empty, { wide: .9, tall: .6 }); const one = frame(F, [{ k: 'MUG111', s: 1.2 }]), r = L.readTarget(one, T); const next = floors[names[n + 1]]; const seen = r[0] && L.sight(one, r[0].box);
    out.push(`${fn}: single ${say(r)}; taken away, still held: ${seen ? !!L.follow(seen, empty, []) : '-'}`);
    for (const [ln, { two, zoom, dy }] of Object.entries(lays)) { const f = frame(F, two), q = L.readTarget(f, T), c = two[1], at = l => ({ ...l, x: 640 + (l.x - c.x) * zoom, y: 360 + dy + (l.y - c.y) * zoom, s: l.s * zoom }); const m = frame(F, [at(two[0]), at(c)]), z = L.readTarget(m, T); const known = L.stillInFrame(L.stillInFrame([], q, T), z, T); const s = z[0] && L.sight(m, z[0].box);
      out.push(`   ${ln}: pair ${say(q)} | moved in ${say(z)}, guard ${known.length} | then empty, held: ${s ? !!L.follow(s, empty, []) : '-'} | whole picture pair ${say(L.readBarcodes(f))}`); } });
  out.push('small off mark s .5: ' + say(L.readTarget(frame(floors.grey, [{ k: 'BIN007', x: 640, y: 516, s: .5 }]), T)) + ', s .8: ' + say(L.readTarget(frame(floors.grey, [{ k: 'BIN007', x: 640, y: 480, s: .8 }]), T)));
  return out.join('\n'); }, [codes, floors, lays]))); await b.close();
