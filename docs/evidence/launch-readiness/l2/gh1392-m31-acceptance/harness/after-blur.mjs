import { open, check, save, IDLE } from './kit2.mjs';
const rec = async (label, before, ms, after, blur) => { const a = await open(); await a.toScanInfo(); await a.camera(); await a.show('MUG111'); await a.until(() => a.scans().length === 1); await a.page.waitForTimeout(700);
  await a.show(before, blur); await a.page.waitForTimeout(ms); await a.show(after); await a.page.waitForTimeout(1600); const n = a.scans().filter(s => s === 'MUG111').length; const v = await a.page.evaluate(() => window.__buzz.length); await a.browser.close(); return { label, reads: n, signals: v, all: a.scans() }; };
for (const ms of (process.argv[2] ?? '').split(',').filter(Boolean).map(Number)) { const r = await rec(`still in place, unreadable ${ms} ms`, 'MUG111', ms, 'MUG111', 14); check(`stationary barcode, blur ${ms} ms: read once`, r.reads === 1, r); }
save(`after-blur-${process.argv[3]}.json`);
