import { ERROR_CODES, type RefreshEvent } from '@/lib/refresh';
import { rig } from '@/lib/refresh/testing/rig';
import { exampleLogin, SENTINEL } from '@/lib/refresh/testing/scenario';
import en from '../../../locales/en/translation.json';
import hiJson from '../../../locales/hi/translation.json';

const enJson = en;
import { barStep, currentRow, errorTextKey, progress, reduceRunView, stepReasonKey, type RunView } from '../view-state';

const replay = (events: RefreshEvent[]) => events.reduce<RunView | null>(reduceRunView, null);

/** Every intermediate view while replaying, to check what was shown mid-run. */
const frames = (events: RefreshEvent[]) => {
  const out: Array<RunView | null> = [];
  events.reduce<RunView | null>((v, e) => {
    const next = reduceRunView(v, e);
    out.push(next);
    return next;
  }, null);
  return out;
};

describe('reduceRunView over real engine runs', () => {
  it('ends a clean run with every row done and the summary', async () => {
    const r = rig({ answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    await r.run();
    const view = replay(r.events)!;
    expect(view.summary?.status).toBe('done');
    expect(view.rows).toHaveLength(1);
    expect(view.rows[0]).toMatchObject({ status: 'done', failure: null, timedOut: false });
    expect(view.rows[0].lastAction).toEqual(expect.any(String));
    expect(view.prompt).toBeNull();
    expect(view.bankPage.visible).toBe(true);
    expect(progress(view)).toEqual({ finished: 4, total: 4 });
    expect(view.savedAccounts).toBe(2);
  });

  it('shows the CAPTCHA prompt with its image, then the second try, then the OTP', async () => {
    const r = rig({ answers: [{ value: 'WRONG' }, { value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    await r.run();
    const prompts = frames(r.events)
      .map((v) => v?.prompt)
      .filter((p, i, all) => p && p !== all[i - 1]);
    expect(prompts.map((p) => `${p!.kind}#${p!.attempt}/${p!.maxAttempts}`)).toEqual(['captcha#1/3', 'captcha#2/3', 'otp#1/1']);
    expect(prompts[0]!.image?.base64).toEqual(expect.any(String));
    expect(prompts[0]!.deadline).toBe(prompts[1]!.deadline); // one shared 5-minute window
  });

  it('marks an OTP timeout on the row, fails the login and ends partial', async () => {
    const r = rig({ scenario: { captcha: false }, answers: [{ never: true }] });
    await r.run();
    const view = replay(r.events)!;
    expect(view.summary?.status).toBe('partial');
    expect(view.rows[0]).toMatchObject({ status: 'failed', failure: 'otp_timeout', timedOut: true });
    expect(view.summary?.retryableStepIds.length).toBeGreaterThan(0);
  });

  it('records a security prompt stop and a lowered login mode', async () => {
    const r = rig({ scenario: { captcha: false, otp: false, landing: '/app/welcome' } });
    await r.run();
    const view = replay(r.events)!;
    expect(view.securityStop).toEqual({ bankLoginId: 'login-1', label: 'Example - Ravi' });
    expect(view.rows[0].status).toBe('stopped');
    expect(view.lowered).toEqual(['login-1']);
  });

  it('marks a later login skipped by the security halt as stopped, with its own reason', async () => {
    const logins = [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Second' })];
    const r = rig({ logins, scenario: { captcha: false, otp: false, landing: '/app/welcome' } });
    await r.run();
    const view = replay(r.events)!;
    expect(view.rows.map((x) => x.status)).toEqual(['stopped', 'stopped']);
    const second = view.rows[1].steps[0];
    expect(second).toMatchObject({ status: 'skipped', errorCode: 'security_prompt' });
    expect(stepReasonKey('security_prompt', 'login-2', view.securityStop)).toBe('refresh.error.security_halted_other');
    expect(stepReasonKey('security_prompt', 'login-1', view.securityStop)).toBe('refresh.error.security_prompt');
    expect(stepReasonKey('otp_timeout', 'login-2', view.securityStop)).toBe('refresh.error.otp_timeout');
  });

  it('keeps rows per login in run order for two logins', async () => {
    const logins = [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Second' })];
    const r = rig({ logins, scenario: { captcha: false, otp: false } });
    await r.run();
    const view = replay(r.events)!;
    expect(view.rows.map((x) => x.label)).toEqual(['Example - Ravi', 'Example - Second']);
    expect(view.rows.every((x) => x.status === 'done')).toBe(true);
  });

  it('never carries a secret in any frame', async () => {
    const r = rig({ answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    await r.run();
    const dump = JSON.stringify(frames(r.events));
    for (const v of Object.values(SENTINEL)) expect(dump).not.toContain(v);
  });

  it('ignores events of another run', () => {
    const view = replay([
      { type: 'run_started', at: 0, runId: 'a', recordDate: '2026-12-05', mode: 'full', parentRunId: null, steps: [] },
      { type: 'bank_page', at: 1, runId: 'b', visible: true, origin: 'https://x.example' },
    ]);
    expect(view?.bankPage.visible).toBe(false);
  });
});

describe('the page lock and the top bar, over real engine runs', () => {
  it('the view is locked exactly while the engine types a login, and never at the end', async () => {
    const r = rig({ answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    await r.run();
    const shown = frames(r.events);
    const locked = shown.filter((v) => v?.pageLocked);
    expect(locked.length).toBeGreaterThan(0);
    // Locked views never carry a prompt: the person is never asked while the page ignores them.
    expect(locked.every((v) => v!.prompt === null)).toBe(true);
    expect(locked.every((v) => barStep(v!).kind === 'locked')).toBe(true);
    expect(shown.at(-1)!.pageLocked).toBe(false);
  });

  it('after a security stop the bar is about the login whose bank showed it, not a later one', async () => {
    const r = rig({ logins: [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Second' })], scenario: { captcha: false, otp: false, landing: '/app/welcome' } });
    await r.run();
    const view = replay(r.events)!;
    expect(view.securityStop?.bankLoginId).toBe('login-1');
    expect(currentRow(view)?.bankLoginId).toBe('login-1');
    expect(barStep(view)).toEqual({ kind: 'security' });
  });

  it('a page_lock of another run is ignored', () => {
    const start: RefreshEvent = { type: 'run_started', at: 0, runId: 'r1', recordDate: '2026-12-05', mode: 'full', parentRunId: null, steps: [] };
    const v = reduceRunView(reduceRunView(null, start), { type: 'page_lock', at: 1, runId: 'other', stepId: 's', locked: true });
    expect(v!.pageLocked).toBe(false);
  });

  it('the bar follows the running login, and says what automation does', async () => {
    const r = rig({ logins: [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Second' })], answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }, { value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    await r.run();
    const shown = frames(r.events).filter((v): v is RunView => !!v);
    const secondRunning = shown.find((v) => v.rows[1].status === 'running');
    expect(currentRow(secondRunning!)?.bankLoginId).toBe('login-2');
    const asking = shown.find((v) => v.prompt?.kind === 'otp');
    expect(barStep(asking!)).toEqual({ kind: 'needs', what: 'otp' });
    expect(currentRow(asking!)?.bankLoginId).toBe(asking!.prompt!.bankLoginId);
    const acting = shown.find((v) => !v.prompt && !v.pageLocked && v.rows[0].lastAction && v.rows[0].status === 'running');
    expect(barStep(acting!)).toEqual({ kind: 'action', text: acting!.rows[0].lastAction });
  });
});

describe('locale keys', () => {
  const keys = (o: unknown, prefix = ''): string[] =>
    Object.entries(o as Record<string, unknown>).flatMap(([k, v]) =>
      v !== null && typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`],
    );
  it('has the same refresh.* keys in en and hi', () => {
    const en = keys((enJson as { refresh: unknown }).refresh).sort();
    const hi = keys((hiJson as { refresh: unknown }).refresh).sort();
    expect(hi).toEqual(en);
  });
});

describe('error text', () => {
  it('has an English text for every error code', () => {
    const refresh = (en as { refresh: { error: Record<string, string> } }).refresh;
    for (const code of ERROR_CODES) {
      const key = errorTextKey(code).replace('refresh.error.', '');
      expect(refresh.error[key]).toEqual(expect.any(String));
    }
  });
});
