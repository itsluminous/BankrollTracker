import { parseDayParam, resolveLinkDay } from '../link-date';

describe('parseDayParam', () => {
  it.each(['2026-11-28', '2024-02-29', '0001-01-01'])('accepts the real day %s', (s) => {
    expect(parseDayParam(s)).toBe(s);
  });

  it.each([
    null,
    undefined,
    '',
    'garbage',
    '2026',
    '2026-11',
    '2026-02-30',
    '2025-02-29',
    '2026-13-01',
    '2026-00-10',
    '2026-11-28T10:00',
    '2026-11-28junk',
    ' 2026-11-28',
    '+002026-11-28',
    '28-11-2026',
    '2026/11/28',
    '٢٠٢٦-١١-٢٨',
  ])('refuses %p', (s) => {
    expect(parseDayParam(s as string | null)).toBeNull();
  });
});

describe('resolveLinkDay', () => {
  const recordDays = ['2026-11-20', '2026-11-28', '2026-11-25'];
  const today = '2026-12-12';
  const base = { recordDays, today };

  it('opens a day that has balances', () => {
    expect(resolveLinkDay({ ...base, raw: '2026-11-28' })).toEqual({ day: '2026-11-28', notice: null, asked: null, dayHasRecord: true });
  });

  it('with no date, opens the latest day without a notice (as before)', () => {
    expect(resolveLinkDay({ ...base, raw: null })).toEqual({ day: '2026-11-28', notice: null, asked: null, dayHasRecord: true });
  });

  it.each(['2026', 'garbage', '2026-02-30', '2026-11-28T00:00'])('an unreadable date %p opens the latest day with a notice', (raw) => {
    expect(resolveLinkDay({ ...base, raw })).toEqual({ day: '2026-11-28', notice: 'invalidDate', asked: null, dayHasRecord: true });
  });

  it('a future date opens the latest day with a notice', () => {
    expect(resolveLinkDay({ ...base, raw: '2026-12-13' })).toEqual({ day: '2026-11-28', notice: 'futureDate', asked: '2026-12-13', dayHasRecord: true });
  });

  it('today with no balances yet is not a future date: the nearest day with balances', () => {
    expect(resolveLinkDay({ ...base, raw: today })).toEqual({ day: '2026-11-28', notice: 'noRecord', asked: today, dayHasRecord: true });
  });

  it('a past date with no balances opens the nearest day that has them', () => {
    expect(resolveLinkDay({ ...base, raw: '2026-11-22' })).toMatchObject({ day: '2026-11-20', notice: 'noRecord', asked: '2026-11-22' });
    expect(resolveLinkDay({ ...base, raw: '2026-11-24' })).toMatchObject({ day: '2026-11-25', notice: 'noRecord' });
    expect(resolveLinkDay({ ...base, raw: '2020-01-01' })).toMatchObject({ day: '2026-11-20', notice: 'noRecord' });
  });

  it('takes the earlier day on a tie', () => {
    expect(resolveLinkDay({ recordDays: ['2026-11-20', '2026-11-24'], today, raw: '2026-11-22' }).day).toBe('2026-11-20');
  });

  it('counts calendar days across a daylight-saving change', () => {
    // 2026-03-08 is a US spring-forward day; gaps are whole days whatever the zone.
    expect(resolveLinkDay({ recordDays: ['2026-03-07', '2026-03-10'], today, raw: '2026-03-08' }).day).toBe('2026-03-07');
  });

  it('with no balances at all: today for a bad or future link, the day itself for a past one', () => {
    const none = { recordDays: [], today };
    expect(resolveLinkDay({ ...none, raw: 'x' })).toEqual({ day: today, notice: 'invalidDate', asked: null, dayHasRecord: false });
    expect(resolveLinkDay({ ...none, raw: '2027-01-01' })).toEqual({ day: today, notice: 'futureDate', asked: '2027-01-01', dayHasRecord: false });
    expect(resolveLinkDay({ ...none, raw: '2026-11-28' })).toEqual({ day: '2026-11-28', notice: null, asked: null, dayHasRecord: false });
  });

  it('while entering a day by hand, keeps a readable day (a reload of the form)', () => {
    expect(resolveLinkDay({ ...base, raw: today, editing: true })).toEqual({ day: today, notice: null, asked: null, dayHasRecord: false });
    // A future day is never opened, not even in the entry form (a crafted editing=true link).
    expect(resolveLinkDay({ ...base, raw: '2027-01-01', editing: true }).notice).toBe('futureDate');
    expect(resolveLinkDay({ ...base, raw: 'x', editing: true }).notice).toBe('invalidDate');
  });

  it('an unknown link opens the latest day with a notice, whatever its date', () => {
    expect(resolveLinkDay({ ...base, raw: '2026-11-25', unknownLink: true })).toEqual({ day: '2026-11-28', notice: 'unknownLink', asked: null, dayHasRecord: true });
  });

  it('ignores malformed record keys', () => {
    expect(resolveLinkDay({ recordDays: ['bad', '2026-11-01'], today, raw: null }).day).toBe('2026-11-01');
  });
});
