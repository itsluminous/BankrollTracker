import { act, renderHook } from '@testing-library/react';
import { MemoryRefreshStore } from '@/lib/refresh';
import { exampleLogin, SENTINEL } from '@/lib/refresh/testing/scenario';
import { pump, testDeps } from '@/lib/refresh-ui/testing/test-deps';
import { useRefreshController, type RefreshController } from '../use-refresh-controller';

type R = { current: RefreshController };

/** Starts an async controller call inside a sync act, without awaiting it; pump() drives it. */
const kick = (fn: () => Promise<void>) => {
  act(() => {
    void fn();
  });
};
const phase = (r: R) => r.current.state.phase;
const view = (r: R) => {
  const s = r.current.state;
  return s.phase === 'running' || s.phase === 'finished' ? s.view : null;
};

/** Answers each in-app prompt for the listed logins with the right code. */
const answerFor = (r: R, loginIds: string[]) => () => {
  const p = view(r)?.prompt;
  if (!p || !p.inApp || !loginIds.includes(p.bankLoginId)) return;
  r.current.answer(p.stepId, p.kind === 'otp' ? SENTINEL.otp : SENTINEL.captcha);
};

describe('useRefreshController', () => {
  it('runs a full refresh to the summary on the fake host', async () => {
    const deps = testDeps();
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    expect(result.current.state).toMatchObject({ phase: 'ready', offer: null, locked: false });
    kick(() => result.current.start('full'));
    await pump(deps.clock, () => phase(result) === 'finished', answerFor(result, ['login-1']));
    expect(view(result)?.summary?.status).toBe('done');
    expect(deps.sink.saves).toHaveLength(2);
    expect(result.current.badge).toBe('idle');
  });

  it('fails the OTP step after 5:00 without an answer and moves on to the next login', async () => {
    const logins = [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Second' })];
    const deps = testDeps({ logins, scenario: { captcha: false } });
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    const started = deps.clock.now();
    kick(() => result.current.start('full'));
    let sawNeedsYou = false;
    await pump(
      deps.clock,
      () => phase(result) === 'finished',
      () => {
        if (result.current.badge === 'needs_you') sawNeedsYou = true;
        answerFor(result, ['login-2'])();
      },
    );
    expect(sawNeedsYou).toBe(true);
    const v = view(result)!;
    expect(v.rows[0]).toMatchObject({ failure: 'otp_timeout', timedOut: true });
    expect(v.rows[1].status).toBe('done');
    expect(v.summary?.status).toBe('partial');
    expect(deps.clock.now() - started).toBeGreaterThanOrEqual(5 * 60 * 1000);
    expect(result.current.badge).toBe('partial');
  });

  it('offers retry next time and retries only the failed login', async () => {
    const logins = [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Second' })];
    const deps = testDeps({ logins, scenario: { captcha: false } });
    const first = renderHook(() => useRefreshController(deps));
    await act(() => first.result.current.open());
    kick(() => first.result.current.start('full'));
    await pump(deps.clock, () => phase(first.result) === 'finished', answerFor(first.result, ['login-1']));
    const parentId = view(first.result)!.runId;
    first.unmount();

    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    const s = result.current.state;
    expect(s.phase === 'ready' && s.offer?.runId).toBe(parentId);
    kick(() => result.current.start('retry'));
    await pump(deps.clock, () => phase(result) === 'finished', answerFor(result, ['login-1', 'login-2']));
    const v = view(result)!;
    expect(v.mode).toBe('retry_failed');
    expect(v.parentRunId).toBe(parentId);
    expect(v.rows.map((r) => r.bankLoginId)).toEqual(['login-2']);
    expect(v.summary?.status).toBe('done');
  });

  it('retries from the summary', async () => {
    const deps = testDeps({ scenario: { captcha: false } });
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    kick(() => result.current.start('full'));
    await pump(deps.clock, () => phase(result) === 'finished');
    const parent = view(result)!.runId;
    kick(() => result.current.retryFailed());
    await pump(deps.clock, () => phase(result) === 'finished' && view(result)!.runId !== parent, answerFor(result, ['login-1']));
    expect(view(result)).toMatchObject({ mode: 'retry_failed', parentRunId: parent });
  });

  it('stops on cancel and records the run as cancelled', async () => {
    const deps = testDeps({ scenario: { captcha: false } });
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    kick(() => result.current.start('full'));
    await pump(deps.clock, () => !!view(result)?.prompt);
    act(() => result.current.stop());
    await pump(deps.clock, () => phase(result) === 'finished');
    expect(view(result)?.summary?.status).toBe('cancelled');
  });

  it('a skipped prompt fails the step as skipped', async () => {
    const deps = testDeps({ scenario: { captcha: false } });
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    kick(() => result.current.start('full'));
    await pump(deps.clock, () => !!view(result)?.prompt);
    act(() => {
      result.current.skip(view(result)!.prompt!.stepId);
    });
    await pump(deps.clock, () => phase(result) === 'finished');
    expect(view(result)!.rows[0].failure).toBe('user_skipped');
  });

  it('stays on the start screen and says the vault is locked, without starting', async () => {
    const deps = testDeps({ locked: true });
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    await act(() => result.current.start('full'));
    expect(result.current.state).toMatchObject({ phase: 'ready', locked: true });
    expect(deps.hosts).toHaveLength(0);
    expect(deps.vaultCalls).toBe(1);
  });

  it('shows the web state with the last run when there is no host', async () => {
    const deps = testDeps({ web: true });
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    expect(result.current.state).toEqual({ phase: 'web', lastRun: null, unfinished: [] });
    await act(() => result.current.start('full'));
    expect(phase(result)).toBe('web');
  });

  it('reports a load failure and no logins', async () => {
    const deps = testDeps();
    deps.loadLogins = async () => {
      throw new Error('offline');
    };
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    expect(phase(result)).toBe('load_failed');
    deps.loadLogins = async () => [];
    await act(() => result.current.open());
    expect(phase(result)).toBe('no_logins');
  });

  it('ignores a second start while a run is going', async () => {
    const deps = testDeps({ scenario: { captcha: false } });
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    kick(() => result.current.start('full'));
    await pump(deps.clock, () => !!view(result)?.prompt);
    await act(() => result.current.start('full'));
    expect(deps.hosts).toHaveLength(1);
    act(() => result.current.stop());
    await pump(deps.clock, () => phase(result) === 'finished');
  });
});

/** A promise resolved from outside. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

describe('useRefreshController keeps the screen on only while a run is in progress', () => {
  it('turns it on at the start and off when the run finishes', async () => {
    const deps = testDeps();
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    expect(deps.screenCalls).toEqual([]);
    kick(() => result.current.start('full'));
    await pump(deps.clock, () => !!view(result)?.prompt);
    expect(deps.screenCalls).toEqual([true]);
    await pump(deps.clock, () => phase(result) === 'finished', answerFor(result, ['login-1']));
    expect(view(result)?.summary?.status).toBe('done');
    expect(deps.screenCalls).toEqual([true, false]);
  });

  it('turns it off when the run is stopped', async () => {
    const deps = testDeps({ scenario: { captcha: false } });
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    kick(() => result.current.start('full'));
    await pump(deps.clock, () => !!view(result)?.prompt);
    act(() => result.current.stop());
    await pump(deps.clock, () => phase(result) === 'finished');
    expect(view(result)?.summary?.status).toBe('cancelled');
    expect(deps.screenCalls).toEqual([true, false]);
  });

  it('turns it off for a partly failed run and again for its retry', async () => {
    const deps = testDeps({ scenario: { captcha: false } });
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    kick(() => result.current.start('full'));
    await pump(deps.clock, () => phase(result) === 'finished');
    expect(view(result)?.summary?.status).toBe('partial');
    expect(deps.screenCalls).toEqual([true, false]);
    const parent = view(result)!.runId;
    kick(() => result.current.retryFailed());
    await pump(deps.clock, () => phase(result) === 'finished' && view(result)!.runId !== parent, answerFor(result, ['login-1']));
    expect(deps.screenCalls).toEqual([true, false, true, false]);
  });

  it('turns it off when the vault stays locked and no run starts', async () => {
    const deps = testDeps({ locked: true });
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    await act(() => result.current.start('full'));
    expect(result.current.state).toMatchObject({ phase: 'ready', locked: true });
    expect(deps.screenCalls).toEqual([true, false]);
  });

  it('keeps it on while the vault unlocks and turns it off when Stop is pressed then', async () => {
    const deps = testDeps();
    const unlock = deferred<null>();
    deps.getUnlockedVault = () => unlock.promise;
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    kick(() => result.current.start('full'));
    await settle();
    expect(phase(result)).toBe('running');
    expect(deps.screenCalls).toEqual([true]);
    act(() => result.current.stop());
    unlock.resolve(null);
    await settle();
    expect(phase(result)).toBe('ready');
    expect(deps.screenCalls).toEqual([true, false]);
  });

  it('turns it off when the run cannot start (start_failed)', async () => {
    const store = new MemoryRefreshStore();
    store.createRun = async () => {
      throw new Error('offline');
    };
    const deps = testDeps({ store });
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    kick(() => result.current.start('full'));
    await pump(deps.clock, () => phase(result) === 'start_failed');
    expect(deps.screenCalls).toEqual([true, false]);
  });

  it('turns it off when creating the host throws', async () => {
    const deps = testDeps();
    deps.platform!.createHost = () => {
      throw new Error('no host');
    };
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    await act(() => result.current.start('full').catch(() => undefined));
    expect(deps.screenCalls).toEqual([true, false]);
  });

  it('turns it off at once when the component unmounts during a run, and never on again', async () => {
    const deps = testDeps({ scenario: { captcha: false } });
    const { result, unmount } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    kick(() => result.current.start('full'));
    await pump(deps.clock, () => !!view(result)?.prompt);
    expect(deps.screenCalls).toEqual([true]);
    unmount();
    expect(deps.screenCalls).toEqual([true, false]);
    // Let the aborted run wind down: its own release must not send anything more.
    for (let i = 0; i < 50 && deps.clock.advanceToNext(); i++) await settle();
    await settle();
    expect(deps.screenCalls).toEqual([true, false]);
  });

  it('turns it off when the component unmounts while the vault unlocks', async () => {
    const deps = testDeps();
    const unlock = deferred<null>();
    deps.getUnlockedVault = () => unlock.promise;
    const { result, unmount } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    kick(() => result.current.start('full'));
    await settle();
    unmount();
    expect(deps.screenCalls).toEqual([true, false]);
    unlock.resolve(null);
    await settle();
    expect(deps.screenCalls).toEqual([true, false]);
    expect(deps.hosts).toHaveLength(0);
  });

  it("an old screen's run winding down does not turn off a new screen's run", async () => {
    const deps = testDeps({ scenario: { captcha: false } });
    const first = renderHook(() => useRefreshController(deps));
    await act(() => first.result.current.open());
    kick(() => first.result.current.start('full'));
    await pump(deps.clock, () => !!view(first.result)?.prompt);
    first.unmount();
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    kick(() => result.current.start('full'));
    await settle();
    expect(deps.screenCalls).toEqual([true, false, true]);
    await pump(deps.clock, () => phase(result) === 'finished');
    expect(deps.screenCalls).toEqual([true, false, true, false]);
  });

  it('does nothing on the web, where no run starts', async () => {
    const deps = testDeps({ web: true });
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    await act(() => result.current.start('full'));
    expect(deps.screenCalls).toEqual([]);
  });

  it('still runs on a platform without holdScreenOn', async () => {
    const deps = testDeps({ scenario: { captcha: false } });
    delete deps.platform!.holdScreenOn;
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    kick(() => result.current.start('full'));
    await pump(deps.clock, () => phase(result) === 'finished');
    expect(deps.screenCalls).toEqual([]);
  });
});

describe('useRefreshController: the refresh log', () => {
  it('keeps the log of a run that did not finish, with the device facts and native events, and nothing for a run that finished', async () => {
    const { RefreshLogStore } = await import('@/lib/diagnostics/store');
    const { memoryKeyValueStorage } = await import('@/lib/diagnostics/testing/samples');
    const { formatLog } = await import('@/lib/diagnostics/format');
    const logins = [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Second' })];
    const base = testDeps({ logins, scenario: { captcha: false } });
    let n = 0;
    const store = new RefreshLogStore(memoryKeyValueStorage(), () => base.clock.now());
    let emit: ((e: { type: 'netError'; code: unknown }) => void) | null = null;
    let stopped = 0;
    const deps = {
      ...base,
      newId: () => `00000000-0000-4000-8000-${(++n).toString(16).padStart(12, '0')}`,
      refreshLogs: store,
      platform: {
        ...base.platform!,
        device: 'Android app', // the ANDROID_DEVICE value android-platform.tsx sets
        diagnostics: {
          env: async () => ({ version: '0.1.15', build: 16, android: '14', sdk: 34, webview: 'not a version' }),
          listen: (fn: (e: { type: 'netError'; code: unknown }) => void) => {
            emit = fn;
            return () => {
              stopped++;
            };
          },
        },
      },
    };
    const { result } = renderHook(() => useRefreshController(deps));
    await act(() => result.current.open());
    kick(() => result.current.start('full'));
    let sent = false;
    await pump(
      deps.clock,
      () => phase(result) === 'finished',
      () => {
        if (!sent && emit && phase(result) === 'running' && view(result)) {
          emit({ type: 'netError', code: -2 });
          sent = true;
        }
        answerFor(result, ['login-2'])();
      },
    );
    expect(view(result)?.summary?.status).toBe('partial');
    expect(stopped).toBe(1);
    const kept = store.list();
    expect(kept).toHaveLength(1);
    const text = formatLog(kept[0]);
    expect(text).toContain('App 0.1.15 (build 16) · Android app');
    expect(text).toContain('Android 14 (API 34)');
    expect(text).not.toContain('not a version');
    expect(text).toContain('otp_timeout');
    expect(text).toContain('net    main-frame error HOST_LOOKUP');
    expect(text).not.toContain('Example - ');

    // A run that ends done leaves no log behind.
    const ok = { ...deps, ...testDeps(), newId: deps.newId, refreshLogs: new RefreshLogStore(memoryKeyValueStorage(), () => base.clock.now()) };
    const second = renderHook(() => useRefreshController(ok));
    await act(() => second.result.current.open());
    kick(() => second.result.current.start('full'));
    await pump(ok.clock, () => phase(second.result) === 'finished', answerFor(second.result, ['login-1']));
    expect(view(second.result)?.summary?.status).toBe('done');
    expect(ok.refreshLogs.list()).toEqual([]);
  });
});
