import { chromium, computer, phone, login, readQr, ctl, check, journey, section, save, SHOTS, results } from './lib.mjs';
const PICK = 'd1d7b035-7929-442d-bcbf-25f488c830c1'; const b = await chromium.launch({ args: ['--use-fake-device-for-media-stream'] });
const CODES = { 'A-01': 'A-01', 'B-07': 'B-07', BAG: 'BAG-4001', SWE: 'SWE-4002', BEA: 'BEA-4003', U1: 'LSU-SWEATER001', U2: 'LSU-SWEATER002', NOPE: 'ZZZ-0000' };
const c = await computer(b); let p, link; const before = await ctl(`return ctx.state('${PICK}')`);
await journey('1 all-work pairing', () => p?.page ?? c.page, async () => {
  await login(c, 'Sam'); await c.page.getByRole('button', { name: 'Use phone' }).first().click(); await c.page.getByAltText('Code to scan with the phone').waitFor({ timeout: 10000 }); await c.page.screenshot({ path: `${SHOTS}c-qr.png` });
  link = await readQr(b, c); check('the QR picture on the computer decodes to the phone page with the code after #', /^http:\/\/127\.0\.0\.1:5491\/phone#[\w-]{43}$/.test(link), link.replace(/#.*/, '#…'));
  p = await phone(b, { codes: CODES }); await p.open(link); await p.head('Start as Sam?'); check('the code leaves the address bar', !p.page.url().includes('#')); check('says all work', await p.has('All your tasks')); await p.measure('start');
  await p.tap('Start'); await p.head('Your tasks'); await c.page.getByAltText('Code to scan with the phone').waitFor({ state: 'detached', timeout: 10000 }); check('the computer closes its code once the phone starts', true);
  check('one Pick and one Count wait', await p.has(/Pick 5 units/) && await p.has(/Count 3 products/)); await p.measure('tasks');
  const p2 = await phone(b); await p2.open(link); await p2.head('This code no longer works'); check('a used code is refused on a second phone', true); await p2.ctx.close();
});
await journey('2 Pick', () => p.page, async () => {
  await p.page.getByText(/Pick 5 units/).first().tap(); await p.tap('Start picking'); await p.page.getByLabel(/^Map of/).waitFor({ timeout: 10000 }); const m = await p.measure('pick-bin', 'map');
  let camera = false; for (let i = 0; i < 3; i++) {
    const bin = (await p.page.locator('h1,h2').filter({ hasText: /^[AB]-0\d$/ }).first().innerText({ timeout: 10000 })).trim(), wrong = bin === 'A-01' ? 'B-07' : 'A-01'; console.log('bin', bin);
    if (!camera) { await p.camera(); camera = true; const m = await p.measure('pick-bin-camera', 'map'); console.log('camera', m.camera, 'bin px', m.bin); }
    const n = p.writes(/pick\/(scan)|exception/).length; await p.show(wrong, `That’s not ${bin}`); check(`wrong bin refused (${wrong} for ${bin})`, p.writes(/pick\/(scan)|exception/).length === n);
    await p.hold(bin); await p.text(`Bin ${bin}`); check(`${bin}: accepted bin lights as confirmed`, await p.page.locator('[data-destination-tone=confirmed]').count() === 1); await p.hold(null); await p.page.waitForTimeout(1300);
    const title = (await p.page.getByRole('heading', { name: /Bag|Sweater|Beanie/ }).first().innerText({ timeout: 8000 })); console.log('item', title, await p.has('Scan to check the item') ? 'visual pick allowed' : 'scan needed'); await p.measure(`pick-item-${title.split(' ').pop()}`, 'product');
    const seen = p.sent.length;
    if (/Bag/.test(title)) {
      await p.show('SWE', 'Wrong item'); check('wrong item refused', true); await p.show('NOPE', 'Code not recognised'); check('unknown code refused', true); await p.show('BAG', 'Right item'); while (!(await p.btn('Confirm 2 picked').count()) || await p.btn('Confirm 2 picked').isDisabled()) await p.tap('One more'); await p.measure('pick-number', 'product');
      p.lose = { match: /pick\/scan/, when: 'after', then: 'down' }; await p.tap('Confirm 2 picked'); await p.text('Paused, no connection'); check('offline screen says the save is not confirmed', await p.has(/Your last save isn’t confirmed yet/)); await p.measure('pick-offline');
      check('nothing can be scanned or confirmed while it is unknown', await p.btn(/^Confirm/).count() === 0); await p.page.waitForTimeout(1500); p.down = false; await p.tap('Try again'); await p.text('Picked 2'); check('answer lost after the server saved: settled as picked, sent once', p.writes(/pick\/scan/).length === 1);
    } else if (/Sweater/.test(title)) {
      const n = p.writes(/pick\/scan/).length; await p.show('SWE', 'Scan the label on the item'); check('a labelled item needs its unit label', true); await p.show('U1', '1 of 2 labels scanned'); await p.show('U1', 'Already scanned'); check('duplicate unit label refused', true); await p.show('U2', '2 of 2 labels scanned'); await p.measure('pick-labels', 'product');
      p.lose = { match: /pick\/scan/, when: 'before' }; await p.tap('Confirm 2 picked'); await p.page.waitForTimeout(2500); check('a save that never arrived is not repeated by itself', p.writes(/pick\/scan/).length === n + 1); await p.text('Your last save isn’t confirmed'); await p.measure('pick-unconfirmed'); await p.tap('Try again'); await p.text('Picked 2'); const [a, z] = p.writes(/pick\/scan/).slice(-2); check('Try again repeats the identical save', JSON.stringify(a) === JSON.stringify(z) && p.writes(/pick\/scan/).length === n + 2);
    } else { await p.show('BEA', 'Picked 1'); check('one unit: its scan is the pick', true); }
    await p.page.waitForTimeout(400);
  }
  await p.btn('Finish picking').waitFor({ timeout: 8000 }); await p.measure('pick-finish'); p.lose = { match: /pick-complete/, when: 'after' }; await p.tap('Finish picking'); await p.head('Picking done'); check('a lost finish answer ends as finished', true); await p.measure('pick-done');
});
const after = await ctl(`return ctx.state('${PICK}')`); section('5 Pick inventory truth'); console.log(JSON.stringify(after));
check('stock lower by exactly the picked units', after.stock['bag@A-01'][0] === before.stock['bag@A-01'][0] - 2 && after.stock['sweater@B-07'][0] === before.stock['sweater@B-07'][0] - 2 && after.stock['beanie@A-01'][0] === before.stock['beanie@A-01'][0] - 1, after.stock);
check('three picks, no exception, one removal each', after.scans.length === 3 && !after.exceptions.length && after.removed.length === before.removed.length + 3, after); check('batch complete with 5 of 5', after.batch.status === 'pick_complete' && after.batch.units_picked === 5, after.batch);
check('scanned labels left the shelf, the third stayed', after.unitStatus['LSU-SWEATER001'][0] === 'picked' && after.unitStatus['LSU-SWEATER002'][0] === 'picked' && after.unitStatus['LSU-SWEATER003'][0] === 'stowed', after.unitStatus); check('no page errors', !p?.errors.length && !c.errors.length, [p?.errors, c.errors]);
save('r1.json'); await b.close(); console.log(results.filter(r => r.ok).length, 'of', results.length);
