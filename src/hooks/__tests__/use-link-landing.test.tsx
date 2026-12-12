import * as React from 'react';
import { act, render } from '@testing-library/react';
import '@/lib/i18n';
import { AppLockContext, type AppLockContextValue } from '@/components/app-lock/app-lock-context';
import { setArrival, takeArrival, rememberUnknownLink } from '@/lib/app-links/arrival';
import { resetLinkLandingForTests, useLinkLanding } from '../use-link-landing';

const mockToast = jest.fn();
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mockToast }) }));

const DAYS = ['2026-11-20', '2026-11-25', '2026-11-28'];
const TODAY = () => '2026-12-12';

function lockValue(status: AppLockContextValue['status'], away = false): AppLockContextValue {
  return { native: true, settings: {} as AppLockContextValue['settings'], active: status !== 'disabled', status, away, availability: null, setLockOn: jest.fn(), setTimeoutMs: jest.fn() };
}

function setup({ query = '', loading = false, status = 'disabled' as AppLockContextValue['status'], days = DAYS, pathname = '/', away = false } = {}) {
  const router = { push: jest.fn(), replace: jest.fn() };
  function Probe(p: { query: string; loading: boolean }) {
    const searchParams = React.useMemo(() => new URLSearchParams(p.query), [p.query]);
    useLinkLanding({ loading: p.loading, recordDays: days, pathname, searchParams, router, today: TODAY });
    return null;
  }
  const ui = (q: string, l: boolean, s: AppLockContextValue['status'], a: boolean) => (
    <AppLockContext.Provider value={lockValue(s, a)}>
      <Probe query={q} loading={l} />
    </AppLockContext.Provider>
  );
  const r = render(ui(query, loading, status, away));
  return {
    router,
    rerender: (q = query, l = loading, s = status, a = away) => r.rerender(ui(q, l, s, a)),
    unmount: () => r.unmount(),
  };
}

beforeEach(() => {
  resetLinkLandingForTests();
  mockToast.mockClear();
  takeArrival();
  window.sessionStorage.clear();
});

describe('useLinkLanding: the URL the page loaded with', () => {
  it('opens a day with balances as it is, with no toast', () => {
    const { router } = setup({ query: 'date=2026-11-25' });
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.push).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('without a date, opens the latest day silently (as before)', () => {
    const { router } = setup();
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-11-28');
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('an unreadable date opens the latest day and says so', () => {
    const { router } = setup({ query: 'date=2026' });
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-11-28');
    expect(mockToast).toHaveBeenCalledWith({ title: "This link's date can't be read", description: 'Showing 28 Nov 2026, the latest day with balances.' });
  });

  it('a future date opens the latest day and says so', () => {
    const { router } = setup({ query: 'date=2026-12-25' });
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-11-28');
    expect(mockToast).toHaveBeenCalledWith({ title: 'This link is for a future day (25 Dec 2026)', description: 'Showing 28 Nov 2026, the latest day with balances.' });
  });

  it('a date with no balances opens the nearest day and says so', () => {
    const { router } = setup({ query: 'date=2026-11-23' });
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-11-25');
    expect(mockToast).toHaveBeenCalledWith({ title: 'No balances for 23 Nov 2026', description: 'Showing 25 Nov 2026, the nearest day with balances.' });
  });

  it('with no balances at all, a bad date opens today', () => {
    const { router } = setup({ query: 'date=nope', days: [] });
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-12-12');
    expect(mockToast).toHaveBeenCalledWith({ title: "This link's date can't be read", description: 'Showing today. No balances have been recorded yet.' });
  });

  it('drops junk query values and keeps the trend view', () => {
    const { router } = setup({ query: 'date=2026-11-25&utm_source=wa&view=trend&x=%3Cscript%3E' });
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-11-25&view=trend');
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('keeps a reload of the entry form for a day without balances', () => {
    const { router } = setup({ query: 'date=2026-12-12&view=dashboard&editing=true' });
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-12-12&editing=true');
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('after the not-found page: the latest day and an unknown-link toast', () => {
    rememberUnknownLink();
    const { router } = setup();
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-11-28');
    expect(mockToast).toHaveBeenCalledWith({ title: "This link doesn't open a page in Balance Tracker", description: 'Showing 28 Nov 2026, the latest day with balances.' });
  });

  it('waits for the day records', () => {
    const { router, rerender } = setup({ query: 'date=2026', loading: true });
    expect(router.replace).not.toHaveBeenCalled();
    rerender('date=2026', false);
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-11-28');
  });

  it('checks the URL once: in-app navigation to a day without balances is left alone', () => {
    const { router, rerender } = setup({ query: 'date=2026-11-25' });
    rerender('date=2026-11-23');
    rerender('date=2027-01-01');
    expect(router.replace).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
    // A missing date still falls back silently, as before.
    rerender('');
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-11-28');
    expect(mockToast).not.toHaveBeenCalled();
  });
});

describe('useLinkLanding: once per page load', () => {
  it('coming back to the dashboard (a remount) does not treat a day picked in the app as a link', () => {
    const first = setup({ query: 'date=2026-11-25' });
    first.unmount();
    const back = setup({ query: 'date=2026-11-23' });
    expect(back.router.replace).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('leaves the password reset callback (?code=) alone for ProtectedRoute to redirect', () => {
    const { router, rerender } = setup({ query: 'code=abc' });
    rerender('code=abc&date=2099-01-01');
    expect(router.replace).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
  });

  it.each([
    ['date=2099-01-01&error=1', 'This link is for a future day (01 Jan 2099)'],
    ['date=2099-01-01&code=', 'This link is for a future day (01 Jan 2099)'],
    ['date=junk&error=access_denied&error_code=otp_expired', "This link's date can't be read"],
  ])('corrects other auth-looking junk as usual: %s', (query, title) => {
    const { router } = setup({ query });
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-11-28');
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title }));
  });

  it('a Supabase error redirect without a date opens the latest day', () => {
    const { router } = setup({ query: 'error=access_denied&error_code=otp_expired' });
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-11-28');
  });
});

describe('useLinkLanding: the app lock', () => {
  it('holds a link that arrives while the app is away until the lock is decided', () => {
    const { router, rerender } = setup({ query: 'date=2026-11-25', status: 'unlocked' });
    rerender('date=2026-11-25', false, 'unlocked', true);
    act(() => setArrival({ kind: 'day', raw: '2099-01-01' }));
    expect(router.push).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
    rerender('date=2026-11-25', false, 'locked', false);
    expect(router.push).not.toHaveBeenCalled();
    rerender('date=2026-11-25', false, 'unlocked', false);
    expect(router.push).toHaveBeenCalledWith('/?date=2026-11-28');
    expect(mockToast).toHaveBeenCalledTimes(1);
  });

  it.each(['locked', 'pending-lock'] as const)('does nothing while %s, then applies the link once unlocked', (status) => {
    const { router, rerender } = setup({ query: 'date=2026-12-25', status });
    expect(router.replace).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
    rerender('date=2026-12-25', false, 'unlocked');
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-11-28');
    expect(mockToast).toHaveBeenCalledTimes(1);
  });

  it('holds a link that arrives while locked until the unlock', () => {
    const { router, rerender } = setup({ query: 'date=2026-11-25', status: 'unlocked' });
    rerender('date=2026-11-25', false, 'locked');
    act(() => setArrival({ kind: 'day', raw: '2026-11-20' }));
    expect(router.push).not.toHaveBeenCalled();
    rerender('date=2026-11-25', false, 'unlocked');
    expect(router.push).toHaveBeenCalledWith('/?date=2026-11-20');
  });
});

describe('useLinkLanding: links that arrive in the app', () => {
  it('opens the day on the dashboard, a step back from where the person was', () => {
    const { router } = setup({ query: 'date=2026-11-25&view=trend' });
    act(() => setArrival({ kind: 'day', raw: '2026-11-20' }));
    expect(router.push).toHaveBeenCalledWith('/?date=2026-11-20');
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('corrects a bad arrival with a toast', () => {
    const { router } = setup({ query: 'date=2026-11-25' });
    act(() => setArrival({ kind: 'day', raw: '2099-01-01' }));
    expect(router.push).toHaveBeenCalledWith('/?date=2026-11-28');
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'This link is for a future day (01 Jan 2099)' }));
  });

  it('an unknown link opens the latest day with a toast', () => {
    const { router } = setup({ query: 'date=2026-11-20' });
    act(() => setArrival({ kind: 'unknown' }));
    expect(router.push).toHaveBeenCalledWith('/?date=2026-11-28');
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: "This link doesn't open a page in Balance Tracker" }));
  });

  it('an arrival waiting at the first check replaces the URL instead of stacking on it', () => {
    setArrival({ kind: 'day', raw: '2026-11-20' });
    const { router } = setup();
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-11-20');
    expect(router.push).not.toHaveBeenCalled();
  });

  it('applies each arrival once', () => {
    const { router, rerender } = setup({ query: 'date=2026-11-25' });
    act(() => setArrival({ kind: 'day', raw: '2026-11-20' }));
    rerender('date=2026-11-20');
    rerender('date=2026-11-20', false, 'unlocked');
    expect(router.push).toHaveBeenCalledTimes(1);
  });
});
