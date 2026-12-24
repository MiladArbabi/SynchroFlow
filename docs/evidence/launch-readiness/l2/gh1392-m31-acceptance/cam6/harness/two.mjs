import { chromium, codes } from './kit2.mjs';
import { readFileSync } from 'node:fs'; import { fileURLToPath } from 'node:url';
const b = await chromium.launch(); const p = await b.newPage(); await p.addScriptTag({ content: readFileSync(fileURLToPath(new URL('./page.js', import.meta.url)), 'utf8') });
const out = await p.evaluate(async ([codes, S, X]) => {
  const W = 960, H = 540, L = window.lib; const img = {}; for (const k of ['MUG111', 'BIN007']) { img[k] = new Image(); img[k].src = codes[k]; await img[k].decode(); }
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const mk = () => { const c = document.createElement('canvas'); c.width = W; c.height = H; return c; };
  const floors = {
    plain: g => { g.fillStyle = '#9a8f80'; g.fillRect(0, 0, W, H); },
    white: g => { g.fillStyle = '#e4e4e0'; g.fillRect(0, 0, W, H); },
    dark: g => { g.fillStyle = '#33363c'; g.fillRect(0, 0, W, H); },
    carton: g => { g.fillStyle = '#6d6a66'; g.fillRect(0, 0, W, H); g.fillStyle = '#b08d5f'; g.fillRect(110, 60, 740, 430); g.fillStyle = '#d8c9a5'; g.fillRect(430, 60, 90, 430); },
    shelf: g => { for (let i = 0; i < 6; i++) { g.fillStyle = i % 2 ? '#7c7468' : '#c4b49a'; g.fillRect(0, i * 90, W, 90); } for (let i = 0; i < 9; i++) { g.fillStyle = ['#a33', '#357', '#ddd', '#563', '#caa'][i % 5]; g.fillRect(20 + i * 105, 40 + (i % 3) * 150, 80, 110); } },
    clutter: g => { seed = 11; g.fillStyle = '#888'; g.fillRect(0, 0, W, H); for (let i = 0; i < 60; i++) { const v = 40 + rnd() * 200 | 0; g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(rnd() * W, rnd() * H, 30 + rnd() * 160, 20 + rnd() * 110); } } };
  const label = (g, k, { x = 480, y = 270, s = 1, rot = 0 } = {}) => { const m = img[k]; g.save(); g.translate(x, y); g.rotate(rot * Math.PI / 180); g.scale(s, s); g.drawImage(m, -m.width / 2, -m.height / 2); g.restore(); };
  const frame = (draw, { filter = 'none', after, noise = 6, smear = 0 } = {}) => { const a = mk(); draw(a.getContext('2d')); let c = mk(); let g = c.getContext('2d'); if (smear) { for (let i = 0; i < 12; i++) { g.globalAlpha = 1 / (i + 1); g.drawImage(a, (i - 6) * smear / 12, 0); } g.globalAlpha = 1; } else { g.filter = filter; g.drawImage(a, 0, 0); g.filter = 'none'; } after?.(g);
    const d = g.getImageData(0, 0, W, H).data; const l = new Uint8ClampedArray(W * H); for (let i = 0; i < l.length; i++) l[i] = ((d[i * 4] + 2 * d[i * 4 + 1] + d[i * 4 + 2]) >> 2) + (rnd() - 0.5) * noise; return { luminance: l, width: W, height: H }; };
  const V = window.libs, out = {}; const lays = { side: [[250, 270], [710, 270]], stacked: [[480, 150], [480, 400]], diagonal: [[270, 170], [690, 380]] }; if (X) Object.assign(lays, { tight: [[480 - 175 * S, 270], [480 + 175 * S, 270]], offset: [[480 - 175 * S, 240], [480 + 175 * S, 300]], turned: [[330, 270], [330 + 260 * S, 270, 90]], close: [[480, 270 - 62 * S], [480, 270 + 62 * S]] });
  for (const v of Object.keys(V)) out[v] = { both: 0, one: 0, none: 0, single: 0, singles: 0, wrong: 0, ms1: 0, ms2: 0, ms0: 0, miss: [] };
  for (const s of [S]) for (const [fn, floor] of Object.entries(floors)) {
    const F = Object.entries(lays).map(([n, lay]) => [n, frame(g => { floor(g); label(g, 'MUG111', { s, x: lay[0][0], y: lay[0][1] }); label(g, 'BIN007', { s, x: lay[1][0], y: lay[1][1], rot: lay[1][2] ?? 0 }); })]);
    const one = frame(g => { floor(g); label(g, 'MUG111', { s, x: 500, y: 260 }); }), none = frame(g => floor(g));
    { const L = V.fixed, o = out.fixed; o.stay ??= 0; o.stays ??= 0; o.free ??= 0; o.frees ??= 0; o.lost ??= [];
      for (const [n, lay] of Object.entries(lays)) { const names = ['MUG111', 'BIN007'];
        const pair = f => L.pairOf(f, L.readBarcodes(f)); const still = (q, g) => { const o = L.readBarcodes(g); return o.length !== 1 || L.besideStill(q, g, o[0]); }; const two = (skip, blur) => frame(g => { floor(g); names.forEach((k, i) => { if (i === skip) return; g.filter = i === blur ? 'blur(6px)' : 'none'; label(g, k, { s, x: lay[i][0], y: lay[i][1], rot: lay[i][2] ?? 0 }); g.filter = 'none'; }); });
        const f = two(-1, -1), r = L.readBarcodes(f); if (r.length < 2) continue;
        for (const i of [0, 1]) { const seen = pair(f); const b = two(-1, i), g = two(i, -1);
          o.stays++; if (still(seen, b)) o.stay++; else o.lost.push(`LEFT? ${n}/${fn}@${s}`);
          o.frees++; if (!still(seen, g)) o.free++; else o.lost.push(`stuck ${n}/${fn}@${s}`); } } }
    for (const [v, L] of Object.entries(V)) { const o = out[v];
      for (const [n, f] of F) { const t = performance.now(); const r = L.readBarcodes(f); o.ms2 += performance.now() - t; o[r.length > 1 ? 'both' : r.length ? 'one' : 'none']++; if (r.some(d => !['MUG111', 'BIN007'].includes(d.value))) o.wrong++; if (r.length < 2) o.miss.push(`${n}/${fn}@${s}`); }
      let t = performance.now(); const r = L.readBarcodes(one); o.ms1 += performance.now() - t; o.singles++; if (r.length === 1 && r[0].value === 'MUG111') o.single++; else o.miss.push(`SINGLE ${fn}@${s} ${JSON.stringify(r.map(d => d.value))}`);
      t = performance.now(); if (L.readBarcodes(none).length) o.wrong++; o.ms0 += performance.now() - t; } }
  return out;
}, [codes, Number(process.argv[2]), process.argv[3] === 'x']);
await b.close(); console.log(JSON.stringify(out));
