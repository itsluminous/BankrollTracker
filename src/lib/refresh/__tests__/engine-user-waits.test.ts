import { blockNetwork } from '../testing/network-guard';
import { rig, stepCodes } from '../testing/rig';
import { exampleLogin, SENTINEL } from '../testing/scenario';

blockNetwork();

const D = 'https://bank.example';
const FIVE_MIN = 5 * 60 * 1000;
const submits = (clicks: string[], sel: string) => clicks.filter((c) => c === sel).length;

describe('RefreshEngine: OTP and CAPTCHA', () => {
  it('fails the step after 5 minutes without an OTP and moves on to the next bank', async () => {
    const r = rig({
      scenario: { captcha: false },
      logins: [exampleLogin('login-1'), exampleLogin('login-2')],
      answers: [{ never: true }, { value: SENTINEL.otp }],
    });
    const t0 = r.clock.now();
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=failed(otp_timeout)',
      'balance:1234=skipped(login_failed)',
      'fds:1234=skipped(login_failed)',
      'balance:5678=skipped(login_failed)',
      'login=done',
      'balance:1234=done',
      'fds:1234=done',
      'balance:5678=done',
    ]);
    expect(summary.status).toBe('partial');
    const firstLogin = summary.steps[0];
    expect(firstLogin.finishedAt! - t0).toBeGreaterThanOrEqual(FIVE_MIN);
    expect(firstLogin.finishedAt! - t0).toBeLessThan(FIVE_MIN + 60_000);
    expect(r.events).toContainEqual(expect.objectContaining({ type: 'needs_user_cleared', outcome: 'timeout' }));
    expect(submits(r.host.clicks(), '#otp-submit')).toBe(1); // only the second bank's
  });

  it('asks again after a wrong CAPTCHA within the same window, up to 3 tries', async () => {
    const r = rig({ answers: [{ value: 'AAAA' }, { value: 'BBBB' }, { value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    const captchas = r.prompter.requests.filter((q) => q.kind === 'captcha');
    expect(captchas.map((q) => q.attempt)).toEqual([1, 2, 3]);
    expect(new Set(captchas.map((q) => q.deadline)).size).toBe(1);
    expect(captchas.every((q) => q.maxAttempts === 3 && q.image?.mime === 'image/png')).toBe(true);
    expect(submits(r.host.clicks(), '#captcha-submit')).toBe(3);
  });

  it('fails as captcha_wrong after the third wrong CAPTCHA', async () => {
    const r = rig({ answers: [{ value: 'AAAA' }, { value: 'BBBB' }, { value: 'CCCC' }, { value: 'DDDD' }] });
    const summary = await r.run();
    expect(summary.steps[0].errorCode).toBe('captcha_wrong');
    expect(r.prompter.requests).toHaveLength(3);
    expect(submits(r.host.clicks(), '#captcha-submit')).toBe(3);
  });

  it('shares one 5-minute window across CAPTCHA tries', async () => {
    const r = rig({ answers: [{ value: 'AAAA', afterMs: 4 * 60 * 1000 }, { never: true }] });
    const t0 = r.clock.now();
    const summary = await r.run();
    expect(summary.steps[0].errorCode).toBe('captcha_timeout');
    expect(summary.steps[0].finishedAt! - t0).toBeLessThan(FIVE_MIN + 60_000);
  });

  it('handles a CAPTCHA inside the mobile login form with the same retry rule', async () => {
    const r = rig({ scenario: { layout: 'mobile' }, answers: [{ value: 'AAAA' }, { value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.prompter.requests.map((q) => `${q.kind}#${q.attempt}`)).toEqual(['captcha#1', 'captcha#2', 'otp#1']);
    expect(submits(r.host.clicks(), 'button.m-submit')).toBe(2); // credentials re-filled only after the wrong-CAPTCHA notice
  });

  it('fails a wrong OTP at once and never re-submits it', async () => {
    const r = rig({ answers: [{ value: SENTINEL.captcha }, { value: '000000' }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(summary.steps[0].errorCode).toBe('otp_wrong');
    expect(r.prompter.requests.filter((q) => q.kind === 'otp')).toHaveLength(1);
    expect(submits(r.host.clicks(), '#otp-submit')).toBe(1);
  });

  it('clicks nothing when the user enters the OTP on the bank page instead', async () => {
    const r = rig({ scenario: { captcha: false }, answers: [{ never: true }] });
    // The user types the OTP into the bank page and taps Submit there.
    void r.clock.sleep(20_000).then(() => r.host.userNavigate(`${D}/app/home`));
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(submits(r.host.clicks(), '#otp-submit')).toBe(0);
    expect(r.host.log.some((a) => a.op === 'fill' && a.selector === '#otp')).toBe(false);
    expect(r.events).toContainEqual(expect.objectContaining({ type: 'needs_user_cleared', outcome: 'page_moved_on' }));
  });

  it('does not type or submit when the page moved on just as the app got the OTP (accidental Enter)', async () => {
    const r = rig({ scenario: { captcha: false }, answers: [{ value: SENTINEL.otp, onPage: () => r.host.userNavigate(`${D}/app/home`) }] });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.host.log.some((a) => a.op === 'fill' && a.selector === '#otp')).toBe(false);
    expect(submits(r.host.clicks(), '#otp-submit')).toBe(0);
  });

  it('never submits the same CAPTCHA value twice, and ignores blank answers', async () => {
    const r = rig({ answers: [{ value: 'AAAA' }, { value: 'AAAA' }, { value: '   ' }, { value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(submits(r.host.clicks(), '#captcha-submit')).toBe(2);
    expect(r.prompter.requests.filter((q) => q.kind === 'captcha').map((q) => q.attempt)).toEqual([1, 2, 2, 2]);
  });

  it('does not click a disabled submit button', async () => {
    const r = rig({ scenario: { captcha: false, redirects: { [`${D}/login/otp`]: `${D}/login/otp?d=1` } }, answers: [{ value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(summary.steps[0].errorCode).toBe('layout_changed');
    expect(submits(r.host.clicks(), '#otp-submit')).toBe(0);
  });

  it('skips the step when the user dismisses the prompt', async () => {
    const r = rig({ answers: [{ skip: true }] });
    const summary = await r.run();
    expect(summary.steps[0].errorCode).toBe('user_skipped');
    expect(summary.status).toBe('partial');
  });

  it('reports the countdown deadline and the prompt state to the UI', async () => {
    const r = rig({ scenario: { captcha: false }, answers: [{ value: SENTINEL.otp }] });
    const t0 = r.clock.now();
    await r.run();
    const ask = r.events.find((e) => e.type === 'needs_user');
    expect(ask).toMatchObject({ kind: 'otp', inApp: true, attempt: 1, maxAttempts: 1 });
    expect(ask && 'deadline' in ask && ask.deadline - t0).toBeLessThanOrEqual(FIVE_MIN);
    expect(r.events.filter((e) => e.type === 'step_changed').map((e) => (e as { step: { status: string } }).step.status).slice(0, 3)).toEqual([
      'running',
      'needs_user',
      'running',
    ]);
  });
});
