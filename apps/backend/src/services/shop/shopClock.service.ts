// apps/backend/src/services/shop/shopClock.service.ts
//
// SRC-05c — SHOP-LOCAL WALL CLOCK
//
// Several settings are stored as bare wall-clock values with no zone:
//   shop_operational_settings.daily_cpt_local   (time without time zone)
//   operator_schedules.start_time / end_time    (time without time zone)
//
// They mean "16:00 at the warehouse". Comparing them against server-local time
// answers a different question — on Fly the server is UTC, so a Stockholm
// warehouse's 16:00 cut-off was being evaluated two hours late, inflating
// hours_to_cpt and deflating required_uph.
//
// Intl is used rather than a date library: it carries the IANA database the
// zone strings come from, so DST is handled by definition rather than by an
// offset we would have to keep current.

// MAP-05 P6-B C2 — ONE AUTHORITY FOR THE SHOP'S TIMEZONE
//
// `shops.timezone` is NULL until a timezone is known. Everything that writes or reads it goes through resolveShopTimezone, and days,
// weeks and months are worked out here as moments, so Postgres never decides which day it is for a shop.

/**
 * Names that Node and browsers still list, with their current names. Postgres refuses the older ones. Migration 0301 has its own copy.
 */
const CURRENT_ZONE_NAMES: Record<string, string> = {
  'Africa/Asmera': 'Africa/Asmara',
  'America/Buenos_Aires': 'America/Argentina/Buenos_Aires',
  'America/Catamarca': 'America/Argentina/Catamarca',
  'America/Coral_Harbour': 'America/Atikokan',
  'America/Cordoba': 'America/Argentina/Cordoba',
  'America/Godthab': 'America/Nuuk',
  'America/Indianapolis': 'America/Indiana/Indianapolis',
  'America/Jujuy': 'America/Argentina/Jujuy',
  'America/Louisville': 'America/Kentucky/Louisville',
  'America/Mendoza': 'America/Argentina/Mendoza',
  'Asia/Calcutta': 'Asia/Kolkata',
  'Asia/Katmandu': 'Asia/Kathmandu',
  'Asia/Rangoon': 'Asia/Yangon',
  'Asia/Saigon': 'Asia/Ho_Chi_Minh',
  'Atlantic/Faeroe': 'Atlantic/Faroe',
  'Europe/Kiev': 'Europe/Kyiv',
  'Pacific/Enderbury': 'Pacific/Kanton',
  'Pacific/Ponape': 'Pacific/Pohnpei',
  'Pacific/Truk': 'Pacific/Chuuk',
};

const resolvedZones = new Map<string, string | null>();
/**
 * The one reading of a timezone name: its current IANA name, or null. A place ("Europe/Stockholm") or UTC is a timezone. An
 * abbreviation ("CET", "EST") or an offset ("+02:00", "Etc/GMT+5") is not: runtimes read those differently or without clock changes.
 */
export function resolveShopTimezone(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const key = name.trim();
  if (key.length > 100) return null;
  const known = resolvedZones.get(key);
  if (known !== undefined) return known;
  let zone: string | null = null;
  if (/^(etc\/)?utc$/i.test(key)) zone = 'UTC';
  else if (/^[a-z]+\//i.test(key) && !/^etc\//i.test(key)) {
    try {
      const canonical = new Intl.DateTimeFormat('en-US', { timeZone: key }).resolvedOptions().timeZone;
      zone = CURRENT_ZONE_NAMES[canonical] ?? canonical;
    } catch { /* not a timezone */ }
  }
  if (resolvedZones.size < 2000) resolvedZones.set(key, zone);
  return zone;
}

/** Every timezone a merchant can choose, by its current name. */
export function shopTimezoneNames(): string[] {
  // Not in the TypeScript library this project compiles against.
  const intl = Intl as unknown as { supportedValuesOf(key: 'timeZone'): string[] };
  const names = intl.supportedValuesOf('timeZone').map(resolveShopTimezone).filter((zone): zone is string => zone !== null);
  return [...new Set([...names, 'UTC'])].sort();
}

/** The shop's current wall-clock parts, in its own timezone. */
export type ShopClock = {
  /** 0 = Sunday, matching Date#getDay and operator_schedules.weekday. */
  weekday: number;
  hour: number;
  minute: number;
  /** 'HH:MM', directly comparable to a stored time column. */
  hhmm: string;
};

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
};

/**
 * Resolves `now` into the shop's local wall clock.
 * Falls back to UTC on an unknown zone rather than throwing — a bad timezone
 * string should degrade the countdown, not take down the analytics endpoint.
 */
export function getShopClock(timezone: string | null, now: Date = new Date()): ShopClock {
  // A name that is refused still gives a clock, for scheduling only. Older names are read as their current ones.
  const zone = resolveShopTimezone(timezone) ?? 'UTC';
  if (timezone && !resolveShopTimezone(timezone)) console.warn('[shopClock] unknown timezone, falling back to UTC', { timezone });

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);

  const get = (type: string): string =>
    parts.find((p) => p.type === type)?.value ?? '';

  // hour12:false yields '24' rather than '00' at midnight in some runtimes.
  const rawHour = Number(get('hour'));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(get('minute'));

  return {
    weekday: WEEKDAY_INDEX[get('weekday')] ?? 0,
    hour,
    minute,
    hhmm: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
  };
}

export type CarrierCutoff = {
  /** 'unknown': the time or the shop's timezone cannot be read, so nothing may be said about the time left. */
  state: 'unset' | 'upcoming' | 'passed' | 'unknown';
  /** 'HH:MM' on the shop clock. */
  local_time: string | null;
  /** Whole minutes, a started one included; only for 'upcoming'. */
  minutes_left: number | null;
};

export const SHOP_WALL_CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;
const STORED_TIME = /^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/;
const MINUTE_MS = 60_000;

const localFormatters = new Map<string, Intl.DateTimeFormat>();
function localFormatter(zone: string): Intl.DateTimeFormat {
  let formatter = localFormatters.get(zone);
  if (!formatter) localFormatters.set(zone, formatter = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
  return formatter;
}
/** 'YYYY-MM-DD HH:MM' on the shop clock; sorts as text. */
function localStamp(ms: number, zone: string): string {
  const parts = Object.fromEntries(localFormatter(zone).formatToParts(ms).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}
/**
 * The first moment at which the shop clock reads `stamp` or later. A repeated hour counts from its first pass; a skipped time gives
 * the first valid moment after it. Steps of 15 minutes find the quarter (clocks change on one), then minutes find the moment.
 */
function firstMomentAt(stamp: string, zone: string): number {
  const around = Date.parse(`${stamp.replace(' ', 'T')}:00Z`);
  // From before the earliest to after the latest real offset.
  let ms = around - 15 * 60 * MINUTE_MS;
  while (localStamp(ms, zone) < stamp) ms += 15 * MINUTE_MS;
  for (let back = ms - 14 * MINUTE_MS; back < ms; back += MINUTE_MS) if (localStamp(back, zone) >= stamp) return back;
  return ms;
}

/** The date on the shop clock, 'YYYY-MM-DD'. Null when the timezone cannot be read. */
export function readShopDate(timezone: string | null, now: Date = new Date()): string | null {
  const zone = resolveShopTimezone(timezone);
  return zone && localStamp(now.getTime(), zone).slice(0, 10);
}

const dayStarts = new Map<string, number>();
/**
 * The moment at which a date ('YYYY-MM-DD') begins for the shop; a day ends where the next begins, so every sale is on one day. A date
 * that the shop's clock skipped begins and ends at the same moment. Null when the timezone cannot be read.
 */
export function readShopDayStart(timezone: string | null, date: string): Date | null {
  const zone = resolveShopTimezone(timezone);
  if (!zone) return null;
  const key = `${zone} ${date}`;
  let start = dayStarts.get(key);
  if (start === undefined) {
    start = firstMomentAt(`${date} 00:00`, zone);
    if (dayStarts.size >= 20_000) dayStarts.clear();
    dayStarts.set(key, start);
  }
  return new Date(start);
}

/** Moments, `end` excluded. */
export type ShopPeriod = { start: Date; end: Date };

/**
 * The shop's current day, week (from Monday) or month as moments. A day is 23, 24 or 25 hours. Null when the timezone cannot be read;
 * no other is assumed.
 */
export function readShopPeriod(timezone: string | null, period: 'today' | 'week' | 'month', now: Date = new Date()): ShopPeriod | null {
  const zone = resolveShopTimezone(timezone), date = readShopDate(timezone, now);
  if (!zone || !date) return null;
  // Calendar arithmetic only, on dates without a clock.
  const [year, month, day] = date.split('-').map(Number);
  const calendar = (m: number, d: number) => new Date(Date.UTC(year, m, d)).toISOString().slice(0, 10);
  const monday = day - (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7;
  const [first, after] = period === 'today' ? [date, calendar(month - 1, day + 1)]
    : period === 'week' ? [calendar(month - 1, monday), calendar(month - 1, monday + 7)]
      : [calendar(month - 1, 1), calendar(month, 1)];
  return { start: readShopDayStart(zone, first)!, end: readShopDayStart(zone, after)! };
}

export const readShopDay = (timezone: string | null, now: Date = new Date()): ShopPeriod | null => readShopPeriod(timezone, 'today', now);

/**
 * MAP-05 P6-B, PB-2 — today's one daily carrier cutoff, for every screen that shows it: Overview, Warehouse Analytics, the Floor
 * Display and Order Detail. "Not set", "passed" and "cannot be known" stay apart, and once passed it stays passed for the day.
 */
export function readCarrierCutoff(cptLocal: string | null, timezone: string | null, now: Date = new Date()): CarrierCutoff {
  if (!cptLocal) return { state: 'unset', local_time: null, minutes_left: null };
  const local = STORED_TIME.test(cptLocal) ? cptLocal.slice(0, 5) : null;
  const zone = resolveShopTimezone(timezone);
  if (!local || !zone) return { state: 'unknown', local_time: local, minutes_left: null };
  const left = firstMomentAt(`${localStamp(now.getTime(), zone).slice(0, 10)} ${local}`, zone) - now.getTime();
  return left <= 0 ? { state: 'passed', local_time: local, minutes_left: null }
    : { state: 'upcoming', local_time: local, minutes_left: Math.ceil(left / MINUTE_MS) };
}

/**
 * The UTC instant at which the shop's local day began, for scheduling (the morning brief), which needs a moment also when the
 * timezone cannot be read and then takes the UTC day. Figures use readShopDay, which says that it is unknown.
 */
export function startOfShopDay(timezone: string | null, now: Date = new Date()): Date {
  return (readShopDay(timezone, now) ?? readShopDay('UTC', now)!).start;
}
