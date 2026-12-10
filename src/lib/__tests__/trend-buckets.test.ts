import {
  COARSER_BELOW_PX,
  DEFAULT_PX_PER_DAY,
  FINER_AT_PX,
  MAX_PX_PER_DAY,
  MIN_PX_PER_DAY,
  ZOOM_STEP,
  bucketize,
  clampPxPerDay,
  levelFor,
  pointSpacing,
  rangeText,
  tickEvery,
  timeAtX,
  visiblePointRange,
  wheelZoomRatio,
  xAtTime,
  zoomStep,
  type DailyTotal,
} from '../trend-buckets';

// Local calendar dates, as parseISO gives for the records' yyyy-MM-dd.
const d = (iso: string) => new Date(`${iso}T00:00:00`);
const series = (rows: [string, number][]): DailyTotal[] => rows.map(([date, totalBalance]) => ({ date: d(date), totalBalance }));

describe('bucketize', () => {
  // 2026-12-07 is a Monday. The week of 14 Dec has no record.
  const rows = series([
    ['2026-12-06', 100], // Sunday: closes the week of Mon 30 Nov
    ['2026-12-07', 200],
    ['2026-12-09', 150],
    ['2026-12-13', 300], // Sunday: closes the week of Mon 7 Dec
    ['2026-12-21', 400],
  ]);

  it('keeps one point per record at Day level', () => {
    const days = bucketize(rows, 'day');
    expect(days.map((b) => b.totalBalance)).toEqual([100, 200, 150, 300, 400]);
    expect(days.every((b) => b.count === 1)).toBe(true);
    expect(days[days.length - 1].inProgress).toBe(false);
  });

  it('starts weeks on Monday and plots the last record of the week', () => {
    const weeks = bucketize(rows, 'week');
    expect(weeks.map((b) => b.key)).toEqual(['2026-11-30', '2026-12-07', '2026-12-21']);
    expect(weeks.every((b) => b.start.getDay() === 1)).toBe(true);
    expect(weeks[1]).toMatchObject({ totalBalance: 300, low: 150, high: 300, count: 3 });
    expect(weeks[1].date).toEqual(d('2026-12-13'));
    // Sunday 6 Dec belongs to the week that starts Monday 30 Nov, not to the week of 7 Dec.
    expect(weeks[0]).toMatchObject({ totalBalance: 100, count: 1 });
  });

  it('gives a period with no record no point and does not carry a value into it', () => {
    const weeks = bucketize(rows, 'week');
    expect(weeks.some((b) => b.key === '2026-12-14')).toBe(false);
    expect(weeks).toHaveLength(3);
  });

  it('marks only the unfinished last period as in progress', () => {
    const weeks = bucketize(rows, 'week');
    expect(weeks.map((b) => b.inProgress)).toEqual([false, false, true]);
    // A week whose Sunday is the newest record is finished.
    const closedOnSunday = bucketize(series([['2026-12-07', 1], ['2026-12-13', 2]]), 'week');
    expect(closedOnSunday[0].inProgress).toBe(false);
  });

  it('plots the closing balance per month and per year with the low and high', () => {
    const rowsM = series([
      ['2025-11-03', 900],
      ['2025-11-30', 700],
      ['2025-12-15', 50],
      ['2025-12-31', 80],
      ['2026-01-02', 500],
      ['2026-03-10', 650],
    ]);
    const months = bucketize(rowsM, 'month');
    expect(months.map((b) => [b.key, b.totalBalance, b.low, b.high])).toEqual([
      ['2025-11-01', 700, 700, 900],
      ['2025-12-01', 80, 50, 80],
      ['2026-01-01', 500, 500, 500],
      ['2026-03-01', 650, 650, 650],
    ]);
    // February has no record, so it has no point.
    expect(months.some((b) => b.key === '2026-02-01')).toBe(false);
    expect(months[3].inProgress).toBe(true);

    const years = bucketize(rowsM, 'year');
    expect(years.map((b) => [b.key, b.totalBalance, b.low, b.high, b.count])).toEqual([
      ['2025-01-01', 80, 50, 900, 4],
      ['2026-01-01', 650, 500, 650, 2],
    ]);
    expect(years[1].date).toEqual(d('2026-03-10'));
  });

  it('returns no points for no records', () => {
    expect(bucketize([], 'month')).toEqual([]);
  });
});

describe('levelFor thresholds and hysteresis', () => {
  it('goes coarser only below 44 px per point', () => {
    expect(levelFor(COARSER_BELOW_PX, 'day')).toBe('day');
    expect(levelFor(43.9, 'day')).toBe('week');
    // Week to Month below 44 px per week: 44 / 7 = 6.29 px per day.
    expect(levelFor(6.3, 'week')).toBe('week');
    expect(levelFor(6.28, 'week')).toBe('month');
    // Month to Year below 44 px per month: 44 / 30.44 = 1.445 px per day.
    expect(levelFor(1.45, 'month')).toBe('month');
    expect(levelFor(1.44, 'month')).toBe('year');
  });

  it('goes finer only when the finer spacing reaches 52 px', () => {
    expect(levelFor(51.9, 'week')).toBe('week');
    expect(levelFor(FINER_AT_PX, 'week')).toBe('day');
    // Month to Week at 52 / 7 = 7.43 px per day.
    expect(levelFor(7.4, 'month')).toBe('month');
    expect(levelFor(7.43, 'month')).toBe('week');
    // Year to Month at 52 / 30.44 = 1.708 px per day.
    expect(levelFor(1.70, 'year')).toBe('year');
    expect(levelFor(1.71, 'year')).toBe('month');
  });

  it('does not flip between 44 and 52 px whichever level it came from', () => {
    for (const px of [44, 46, 48, 50, 51.99]) {
      expect(levelFor(px, 'day')).toBe('day');
      expect(levelFor(px, 'week')).toBe('week');
    }
    for (const px of [6.3, 6.8, 7.2, 7.42]) {
      expect(levelFor(px, 'week')).toBe('week');
      expect(levelFor(px, 'month')).toBe('month');
    }
  });

  it('crosses several levels in one large step', () => {
    expect(levelFor(MIN_PX_PER_DAY, 'day')).toBe('year');
    expect(levelFor(DEFAULT_PX_PER_DAY, 'year')).toBe('day');
  });

  it('stays at the ends of the scale', () => {
    expect(levelFor(MIN_PX_PER_DAY, 'year')).toBe('year');
    expect(levelFor(MAX_PX_PER_DAY, 'day')).toBe('day');
  });
});

describe('zoom range and steps', () => {
  it('clamps px per day to one year per 44 px up to 140 px per day', () => {
    expect(MIN_PX_PER_DAY).toBeCloseTo(44 / 365.25, 10);
    expect(clampPxPerDay(1000)).toBe(MAX_PX_PER_DAY);
    expect(clampPxPerDay(0)).toBe(MIN_PX_PER_DAY);
    expect(clampPxPerDay(-5)).toBe(MIN_PX_PER_DAY);
    expect(clampPxPerDay(Number.NaN)).toBe(DEFAULT_PX_PER_DAY);
    expect(clampPxPerDay(12.5)).toBe(12.5);
  });

  it('steps by 1.6x per button press and stops at the limits', () => {
    expect(ZOOM_STEP).toBe(1.6);
    expect(zoomStep(70, 1)).toBeCloseTo(112);
    expect(zoomStep(70, -1)).toBeCloseTo(43.75);
    expect(zoomStep(100, 1)).toBe(MAX_PX_PER_DAY);
    expect(zoomStep(MIN_PX_PER_DAY * 1.2, -1)).toBe(MIN_PX_PER_DAY);
  });

  it('turns a ctrl+wheel delta into a zoom ratio, limited to 2x per event', () => {
    expect(wheelZoomRatio(10, 0)).toBeCloseTo(Math.exp(-0.1));
    expect(wheelZoomRatio(-10, 0)).toBeGreaterThan(1);
    expect(wheelZoomRatio(1000, 0)).toBeCloseTo(Math.exp(-0.7));
    // Firefox mouse wheels report lines: 3 lines is 120 px, limited to 70.
    expect(wheelZoomRatio(3, 1)).toBeCloseTo(Math.exp(-0.7));
  });

  it('widens the spacing so a short history still fills the plot', () => {
    expect(pointSpacing(70, 'day', 700, 3)).toBeCloseTo(700 / 3);
    expect(pointSpacing(70, 'day', 700, 30)).toBe(70);
    expect(pointSpacing(10, 'week', 0, 5)).toBe(70);
  });

  it('draws every tick, every 2nd or every 4th by spacing', () => {
    expect(tickEvery(56)).toBe(1);
    expect(tickEvery(55)).toBe(2);
    expect(tickEvery(28)).toBe(2);
    expect(tickEvery(27)).toBe(4);
  });
});

describe('anchor geometry', () => {
  const weeks = bucketize(series([['2026-11-02', 1], ['2026-11-09', 2], ['2026-11-16', 3], ['2026-11-23', 4]]), 'week');
  const layout = { points: weeks, plotLeft: 70, spacing: 50 };

  it('maps a point centre to its period midpoint and back', () => {
    const x = 70 + 2.5 * 50;
    const t = timeAtX(layout, x)!;
    const mid = weeks[2].start.getTime() + (weeks[2].end.getTime() - weeks[2].start.getTime()) / 2;
    expect(t).toBeCloseTo(mid);
    expect(xAtTime(layout, t)).toBeCloseTo(x);
  });

  it('round-trips a position between two points', () => {
    const x = 70 + 1.8 * 50;
    expect(xAtTime(layout, timeAtX(layout, x)!)).toBeCloseTo(x);
  });

  it('has no time for an empty series', () => {
    expect(timeAtX({ points: [], plotLeft: 70, spacing: 50 }, 100)).toBeNull();
  });
});

describe('visiblePointRange', () => {
  const weeks = bucketize(series([['2026-11-02', 1], ['2026-11-09', 2], ['2026-11-16', 3], ['2026-11-23', 4]]), 'week');
  const layout = { points: weeks, plotLeft: 70, spacing: 50 };
  // Centres at 95, 145, 195, 245.

  it('returns the points whose centres are in the window', () => {
    expect(visiblePointRange(layout, 100, 250)).toEqual([1, 3]);
    expect(visiblePointRange(layout, 95, 145)).toEqual([0, 1]);
  });

  it('falls back to the nearest point when one point is wider than the window', () => {
    const wide = { points: weeks, plotLeft: 70, spacing: 400 };
    // Centres at 270 and 670; the window 300–500 holds neither.
    expect(visiblePointRange(wide, 300, 500)).toEqual([0, 0]);
    expect(visiblePointRange(wide, 500, 700)).toEqual([1, 1]);
  });

  it('clamps a window past either end', () => {
    expect(visiblePointRange(layout, -500, 0)).toEqual([0, 0]);
    expect(visiblePointRange(layout, 1000, 2000)).toEqual([3, 3]);
  });

  it('is null for an empty series', () => {
    expect(visiblePointRange({ points: [], plotLeft: 70, spacing: 50 }, 0, 100)).toBeNull();
  });
});

describe('rangeText', () => {
  it('names whole years at Year level', () => {
    expect(rangeText('year', d('2025-01-01'), d('2027-01-01'))).toBe('2025 – 2026');
    expect(rangeText('year', d('2026-01-01'), d('2027-01-01'))).toBe('2026');
  });

  it('treats the end as exclusive', () => {
    expect(rangeText('month', d('2026-11-01'), d('2026-12-01'))).toBe('Nov 2026');
    expect(rangeText('day', d('2026-12-04'), d('2026-12-05'))).toBe('Dec 2026');
  });

  it('shows the months the visible periods cover', () => {
    expect(rangeText('week', d('2026-11-16'), d('2026-12-07'))).toBe('Nov – Dec 2026');
    expect(rangeText('month', d('2025-12-01'), d('2026-02-01'))).toBe('Dec 2025 – Jan 2026');
  });
});
