import {
  addDays,
  addMonths,
  addWeeks,
  addYears,
  format,
  startOfDay,
  startOfMonth,
  startOfWeek,
  startOfYear,
} from "date-fns";

/**
 * Trend graph zoom levels and the rule that groups daily totals into them.
 *
 * A Week (Monday to Sunday), Month or Year plots its closing balance: the
 * total of the last record in the period. A period with no record gets no
 * point. All dates are local calendar dates, as the records are.
 */
export type TrendLevel = "day" | "week" | "month" | "year";

export const TREND_LEVELS: readonly TrendLevel[] = ["day", "week", "month", "year"];

/** Days a point stands for at each level, for converting px per day to point spacing. */
export const LEVEL_SPAN_DAYS: Record<TrendLevel, number> = {
  day: 1,
  week: 7,
  month: 30.44,
  year: 365.25,
};

/** Switch to the next coarser level when the point spacing drops under this. */
export const COARSER_BELOW_PX = 44;
/** Switch to the next finer level when its spacing would reach this. */
export const FINER_AT_PX = 52;
/** The zoom opens at Day level with 70 px per point, the spacing the graph had before zoom. */
export const DEFAULT_PX_PER_DAY = 70;
export const MIN_PX_PER_DAY = COARSER_BELOW_PX / LEVEL_SPAN_DAYS.year;
export const MAX_PX_PER_DAY = 140;
/** One zoom-in or zoom-out button press scales by this factor. */
export const ZOOM_STEP = 1.6;
/** Value labels above the dots are drawn only at this point spacing or more. */
export const LABEL_MIN_SPACING_PX = 60;

export interface DailyTotal {
  date: Date;
  totalBalance: number;
}

export interface TrendPoint {
  /** yyyy-MM-dd of the period start; unique per point, used as the x value. */
  key: string;
  /** Period start (inclusive). */
  start: Date;
  /** Period end (exclusive). */
  end: Date;
  /** Date of the closing record. */
  date: Date;
  /** Closing balance: the total of the last record in the period. */
  totalBalance: number;
  low: number;
  high: number;
  count: number;
  /** The period's last day is after the newest record, so the period is not finished. */
  inProgress: boolean;
}

export function periodStart(date: Date, level: TrendLevel): Date {
  switch (level) {
    case "day":
      return startOfDay(date);
    case "week":
      return startOfWeek(date, { weekStartsOn: 1 });
    case "month":
      return startOfMonth(date);
    case "year":
      return startOfYear(date);
  }
}

export function periodEnd(start: Date, level: TrendLevel): Date {
  switch (level) {
    case "day":
      return addDays(start, 1);
    case "week":
      return addWeeks(start, 1);
    case "month":
      return addMonths(start, 1);
    case "year":
      return addYears(start, 1);
  }
}

function dateKey(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/**
 * Groups daily totals, sorted by date ascending, into one point per period
 * that has a record. The last record in the period sets the plotted value.
 */
export function bucketize(points: readonly DailyTotal[], level: TrendLevel): TrendPoint[] {
  const out: TrendPoint[] = [];
  let cur: TrendPoint | null = null;
  for (const p of points) {
    const start = periodStart(p.date, level);
    if (!cur || cur.start.getTime() !== start.getTime()) {
      cur = {
        key: dateKey(start),
        start,
        end: periodEnd(start, level),
        date: p.date,
        totalBalance: p.totalBalance,
        low: p.totalBalance,
        high: p.totalBalance,
        count: 0,
        inProgress: false,
      };
      out.push(cur);
    }
    cur.date = p.date;
    cur.totalBalance = p.totalBalance;
    cur.low = Math.min(cur.low, p.totalBalance);
    cur.high = Math.max(cur.high, p.totalBalance);
    cur.count += 1;
  }
  const newest = points.length > 0 ? startOfDay(points[points.length - 1].date) : null;
  if (newest) {
    for (const b of out) {
      // The period's last day is end - 1 day; it is unfinished while that day is after the newest record.
      b.inProgress = addDays(b.end, -1).getTime() > newest.getTime();
    }
  }
  return out;
}

export function clampPxPerDay(px: number): number {
  if (!Number.isFinite(px)) return DEFAULT_PX_PER_DAY;
  return Math.min(MAX_PX_PER_DAY, Math.max(MIN_PX_PER_DAY, px));
}

/**
 * The level for a scale, given the level now shown. Coarser when the spacing
 * at the current level is under 44 px, finer when the finer level's spacing
 * would be 52 px or more. Between 44 and 52 px the current level stays, so a
 * pinch held near a threshold does not flip the grouping back and forth.
 */
export function levelFor(pxPerDay: number, current: TrendLevel): TrendLevel {
  let idx = TREND_LEVELS.indexOf(current);
  if (idx < 0) idx = 0;
  // A large step can cross more than one threshold; each move is checked again from the new level.
  for (;;) {
    const level = TREND_LEVELS[idx];
    if (idx < TREND_LEVELS.length - 1 && pxPerDay * LEVEL_SPAN_DAYS[level] < COARSER_BELOW_PX) {
      idx += 1;
      continue;
    }
    if (idx > 0 && pxPerDay * LEVEL_SPAN_DAYS[TREND_LEVELS[idx - 1]] >= FINER_AT_PX) {
      idx -= 1;
      continue;
    }
    return level;
  }
}

/** The px per day after one zoom button press: direction 1 zooms in, -1 zooms out. */
export function zoomStep(pxPerDay: number, direction: 1 | -1): number {
  return clampPxPerDay(direction > 0 ? pxPerDay * ZOOM_STEP : pxPerDay / ZOOM_STEP);
}

/** Zoom ratio for a ctrl+wheel or trackpad pinch event; above 1 zooms in. */
export function wheelZoomRatio(deltaY: number, deltaMode: number): number {
  // deltaMode 1 is lines (Firefox with a mouse wheel); about 40 px per line.
  const px = deltaMode === 1 ? deltaY * 40 : deltaMode === 2 ? deltaY * 800 : deltaY;
  // A single event is limited to 2x either way so a large mouse-wheel step cannot jump across all levels.
  const clamped = Math.max(-70, Math.min(70, px));
  return Math.exp(-clamped * 0.01);
}

/** Point spacing for a scale: the level's spacing, but wide enough that few points still fill the plot. */
export function pointSpacing(pxPerDay: number, level: TrendLevel, plotWidth: number, count: number): number {
  const raw = pxPerDay * LEVEL_SPAN_DAYS[level];
  if (count <= 0 || plotWidth <= 0) return raw;
  return Math.max(raw, plotWidth / count);
}

/**
 * Layout of the plotted points: point i is centred at
 * plotLeft + (i + 0.5) * spacing, in the scroller's content coordinates.
 */
export interface PointLayout {
  points: readonly TrendPoint[];
  plotLeft: number;
  spacing: number;
}

function midTime(b: TrendPoint): number {
  return b.start.getTime() + (b.end.getTime() - b.start.getTime()) / 2;
}

/** Time under content x, interpolated between the period midpoints. */
export function timeAtX(layout: PointLayout, x: number): number | null {
  const { points, plotLeft, spacing } = layout;
  if (points.length === 0 || spacing <= 0) return null;
  let f = (x - plotLeft) / spacing - 0.5;
  f = Math.max(0, Math.min(points.length - 1, f));
  const i = Math.floor(f);
  const j = Math.min(points.length - 1, i + 1);
  const w = f - i;
  return midTime(points[i]) + (midTime(points[j]) - midTime(points[i])) * w;
}

/**
 * Badge range text from the first visible period's start to the last visible
 * period's exclusive end: "Dec 2026", "Nov – Dec 2026", "Dec 2025 – Jan 2026",
 * or whole years ("2026", "2025 – 2026") at Year level.
 */
export function rangeText(level: TrendLevel, start: Date, endExclusive: Date): string {
  const a = start;
  const b = new Date(endExclusive.getTime() - 1);
  if (level === "year") {
    return a.getFullYear() === b.getFullYear() ? String(a.getFullYear()) : `${a.getFullYear()} – ${b.getFullYear()}`;
  }
  const monthYear = (d: Date) => format(d, "MMM yyyy");
  if (monthYear(a) === monthYear(b)) return monthYear(a);
  if (a.getFullYear() === b.getFullYear()) return `${format(a, "MMM")} – ${monthYear(b)}`;
  return `${monthYear(a)} – ${monthYear(b)}`;
}

/**
 * Indexes of the first and last points whose centre lies in content x range [x0, x1].
 * When no centre is in range (one point wider than the window), the point nearest the
 * window's middle. Null when there are no points.
 */
export function visiblePointRange(layout: PointLayout, x0: number, x1: number): [number, number] | null {
  const { points, plotLeft, spacing } = layout;
  if (points.length === 0 || spacing <= 0) return null;
  const last = points.length - 1;
  const clamp = (i: number) => Math.max(0, Math.min(last, i));
  const lo = Math.min(x0, x1);
  const hi = Math.max(x0, x1);
  const first = Math.ceil((lo - plotLeft) / spacing - 0.5);
  const final = Math.floor((hi - plotLeft) / spacing - 0.5);
  if (first <= final && final >= 0 && first <= last) return [clamp(first), clamp(final)];
  const mid = clamp(Math.round(((lo + hi) / 2 - plotLeft) / spacing - 0.5));
  return [mid, mid];
}

/** Content x of a time; the inverse of timeAtX. */
export function xAtTime(layout: PointLayout, t: number): number {
  const { points, plotLeft, spacing } = layout;
  if (points.length === 0) return plotLeft;
  let i = 0;
  while (i < points.length - 1 && midTime(points[i + 1]) <= t) i += 1;
  const j = Math.min(points.length - 1, i + 1);
  let w = 0;
  const mi = midTime(points[i]);
  const mj = midTime(points[j]);
  if (j !== i && t > mi) w = Math.min(1, (t - mi) / (mj - mi));
  return plotLeft + (i + w + 0.5) * spacing;
}

/** Every how many points an x tick is drawn: all at 56 px or more, every 2nd at 28 px, else every 4th. */
export function tickEvery(spacing: number): number {
  if (spacing >= 56) return 1;
  if (spacing >= 28) return 2;
  return 4;
}
