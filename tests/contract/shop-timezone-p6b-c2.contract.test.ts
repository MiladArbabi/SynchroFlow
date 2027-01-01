// MAP-05 P6-B C2: one resolver for the shop's timezone, and one shop clock for day, week and month. Pure functions.
import { readShopPeriod, readShopDay, readCarrierCutoff, resolveShopTimezone, shopTimezoneNames } from '../../apps/backend/src/services/shop/shopClock.service';
import { resolveAnalyticsTimezone } from '../../apps/backend/src/services/wms/wmsAnalyticsV1.helpers';

const at = (iso: string) => new Date(iso);
const span = (zone: string, period: 'today' | 'week' | 'month', now: string) => {
  const range = readShopPeriod(zone, period, at(now))!;
  return [range.start.toISOString(), range.end.toISOString()];
};

describe('T2/T3: which names are a timezone', () => {
  it.each([
    ['Europe/Stockholm', 'Europe/Stockholm'], [' europe/stockholm ', 'Europe/Stockholm'],
    ['Asia/Calcutta', 'Asia/Kolkata'], ['Asia/Kolkata', 'Asia/Kolkata'], ['Europe/Kiev', 'Europe/Kyiv'], ['Asia/Saigon', 'Asia/Ho_Chi_Minh'],
    ['America/Buenos_Aires', 'America/Argentina/Buenos_Aires'], ['Asia/Katmandu', 'Asia/Kathmandu'], ['Asia/Rangoon', 'Asia/Yangon'],
    ['US/Eastern', 'America/New_York'],
    ['UTC', 'UTC'], ['Etc/UTC', 'UTC'],
  ])('%p is read as %p', (name, zone) => expect(resolveShopTimezone(name)).toBe(zone));
  it.each([null, undefined, '', '  ', 'Mars/Base', '+02:00', '-05:00', 'GMT+2', 'Etc/GMT+5', 'CET', 'EET', 'MET', 'EST', 'PST8PDT', 'IST', 'ACT', 'GMT', 'Zulu', 5, {}])(
    '%p is refused', (name) => expect(resolveShopTimezone(name as never)).toBeNull());
  it('offers UTC and only names that it reads as themselves', () => {
    const names = shopTimezoneNames();
    expect(names).toContain('UTC');
    expect(names).toContain('Asia/Kolkata');
    expect(names).not.toContain('Asia/Calcutta');
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((name) => resolveShopTimezone(name) !== name)).toEqual([]);
    expect(names.length).toBeGreaterThan(300);
  });
  it('the cutoff, the day and historical Analytics use the same names', () => {
    expect(readShopDay('CET')).toBeNull();
    expect(readCarrierCutoff('16:00', 'CET').state).toBe('unknown');
    expect(readShopDay('Asia/Calcutta', at('2026-12-30T12:00:00Z'))).toEqual(readShopDay('Asia/Kolkata', at('2026-12-30T12:00:00Z')));
    expect(resolveAnalyticsTimezone('Asia/Calcutta')).toBe('Asia/Kolkata');
    expect(resolveAnalyticsTimezone('CET')).toBe('UTC');
  });
});

describe('T4: the shop\'s day, week and month', () => {
  it.each([
    ['day of 25 hours', 'today', '2026-10-25T12:00:00Z', '2026-10-24T22:00:00.000Z', '2026-10-25T23:00:00.000Z'],
    ['week with the autumn change starts on Monday', 'week', '2026-10-25T22:59:59Z', '2026-10-18T22:00:00.000Z', '2026-10-25T23:00:00.000Z'],
    ['the next week', 'week', '2026-10-25T23:00:00Z', '2026-10-25T23:00:00.000Z', '2026-11-01T23:00:00.000Z'],
    ['week with the spring change', 'week', '2026-03-29T12:00:00Z', '2026-03-22T23:00:00.000Z', '2026-03-29T22:00:00.000Z'],
    ['October', 'month', '2026-10-31T12:00:00Z', '2026-09-30T22:00:00.000Z', '2026-10-31T23:00:00.000Z'],
    ['December, into the next year', 'month', '2026-12-31T22:59:59Z', '2026-11-30T23:00:00.000Z', '2026-12-31T23:00:00.000Z'],
    ['a week across the new year', 'week', '2026-12-31T23:30:00Z', '2026-12-27T23:00:00.000Z', '2027-01-03T23:00:00.000Z'],
  ] as const)('Stockholm, %s', (_name, period, now, start, end) => expect(span('Europe/Stockholm', period, now)).toEqual([start, end]));
  it('February in a leap year', () => expect(span('America/New_York', 'month', '2028-02-29T12:00:00Z')).toEqual(['2028-02-01T05:00:00.000Z', '2028-03-01T05:00:00.000Z']));
  it('real UTC has a day', () => expect(span('UTC', 'today', '2026-12-30T12:00:00Z')).toEqual(['2026-12-30T00:00:00.000Z', '2026-12-31T00:00:00.000Z']));
  it.each(['today', 'week', 'month'] as const)('no %s without a timezone', (period) => expect(readShopPeriod(null, period)).toBeNull());
});
