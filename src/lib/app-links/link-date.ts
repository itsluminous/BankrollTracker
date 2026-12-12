import { format, isValid, parse } from 'date-fns';

/** Why a link did not open the day it named. */
export type LinkNotice = 'invalidDate' | 'futureDate' | 'noRecord' | 'unknownLink';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The day a `?date=` value names, as yyyy-MM-dd, or null when it is not exactly a real calendar
 * day in that form ("2026", "2026-02-30", "2026-11-28T10:00" and "+002026-11-28" are all null,
 * although date-fns parseISO accepts some of them).
 */
export function parseDayParam(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || !DAY_RE.test(raw)) return null;
  const d = parse(raw, 'yyyy-MM-dd', new Date(2000, 0, 1));
  return isValid(d) && format(d, 'yyyy-MM-dd') === raw ? raw : null;
}

/** A yyyy-MM-dd day as a local Date (midnight). Only for days parseDayParam accepted. */
export function dayToDate(day: string): Date {
  return parse(day, 'yyyy-MM-dd', new Date(2000, 0, 1));
}

export interface LinkTarget {
  /** The day to show, yyyy-MM-dd. */
  day: string;
  /** Set when the link's own day was not used; the toast says why. */
  notice: LinkNotice | null;
  /** The day the link asked for, when it was a readable day (for the toast). */
  asked: string | null;
  /** True when `day` has balances (the toast says "nearest" or "latest" only then). */
  dayHasRecord: boolean;
}

export interface ResolveInput {
  /** The raw `?date=` value, or null when the link has none. */
  raw: string | null;
  /** The days that have balances, yyyy-MM-dd, any order. */
  recordDays: readonly string[];
  /** Today, yyyy-MM-dd, in the person's own time zone. */
  today: string;
  /**
   * The person is entering a day by hand (`editing=true`, an in-app state, kept on a reload):
   * only an unreadable date is corrected, so a reload of today's form, or of a later day chosen in
   * the calendar, keeps it.
   */
  editing?: boolean;
  /** The link was not a page of the app (an unknown path). */
  unknownLink?: boolean;
}

/**
 * Where a link (a shared `/?date=` link, a link the app was opened with, a reload) should land.
 * - No date: the latest day with balances, else today. No notice (as before).
 * - A date that is not a real yyyy-MM-dd day: the latest day with balances, else today.
 * - A date after today: the same.
 * - A past date with no balances: the nearest day that has them (the earlier one on a tie);
 *   when there are none at all, the date itself (its "no data" view offers to add a record).
 * - A date with balances: that date.
 * - An unknown path: the latest day with balances, else today.
 */
export function resolveLinkDay({ raw, recordDays, today, editing = false, unknownLink = false }: ResolveInput): LinkTarget {
  const days = [...recordDays].filter((d) => parseDayParam(d) !== null).sort();
  const has = new Set(days);
  const latest = days.length > 0 ? days[days.length - 1] : null;
  const fallback = (notice: LinkNotice | null, asked: string | null): LinkTarget => ({
    day: latest ?? today,
    notice,
    asked,
    dayHasRecord: latest !== null,
  });

  if (unknownLink) return fallback('unknownLink', null);
  if (raw === null) return fallback(null, null);
  const day = parseDayParam(raw);
  if (day === null) return fallback('invalidDate', null);
  if (has.has(day)) return { day, notice: null, asked: null, dayHasRecord: true };
  if (editing) return { day, notice: null, asked: null, dayHasRecord: false };
  if (day > today) return fallback('futureDate', day);
  if (latest === null) return { day, notice: null, asked: null, dayHasRecord: false };
  return { day: nearestDay(days, day), notice: 'noRecord', asked: day, dayHasRecord: true };
}

/** The day in `sorted` (ascending, non-empty) closest to `day`; the earlier one on a tie. */
function nearestDay(sorted: readonly string[], day: string): string {
  const t = dayNumber(day);
  let best = sorted[0];
  let bestGap = Infinity;
  for (const d of sorted) {
    const gap = Math.abs(dayNumber(d) - t);
    if (gap < bestGap) {
      best = d;
      bestGap = gap;
    }
  }
  return best;
}

/** Days since 1970-01-01 for a yyyy-MM-dd day, free of time zones and daylight saving. */
function dayNumber(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / 86_400_000;
}
