import { act, renderHook } from '@testing-library/react';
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
