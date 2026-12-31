// MAP-05 P6-B C3: the start of a shop day, by its date. Days follow each other without a gap or an overlap. Pure functions.
import { readShopDay, readShopDayStart } from '../../apps/backend/src/services/shop/shopClock.service';

const next = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

it.each([
  ['Europe/Stockholm', '2026-01-01', 366], ['America/New_York', '2026-01-01', 366], ['Australia/Lord_Howe', '2026-01-01', 366],
  ['Africa/Cairo', '2026-01-01', 366], ['America/Havana', '2026-01-01', 366], ['Pacific/Apia', '2011-12-25', 12],
])('%s from %s: each day ends where the next begins, and is the day that the clock shows', (zone, first, count) => {
  for (let date = first, i = 0; i < count; i += 1, date = next(date)) {
    const start = readShopDayStart(zone, date)!, end = readShopDayStart(zone, next(date))!;
    // Samoa had no 30 December 2011: a day without a moment.
    if (date === '2011-12-30') { expect(end).toEqual(start); continue; }
    expect(end.getTime()).toBeGreaterThan(start.getTime());
    expect(readShopDay(zone, start)).toEqual({ start, end });
    expect(readShopDay(zone, new Date(end.getTime() - 1))).toEqual({ start, end });
  }
});
it('older names are the same clock; no timezone has no day', () => {
  expect(readShopDayStart('Asia/Calcutta', '2026-07-01')).toEqual(readShopDayStart('Asia/Kolkata', '2026-07-01'));
  expect(readShopDayStart(null, '2026-07-01')).toBeNull();
  expect(readShopDayStart('CET', '2026-07-01')).toBeNull();
});
