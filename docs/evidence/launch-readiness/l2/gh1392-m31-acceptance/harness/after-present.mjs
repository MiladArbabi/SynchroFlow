import { open, check, save, IDLE } from './kit2.mjs';
const rec = async (label, before, ms, after, blur) => { const a = await open(); await a.toScanInfo(); await a.camera(); await a.show('MUG111'); await a.until(() => a.scans().length === 1); await a.page.waitForTimeout(700);
  await a.show(before, blur); await a.page.waitForTimeout(ms); await a.show(after); await a.page.waitForTimeout(1600); const n = a.scans().filter(s => s === 'MUG111').length; const v = await a.page.evaluate(() => window.__buzz.length); await a.browser.close(); return { label, reads: n, signals: v, all: a.scans() }; };
{ const above = [{ k: 'BIN007', y: 120, s: 0.9 }, { k: 'NOPE99', y: 600, s: 0.9 }, 'MUG111']; const r = await rec('stays in view while two others join', above, 2000, 'MUG111'); check('stationary barcode, two others in view 2 s: read once', r.reads === 1, r); }
{ const r = await rec('taken away 1.5 s and shown again', [], 1500, 'MUG111'); check('deliberate re-presentation after 1.5 s: read twice', r.reads === 2, r); }
{ const r = await rec('taken away 0.6 s', [], 600, 'MUG111'); check('NOTE quick re-presentation after 0.6 s', null, r); }

{ const a = await open(); await a.toScanInfo(); await a.camera(); await a.show('MUG111'); await a.until(() => a.scans().length === 1); await a.page.waitForTimeout(500);
  for (let i = 1; i <= 12; i++) { await a.show([{ k: 'MUG111', x: 640 + i * 12, y: 360 - i * 6, s: 1.6 - i * 0.03 }], 12); await a.page.waitForTimeout(200); } await a.show([{ k: 'MUG111', x: 784, y: 288, s: 1.24 }]); await a.page.waitForTimeout(1500); check('drifting and pulling back while blurred: read once', a.scans().length === 1, a.scans()); await a.browser.close(); }
save('after-present.json');
