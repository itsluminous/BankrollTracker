import { exampleAdapter } from '../adapters/example';
import { COOL_OFF_MS, raiseLoginModeCap } from '../policy';
import { blockNetwork } from '../testing/network-guard';
import { rig, stepCodes } from '../testing/rig';
import { exampleLogin } from '../testing/scenario';

blockNetwork();

const D = 'https://bank.example';
const DAY = 24 * 60 * 60 * 1000;

describe('RefreshEngine: security prompt (HDFC reset-password modal)', () => {
  it('stops, clicks nothing on the prompt, stores no page content, and caps the login for 7 days', async () => {
    const r = rig({ scenario: { captcha: false, otp: false, landing: '/app/welcome' } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=failed(security_prompt)',
      'balance:1234=skipped(security_prompt)',
      'fds:1234=skipped(security_prompt)',
      'balance:5678=skipped(security_prompt)',
    ]);
    // Only the login button was clicked, before the prompt appeared. Nothing after.
    expect(r.host.clicks()).toEqual(['#login-btn']);
    const afterPrompt = r.host.log.slice(r.host.log.findIndex((a) => a.op === 'snapshot' && a.url === `${D}/app/welcome`));
    expect(afterPrompt.every((a) => a.op === 'snapshot' || a.op === 'waitFor')).toBe(true);
    expect(r.host.currentUrl).toBe(`${D}/app/welcome`); // left on the bank page for the user to see
    expect(r.host.visible).toBe(true);

    const policy = await r.store.getLoginPolicy('login-1');
    expect(policy).toMatchObject({ bankLoginId: 'login-1', modeCap: 'user_types' });
    expect(policy!.raiseBlockedUntil! - policy!.lastSecurityPromptAt!).toBe(COOL_OFF_MS);
    expect(r.events).toContainEqual(expect.objectContaining({ type: 'login_mode_lowered', bankLoginId: 'login-1', to: 'user_types' }));
    expect(r.store.dump()).not.toMatch(/reset your password|<html|<div/i);
    expect(r.sink.saves).toEqual([]);
  });

  it('stops even when an adapter forgets to block the prompt', async () => {
    type NextArgs = Parameters<typeof exampleAdapter.next>;
    const careless = {
      ...exampleAdapter,
      next: (g: NextArgs[0], p: NextArgs[1], c: NextArgs[2]) =>
        c.view === 'security_prompt' ? { type: 'click' as const, selector: '#modal-close', label: 'Close' } : exampleAdapter.next(g, p, c),
    };
    const r = rig({ scenario: { captcha: false, otp: false, landing: '/app/welcome' }, adapter: careless });
    const summary = await r.run();
    expect(summary.steps[0].errorCode).toBe('security_prompt');
    expect(r.host.clicks()).not.toContain('#modal-close');
    expect(r.host.clicks()).not.toContain('#modal-reset');
  });

  it('reopens the login as user_types on the retry and lets the user finish it on the bank page', async () => {
    const first = rig({ scenario: { captcha: false, otp: false, landing: '/app/welcome' } });
    const failed = await first.run();
    const retry = rig({ scenario: { captcha: false, otp: false }, store: first.store, clock: first.clock });
    // The user types the login on the bank page a minute later.
    void retry.clock.sleep(60_000).then(() => retry.host.userNavigate(`${D}/app/home`));
    const summary = await retry.run({ mode: 'retry_failed', parentRunId: failed.runId });
    expect(summary.status).toBe('done');
    expect(retry.events).toContainEqual(expect.objectContaining({ type: 'login_mode', requested: 'auto', used: 'user_types' }));
    expect(retry.events).toContainEqual(expect.objectContaining({ type: 'needs_user', kind: 'login', inApp: false }));
    // Nothing was read from or typed into the login page: before the logged-in URL only native host calls ran
    // (show the page, open the login URL, a native load wait), never a snapshot, fill, click or selector wait.
    const beforeLogin = retry.host.log.slice(0, retry.host.log.findIndex((a) => 'url' in a && a.url === `${D}/app/home`));
    expect(beforeLogin.map((a) => (a.op === 'waitFor' ? `waitFor:${a.kind}` : a.op))).toEqual(['setVisible', 'navigate', 'waitFor:idle']);
    expect(retry.host.log.filter((a) => a.op === 'fill')).toEqual([]);
  });

  it('fails a user_types login after 5 minutes when the user does not log in', async () => {
    const r = rig({ logins: [exampleLogin('login-1', { loginMode: 'user_types' })] });
    const t0 = r.clock.now();
    const summary = await r.run();
    expect(summary.steps[0].errorCode).toBe('login_timeout');
    expect(summary.steps[0].finishedAt! - t0).toBeGreaterThanOrEqual(5 * 60 * 1000);
    expect(r.host.log.filter((a) => a.op === 'snapshot' || a.op === 'fill' || a.op === 'click')).toEqual([]);
  });

  it('never exceeds the adapter cap (HDFC is capped at user_types)', async () => {
    const hdfcLike = { ...exampleAdapter, maxLoginMode: 'user_types' as const };
    const r = rig({ scenario: { captcha: false, otp: false }, adapter: hdfcLike });
    void r.clock.sleep(30_000).then(() => r.host.userNavigate(`${D}/app/home`));
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.events).toContainEqual(expect.objectContaining({ type: 'login_mode', requested: 'auto', used: 'user_types' }));
    expect(r.host.log.filter((a) => a.op === 'fill')).toEqual([]);
  });

  it('keeps the cap through day 6 and uses auto again after the user raises it on day 8', async () => {
    const first = rig({ scenario: { captcha: false, otp: false, landing: '/app/welcome' } });
    await first.run();
    const tPrompt = (await first.store.getLoginPolicy('login-1'))!.lastSecurityPromptAt!;

    first.clock.advance(tPrompt + 6 * DAY - first.clock.now());
    expect((await raiseLoginModeCap(first.store, 'login-1', first.clock.now())).ok).toBe(false);
    const day6 = rig({ scenario: { captcha: false, otp: false }, store: first.store, clock: first.clock });
    void day6.clock.sleep(10_000).then(() => day6.host.userNavigate(`${D}/app/home`));
    await day6.run();
    expect(day6.events).toContainEqual(expect.objectContaining({ type: 'login_mode', used: 'user_types' }));

    first.clock.advance(tPrompt + 8 * DAY - first.clock.now());
    expect(await raiseLoginModeCap(first.store, 'login-1', first.clock.now())).toEqual({ ok: true });
    const day8 = rig({ scenario: { captcha: false, otp: false }, store: first.store, clock: first.clock });
    const s8 = await day8.run();
    expect(s8.status).toBe('done');
    expect(day8.events).toContainEqual(expect.objectContaining({ type: 'login_mode', used: 'auto' }));
  });
});

describe('RefreshEngine: login modes', () => {
  it('autofill fills the credentials and leaves every button to the user', async () => {
    const r = rig({ scenario: { captcha: false, otp: false }, logins: [exampleLogin('login-1', { loginMode: 'autofill' })] });
    void r.clock.sleep(30_000).then(() => r.host.userNavigate(`${D}/app/home`));
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.host.log.filter((a) => a.op === 'fill').map((a) => (a as { selector: string }).selector)).toEqual(['#user', '#pass']);
    expect(r.host.clicks()).not.toContain('#login-btn');
  });

  it('rejected credentials fail the login without a second attempt (lockout risk)', async () => {
    const r = rig({ scenario: { captcha: false, otp: false, password: 'not-the-password' } });
    const summary = await r.run();
    expect(summary.steps[0].errorCode).toBe('login_rejected');
    expect(r.host.clicks().filter((c) => c === '#login-btn')).toHaveLength(1);
  });
});
