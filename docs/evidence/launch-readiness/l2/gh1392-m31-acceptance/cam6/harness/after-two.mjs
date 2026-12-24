import { open, check, save } from './kit2.mjs';
const [w, h] = process.argv[2].split('x').map(Number), V = `[${w}x${h}]`;
const full = c => [[c, 0, 0, 1280, 720]];
const shelf = Array.from({ length: 24 }, (_, i) => [['#a33', '#357', '#ddd', '#563', '#caa', '#222'][i % 6], (i % 8) * 160 + 10, Math.floor(i / 8) * 240 + 10, 130, 200]);
const floors = { grey: full('#8c8c8c'), dark: full('#33363c'), 'carton with tape': [...full('#b08d5f'), ['#d8c9a5', 0, 330, 1280, 60]], white: full('#e8e8e4'), shelf: [...full('#7c7468'), ...shelf] };
const lays = { 'one above the other': [{ k: 'MUG111', y: 190, s: 1.1 }, { k: 'BIN007', y: 530, s: 1.1 }], 'small, close': [{ k: 'MUG111', y: 285, s: .8 }, { k: 'BIN007', y: 435, s: .8 }], 'two sizes': [{ k: 'MUG111', y: 170, s: 1.3 }, { k: 'BIN007', x: 600, y: 520, s: .8 }] };
const a = await open({ w, h }), p = a.page, note = p.getByText('Show one barcode at a time'); await a.toScanInfo(); await a.camera(); let first = true;
for (const [fn, floor] of Object.entries(floors)) for (const [ln, two] of Object.entries(lays)) {
  await p.evaluate(f => { window.__floor = f; }, floor); const n = a.scans().length;
  await a.show(two); const seen = await note.waitFor({ timeout: 4000 }).then(() => true, () => false); if (first) { await p.waitForTimeout(300); await a.shot(`20-two-labels-${w}`); first = false; }
  await p.waitForTimeout(400); const q1 = a.scans().length === n;
  await a.show([{ ...two[0], b: 14 }, two[1]]); await p.waitForTimeout(700); const q2 = a.scans().length === n; await a.show([two[0], { ...two[1], b: 14 }]); await p.waitForTimeout(700); const q3 = a.scans().length === n;
  check(`${V} ${fn}, ${ln}: asked for one, nothing read, also with either blurred`, seen && q1 && q2 && q3, { seen, q1, q2, q3, got: a.scans().slice(n) });
  const t = Date.now(); await a.show({ k: 'BIN007', s: 1.6 }); const ok = await a.until(() => a.scans().length > n); const ms = Date.now() - t;
  check(`${V} ${fn}, ${ln}: moving in on one reads it`, ok && a.scans().slice(n).join() === 'BIN007', { ms, got: a.scans().slice(n) });
  await a.show([]); await p.waitForTimeout(1600); if (await p.getByRole('dialog').count()) { await p.keyboard.press('Escape'); await p.getByRole('dialog').waitFor({ state: 'detached' }); } }
check(`${V} no errors, nothing left the page`, !a.srv.errors.length && !a.srv.leaked.length, { e: a.srv.errors, l: a.srv.leaked });
await a.browser.close(); save(`after-two-${w}x${h}.json`);
