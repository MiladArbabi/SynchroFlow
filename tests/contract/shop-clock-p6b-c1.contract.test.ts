// MAP-05 P6-B C1 (PB-2): one cutoff and one shop day, exact across clock changes; no zone is guessed. Pure functions.
// Their modules import the database at load; no case reaches it.
jest.mock('@lasyncro/backend-core/db.js', () => ({ __esModule: true, default: {}, withTenant: jest.fn() }));
import { readCarrierCutoff, readShopDay, startOfShopDay } from '../../apps/backend/src/services/shop/shopClock.service';
import { assessSlaTreatment } from '../../apps/backend/src/services/orders/slaTreatmentAssist.service';

const at = (iso: string) => new Date(iso);
const S = 'Europe/Stockholm';
describe('the cutoff across clock changes', () => {
  // 25 October 2026: 03:00 becomes 02:00, so 02:00 to 03:00 happens twice (from 00:00Z and from 01:00Z).
  it.each([
    ['before the first 02:30', '2026-10-25T00:10:00Z', 'upcoming', 20],
    ['at the first 02:30', '2026-10-25T00:30:00Z', 'passed', null],
    ['when the clock shows 02:10 again', '2026-10-25T01:10:00Z', 'passed', null],
    ['after the second 02:30', '2026-10-25T01:40:00Z', 'passed', null],
  ])('autumn, %s', (_n, now, state, left) => expect(readCarrierCutoff('02:30', S, at(now))).toEqual({ state, local_time: '02:30', minutes_left: left }));
  it('autumn: the time left counts the extra hour', () => expect(readCarrierCutoff('16:00', S, at('2026-10-24T23:00:00Z')).minutes_left).toBe(16 * 60));
  // 29 March 2026: 02:00 becomes 03:00 at 01:00Z. 02:30 does not exist; the first valid moment after it is 03:00.
  it.each([
    ['upcoming until the jump', '2026-03-29T00:50:00Z', 'upcoming', 10],
    ['passed from the jump', '2026-03-29T01:00:00Z', 'passed', null],
  ])('spring, %s', (_n, now, state, left) => expect(readCarrierCutoff('02:30', S, at(now))).toEqual({ state, local_time: '02:30', minutes_left: left }));
  it('spring: the time left leaves out the missing hour', () => expect(readCarrierCutoff('16:00', S, at('2026-03-28T23:00:00Z')).minutes_left).toBe(15 * 60));
  it('counts a started minute, and passes on the minute', () => {
    expect(readCarrierCutoff('16:00', S, at('2026-12-30T14:59:30Z')).minutes_left).toBe(1);
    expect(readCarrierCutoff('16:00', S, at('2026-12-30T15:00:00Z')).state).toBe('passed');
  });
});
describe('a zone that cannot be read', () => {
  it.each([null, '', 'Mars/Base', '+02:00'])('%p: the cutoff and the day are unknown', (zone) => {
    expect(readCarrierCutoff('16:00', zone)).toEqual({ state: 'unknown', local_time: '16:00', minutes_left: null });
    expect(readShopDay(zone)).toBeNull();
  });
  it('without a cutoff it is not configured', () => expect(readCarrierCutoff(null, 'Mars/Base').state).toBe('unset'));
});
describe('the shop day', () => {
  it.each([
    ['autumn, 25 hours', S, '2026-10-25T12:00:00Z', '2026-10-24T22:00:00.000Z', '2026-10-25T23:00:00.000Z'],
    ['spring, 23 hours', S, '2026-03-29T12:00:00Z', '2026-03-28T23:00:00.000Z', '2026-03-29T22:00:00.000Z'],
    ['midnight itself is skipped', 'America/Santiago', '2026-09-06T12:00:00Z', '2026-09-06T04:00:00.000Z', '2026-09-07T03:00:00.000Z'],
  ])('%s', (_n, zone, now, start, end) => {
    const day = readShopDay(zone, at(now))!;
    expect([day.start.toISOString(), day.end.toISOString()]).toEqual([start, end]);
    expect(startOfShopDay(zone, at(now)).toISOString()).toBe(start);
  });
});
describe('Order Detail says the same', () => {
  const cpt = (cptLocal: string | null, timezone: string | null, now: string) => assessSlaTreatment({ now: at(now), order: {} as never, fulfillmentStatus: null, timezone, cptLocal, idleThresholdMinutes: 15, blockers: [], batch: null }).cpt;
  it.each([
    ['02:30', S, '2026-10-25T01:10:00Z', 'cutoff_reached', null],
    ['02:30', S, '2026-03-29T00:50:00Z', 'before_cutoff', 10 / 60],
    ['16:00', 'Mars/Base', '2026-12-30T12:00:00Z', 'unknown', null],
    ['16:00', '+02:00', '2026-12-30T12:00:00Z', 'unknown', null],
    [null, S, '2026-12-30T12:00:00Z', 'not_configured', null],
  ])('%p in %p at %s: %s', (time, zone, now, state, hours) => expect(cpt(time, zone, now)).toMatchObject({ state, hoursRemaining: hours }));
});
