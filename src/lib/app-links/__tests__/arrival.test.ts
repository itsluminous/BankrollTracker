import { rememberUnknownLink, routeForLink, setArrival, subscribeArrival, takeArrival, takeUnknownLink } from '../arrival';

describe('routeForLink', () => {
  const SITE = 'https://my-balance-tracker.vercel.app';

  it('reads the date of a link to the dashboard, with or without the slash', () => {
    expect(routeForLink(`${SITE}/?date=2026-11-28`)).toEqual({ kind: 'day', raw: '2026-11-28' });
    expect(routeForLink(`${SITE}?date=2026-11-28`)).toEqual({ kind: 'day', raw: '2026-11-28' });
    expect(routeForLink(`${SITE}/index.html?date=x`)).toEqual({ kind: 'day', raw: 'x' });
    expect(routeForLink(`${SITE}/`)).toEqual({ kind: 'day', raw: null });
  });

  it('keeps only the first date and ignores every other value', () => {
    expect(routeForLink(`${SITE}/?utm=1&date=2026-11-28&date=2027-01-01&view=trend&next=https://evil.example`)).toEqual({ kind: 'day', raw: '2026-11-28' });
  });

  it('knows Settings and calls any other path unknown', () => {
    expect(routeForLink(`${SITE}/settings`)).toEqual({ kind: 'settings' });
    expect(routeForLink(`${SITE}/settings/`)).toEqual({ kind: 'settings' });
    expect(routeForLink(`${SITE}/foo/bar?date=2026-11-28`)).toEqual({ kind: 'unknown' });
    expect(routeForLink(`${SITE}//evil.example/`)).toEqual({ kind: 'unknown' });
  });

  it.each([
    null,
    42,
    '',
    'not a url',
    'http://my-balance-tracker.vercel.app/?date=2026-11-28',
    'https://evil.example/?date=2026-11-28',
    'https://my-balance-tracker.vercel.app.evil.example/',
    'https://a@my-balance-tracker.vercel.app/',
    'https://my-balance-tracker.vercel.app:8443/',
    'javascript:alert(1)',
    `https://my-balance-tracker.vercel.app/?date=${'1'.repeat(5000)}`,
  ])('ignores %p', (url) => {
    expect(routeForLink(url)).toEqual({ kind: 'ignore' });
  });
});

describe('arrival store', () => {
  it('holds one arrival, gives it out once and tells subscribers', () => {
    const fn = jest.fn();
    const off = subscribeArrival(fn);
    setArrival({ kind: 'day', raw: '2026-11-28' });
    setArrival({ kind: 'unknown' });
    expect(fn).toHaveBeenCalledTimes(2);
    expect(takeArrival()).toEqual({ kind: 'unknown' });
    expect(takeArrival()).toBeNull();
    off();
    setArrival({ kind: 'unknown' });
    expect(fn).toHaveBeenCalledTimes(2);
    takeArrival();
  });
});

describe('not-found hand-over', () => {
  it('is taken once', () => {
    window.sessionStorage.clear();
    expect(takeUnknownLink()).toBe(false);
    rememberUnknownLink();
    expect(takeUnknownLink()).toBe(true);
    expect(takeUnknownLink()).toBe(false);
  });

  it('never throws when storage refuses', () => {
    const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } } as unknown as Storage;
    expect(() => rememberUnknownLink(broken)).not.toThrow();
    expect(takeUnknownLink(broken)).toBe(false);
    expect(takeUnknownLink(null)).toBe(false);
  });
});
