import * as React from 'react';
import { act, render } from '@testing-library/react';
import { AppLockContext, type AppLockContextValue } from '@/components/app-lock/app-lock-context';
import type { RunSummary } from '@/lib/refresh';
import { newestDay, savedAnything, useNewestDayAfterRefresh } from '../use-newest-day-after-refresh';

function lockValue(status: AppLockContextValue['status']): AppLockContextValue {
  return { native: true, settings: {} as AppLockContextValue['settings'], active: status !== 'disabled', status, away: false, availability: null, setLockOn: jest.fn(), setTimeoutMs: jest.fn() };
}

function summary(saved: boolean[], recordDate = '2026-12-13'): RunSummary {
  return {
    runId: 'r1',
    recordDate,
    mode: 'full',
    parentRunId: null,
    status: 'done',
    startedAt: 0,
    finishedAt: 1,
    steps: [],
    accounts: saved.map((s, i) => ({ bankLoginId: 'l1', accountId: `a${i}`, last4: '1234', balance: 1, fdCount: 0, fdTotal: 0, saved: s })) as unknown as RunSummary['accounts'],
    counts: { total: 1, done: 1, failed: 0, skipped: 0 },
    retryableStepIds: [],
    blockedLogins: [],
  } as RunSummary;
}

interface Setup {
  days?: string[];
  query?: string;
  editing?: boolean;
  status?: AppLockContextValue['status'];
}

function setup({ days = ['2026-12-10', '2026-12-12'], query = 'date=2026-12-10', editing = false, status = 'disabled' }: Setup = {}) {
  const router = { push: jest.fn(), replace: jest.fn() };
  let finishReload!: () => void;
  const reload = jest.fn(() => new Promise<void>((ok) => (finishReload = ok)));
  let closed!: (s: RunSummary) => void;
  function Probe(p: { days: string[]; query: string; editing: boolean }) {
    const searchParams = React.useMemo(() => new URLSearchParams(p.query), [p.query]);
    closed = useNewestDayAfterRefresh({ recordDays: p.days, reload, editing: p.editing, pathname: '/', searchParams, router });
    return null;
  }
  const ui = (d: string[], q: string, e: boolean, s: AppLockContextValue['status']) => (
    <AppLockContext.Provider value={lockValue(s)}>
      <Probe days={d} query={q} editing={e} />
    </AppLockContext.Provider>
  );
  const r = render(ui(days, query, editing, status));
  return {
    router,
    reload,
    close: (s: RunSummary) => act(() => closed(s)),
    finishReload: async () => {
      await act(async () => {
        finishReload();
        await Promise.resolve();
      });
    },
    rerender: (o: Setup) => r.rerender(ui(o.days ?? days, o.query ?? query, o.editing ?? editing, o.status ?? status)),
  };
}

describe('newestDay and savedAnything', () => {
  it('picks the latest yyyy-MM-dd day', () => {
    expect(newestDay(['2026-11-30', '2026-12-12', '2026-12-01'])).toBe('2026-12-12');
    expect(newestDay([])).toBeNull();
  });

  it('is true only when the run stored an account', () => {
    expect(savedAnything(summary([false, true]))).toBe(true);
    expect(savedAnything(summary([false, false]))).toBe(false);
    expect(savedAnything(summary([]))).toBe(false);
  });
});

describe('useNewestDayAfterRefresh', () => {
  it('after a refresh that saved, reloads and then shows the newest day with records', async () => {
    const t = setup();
    t.close(summary([true]));
    expect(t.reload).toHaveBeenCalledTimes(1);
    // Nothing moves until the reload has brought the refreshed day in.
    expect(t.router.replace).not.toHaveBeenCalled();
    t.rerender({ days: ['2026-12-10', '2026-12-12', '2026-12-13'] });
    await t.finishReload();
    expect(t.router.replace).toHaveBeenCalledTimes(1);
    expect(t.router.replace).toHaveBeenCalledWith('/?date=2026-12-13');
    expect(t.router.push).not.toHaveBeenCalled();
  });

  it('keeps the other query values (the trend view)', async () => {
    const t = setup({ query: 'date=2026-12-10&view=trend' });
    t.close(summary([true]));
    await t.finishReload();
    expect(t.router.replace).toHaveBeenCalledWith('/?date=2026-12-12&view=trend');
  });

  it('stays on the current day when the refresh saved nothing', async () => {
    const t = setup();
    t.close(summary([false]));
    expect(t.reload).not.toHaveBeenCalled();
    expect(t.router.replace).not.toHaveBeenCalled();
  });

  it('does nothing while the entry form is open (the deferred reload keeps what is typed)', async () => {
    const t = setup({ editing: true, query: 'date=2026-12-10&editing=true' });
    t.close(summary([true]));
    expect(t.reload).not.toHaveBeenCalled();
    expect(t.router.replace).not.toHaveBeenCalled();
  });

  it('drops the jump when the form opened while the reload ran', async () => {
    const t = setup();
    t.close(summary([true]));
    t.rerender({ editing: true, query: 'date=2026-12-10&editing=true' });
    await t.finishReload();
    expect(t.router.replace).not.toHaveBeenCalled();
  });

  it('does not navigate when the newest day is already shown', async () => {
    const t = setup({ query: 'date=2026-12-12' });
    t.close(summary([true]));
    await t.finishReload();
    expect(t.router.replace).not.toHaveBeenCalled();
  });

  it('waits for the app lock to open before it changes the day', async () => {
    const t = setup({ status: 'locked' });
    t.close(summary([true]));
    await t.finishReload();
    expect(t.router.replace).not.toHaveBeenCalled();
    t.rerender({ status: 'unlocked' });
    expect(t.router.replace).toHaveBeenCalledWith('/?date=2026-12-12');
  });

  it('jumps once per closed summary, not again on later renders', async () => {
    const t = setup();
    t.close(summary([true]));
    await t.finishReload();
    expect(t.router.replace).toHaveBeenCalledTimes(1);
    t.rerender({ days: ['2026-12-10', '2026-12-12', '2026-12-14'] });
    expect(t.router.replace).toHaveBeenCalledTimes(1);
  });

  it('still jumps when the reload fails, to the newest day it knows', async () => {
    const router = { push: jest.fn(), replace: jest.fn() };
    const reload = jest.fn(() => Promise.reject(new Error('offline')));
    let closed!: (s: RunSummary) => void;
    function Probe() {
      const searchParams = React.useMemo(() => new URLSearchParams('date=2026-12-10'), []);
      closed = useNewestDayAfterRefresh({ recordDays: ['2026-12-10', '2026-12-12'], reload, editing: false, pathname: '/', searchParams, router });
      return null;
    }
    render(<Probe />);
    await act(async () => {
      closed(summary([true]));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(router.replace).toHaveBeenCalledWith('/?date=2026-12-12');
  });
});
