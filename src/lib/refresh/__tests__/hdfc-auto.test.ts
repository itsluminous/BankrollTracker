/**
 * HDFC in 'auto' ("Fully automatic"), through the engine, on the SYNTHETIC HDFC
 * pages and a fake host. No browser and no network: blockNetwork() fails any
 * attempt. Passing here does not show the flow works on the real HDFC site.
 *
 * In auto the engine fills the login, taps Login at most once per login step,
 * the app taps Proceed Here, the SMS option and Get OTP, and the OTP from the
 * app's prompt is submitted only when a code is there. Every safety stop of the
 * other modes holds.
 */
import { hdfcAdapter } from '../adapters/hdfc';
import type { RefreshEvent } from '../events';
import { adapterRig, fills } from '../testing/adapter-rig';
import { hdfcHost, hdfcLogin, hdfcPerson, SEL, type HdfcScenario } from '../testing/hdfc-scenario';
import { blockNetwork } from '../testing/network-guard';
import { stepCodes } from '../testing/rig';
import { SENTINEL, type Answer } from '../testing/scenario';
import type { MemoryRefreshStore } from '../storage';
import type { LoginMode, LoginTarget } from '../types';

blockNetwork();

const ALL_DONE = ['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done', 'balance:9012=done'];
const SKIPPED = (code: string) => [
  `login=skipped(${code})`,
  'balance:1234=skipped(login_failed)',
  'fds:1234=skipped(login_failed)',
  'balance:5678=skipped(login_failed)',
  'balance:9012=skipped(login_failed)',
];
const STOPPED = [
  'login=failed(security_prompt)',
  'balance:1234=skipped(security_prompt)',
  'fds:1234=skipped(security_prompt)',
  'balance:5678=skipped(security_prompt)',
  'balance:9012=skipped(security_prompt)',
];
const SIGN_IN_TAPS = [SEL.proceedHere, SEL.sms, SEL.getOtp];
const LOGOUT = [SEL.logout, SEL.logoutConfirm];
const OTP: Answer[] = [{ value: SENTINEL.otp }];

function autoRig(
  o: { scenario?: HdfcScenario; answers?: Answer[]; login?: LoginTarget; store?: MemoryRefreshStore; mode?: LoginMode; person?: boolean } = {},
) {
  const login = o.login ?? hdfcLogin('hdfc-1', { loginMode: o.mode ?? 'auto' });
  const r = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, o.scenario, [login.id]), logins: [login], answers: o.answers, store: o.store });
  // Nobody touches the bank page unless a test says so: in auto the app does it all.
  if (o.person) hdfcPerson(r.clock, r.host, { typesCredentials: true, tapsSignIn: true, typesOtp: true });
  return r;
}

const usedMode = (events: RefreshEvent[]) => events.find((e): e is Extract<RefreshEvent, { type: 'login_mode' }> => e.type === 'login_mode');
const count = (list: string[], sel: string) => list.filter((s) => s === sel).length;

describe('HDFC auto: the whole login by the app', () => {
  it.each(['desktop', 'mobile'] as const)('%s: fills the login, taps Login once, the sign-in steps, submits the OTP from the prompt, reads and logs out', async (layout) => {
    const r = autoRig({ answers: OTP, scenario: { layout } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(usedMode(r.events)).toMatchObject({ requested: 'auto', used: 'auto' });
    expect(fills(r.host)).toEqual([SEL.username, SEL.password, SEL.otp]);
    const clicks = r.host.clicks();
    expect(clicks.slice(0, 5)).toEqual([SEL.login, ...SIGN_IN_TAPS, SEL.otpSubmit]);
    expect(count(clicks, SEL.login)).toBe(1);
    expect(count(clicks, SEL.otpSubmit)).toBe(1);
    expect(clicks.slice(-2)).toEqual(LOGOUT);
    expect(r.prompter.requests.map((q) => q.kind)).toEqual(['otp']);
    expect(r.sink.saves).toHaveLength(3);
  });

  it('missing steps are skipped, and a hand-over page with nothing to tap is waited on (no OTP)', async () => {
    const r = autoRig({ scenario: { proceedHere: false, otp: false, landing: 'dashboard' } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.host.clicks()).toEqual([SEL.login, SEL.accounts, SEL.fdRd, SEL.fixedDeposit, SEL.accounts, ...LOGOUT]);
    expect(r.prompter.requests).toEqual([]);
  });

  it('never clicks the .bb-switch toggle', async () => {
    const r = autoRig({ answers: OTP });
    expect(stepCodes(await r.run())).toEqual(ALL_DONE);
    expect(r.host.clicks().some((s) => /bb-switch/.test(s))).toBe(false);
  });

  it('never lets a credential or the OTP reach events, the store, the sink, the summary or the action log', async () => {
    const r = autoRig({ answers: OTP });
    const summary = await r.run();
    const all = JSON.stringify([r.events, r.store.dump(), r.sink.saves, r.host.log, summary]);
    for (const v of Object.values(SENTINEL)) expect(all).not.toContain(v);
  });
});

describe('HDFC auto: the OTP is submitted only once a code is there', () => {
  it('blank and whitespace answers are never filled or submitted; the real code is, once', async () => {
    const r = autoRig({ answers: [{ value: '' }, { value: '   ' }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(count(fills(r.host), SEL.otp)).toBe(1);
    expect(count(r.host.clicks(), SEL.otpSubmit)).toBe(1);
  });

  it('no code ever comes (blank, then nothing): otp_timeout; the OTP is never filled and Submit never tapped', async () => {
    const r = autoRig({ answers: [{ value: '' }, { never: true }] });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'otp_timeout' });
    expect(fills(r.host)).toEqual([SEL.username, SEL.password]);
    expect(r.host.clicks()).toEqual([SEL.login, ...SIGN_IN_TAPS]);
  });

  it('the person skips the prompt: user_skipped; nothing is submitted', async () => {
    const r = autoRig({ answers: [{ skip: true }] });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'user_skipped' });
    expect(r.host.clicks()).not.toContain(SEL.otpSubmit);
    expect(fills(r.host)).not.toContain(SEL.otp);
  });

  it('a wrong OTP is submitted once only: otp_wrong, no second code is asked for or sent', async () => {
    const r = autoRig({ answers: [{ value: 'WRONG-OTP-A' }, { value: 'WRONG-OTP-B' }] });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'otp_wrong' });
    expect(count(fills(r.host), SEL.otp)).toBe(1);
    expect(count(r.host.clicks(), SEL.otpSubmit)).toBe(1);
    expect(count(r.host.clicks(), SEL.login)).toBe(1);
  });
});

describe('HDFC auto: at most one Login tap per attempt', () => {
  it('a login over two pages: the second page would need a second Login tap, so the step ends before the password is filled', async () => {
    const r = autoRig({ scenario: { splitLogin: true } });
    const summary = await r.run();
    // Not a bank refusal: the login is not blocked, and a retry tries it again (one Login tap again).
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'layout_changed' });
    expect(count(r.host.clicks(), SEL.login)).toBe(1);
    expect(fills(r.host)).toEqual([SEL.username]);
    const retry = await r.run({ mode: 'retry_failed', parentRunId: summary.runId });
    expect(retry.steps[0]).toMatchObject({ kind: 'login', status: 'failed', errorCode: 'layout_changed' });
    expect(count(r.host.clicks(), SEL.login)).toBe(2);
    expect(fills(r.host)).toEqual([SEL.username, SEL.username]);
  });

  it('autofill on the same two pages never taps Login at all and ends as login_timeout (the cap is for auto only)', async () => {
    const r = autoRig({ mode: 'autofill', scenario: { splitLogin: true } });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'login_timeout' });
    expect(r.host.clicks()).not.toContain(SEL.login);
  });
});

describe('HDFC auto: a refused login', () => {
  it('a wrong password: login_rejected after one Login tap, and neither a retry nor a full refresh submits it again', async () => {
    const r = autoRig({ scenario: { password: 'WRONG-PASSWORD' }, answers: [...OTP, ...OTP] });
    const first = await r.run();
    expect(first.steps[0]).toMatchObject({ kind: 'login', status: 'failed', errorCode: 'login_rejected' });
    expect(fills(r.host)).toEqual([SEL.username, SEL.password]);
    expect(r.host.clicks()).toEqual([SEL.login]);

    const retry = await r.run({ mode: 'retry_failed', parentRunId: first.runId });
    expect(retry.steps[0]).toMatchObject({ kind: 'login', status: 'skipped', errorCode: 'login_blocked' });
    const full = await r.run({ mode: 'full' });
    expect(stepCodes(full)).toEqual(SKIPPED('login_blocked'));
    expect(fills(r.host)).toEqual([SEL.username, SEL.password]);
    expect(r.host.clicks()).toEqual([SEL.login]);
  });

  it('a session already open at login is session_open; nothing is read, filled or clicked', async () => {
    for (const sessionOpen of [true, 'late'] as const) {
      const r = autoRig({ scenario: { sessionOpen } });
      const summary = await r.run();
      expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'session_open' });
      expect(fills(r.host)).toEqual([]);
      expect(r.host.clicks()).toEqual([]);
      expect(r.sink.saves).toEqual([]);
    }
  });
});

describe('HDFC auto: the security prompt', () => {
  const MODAL =
    '<div role="dialog" aria-modal="true" class="bb-modal"><h2>Please reset your password!</h2><p>For your security, please reset your password.</p><button type="button" data-role="modal-close">Close</button><button type="button" data-role="reset-password">Reset Password</button></div>';

  it('the reset-password modal over the login page before anything is filled: nothing filled or tapped, the login is capped', async () => {
    const r = autoRig({ answers: OTP });
    let shown = false;
    r.host.onSnapshot = () => {
      if (!shown) {
        shown = true;
        r.host.pageOverlay(MODAL);
      }
    };
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(STOPPED);
    expect(fills(r.host)).toEqual([]);
    expect(r.host.clicks()).toEqual([]);
    expect((await r.store.getLoginPolicy('hdfc-1'))?.modeCap).toBe('user_types');
  });

  it('the modal drawn into the login page after the password is filled: Login is never tapped, the run stops and the login is capped', async () => {
    const r = autoRig({ answers: OTP });
    const fill = r.host.fill.bind(r.host);
    r.host.fill = async (selector, value, guard, signal) => {
      await fill(selector, value, guard, signal);
      if (selector === SEL.password) r.host.pageOverlay(MODAL);
    };
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(STOPPED);
    expect(fills(r.host)).toEqual([SEL.username, SEL.password]);
    expect(r.host.clicks()).toEqual([]);
    expect((await r.store.getLoginPolicy('hdfc-1'))?.modeCap).toBe('user_types');
  });

  it('the reset-password modal after the OTP stops everything; nothing on it is clicked; the login is capped; the next run is user_types', async () => {
    const first = autoRig({ answers: OTP, scenario: { landing: 'reset-modal' } });
    const summary = await first.run();
    expect(stepCodes(summary)).toEqual(STOPPED);
    expect(first.host.clicks()).toEqual([SEL.login, ...SIGN_IN_TAPS, SEL.otpSubmit]);
    expect(first.events).toContainEqual(expect.objectContaining({ type: 'login_mode_lowered', to: 'user_types' }));
    const policy = await first.store.getLoginPolicy('hdfc-1');
    expect(policy).toMatchObject({ modeCap: 'user_types' });
    expect(policy!.raiseBlockedUntil! - first.clock.now()).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
    expect(first.sink.saves).toEqual([]);

    // The person types the next login: the app fills and taps nothing before the dashboard.
    const second = autoRig({ store: first.store, person: true });
    const next = await second.run();
    expect(usedMode(second.events)).toMatchObject({ requested: 'auto', used: 'user_types' });
    expect(fills(second.host)).toEqual([]);
    expect(second.host.clicks()).not.toContain(SEL.login);
    expect(second.host.clicks()).not.toContain(SEL.otpSubmit);
    expect(second.prompter.requests).toEqual([]);
    expect(stepCodes(next)).toEqual(ALL_DONE);
  });

  it('the update-password page right after Login, a security warning, or the modal over Accounts or FDs stops the same way', async () => {
    const cases: Array<[HdfcScenario, string[]]> = [
      [{ updatePassword: true }, [SEL.login]],
      [{ landing: 'security-alert' }, [SEL.login, ...SIGN_IN_TAPS, SEL.otpSubmit]],
      [{ accounts: 'reset-modal' }, [SEL.login, ...SIGN_IN_TAPS, SEL.otpSubmit, SEL.doItLater, SEL.accounts]],
      [{ fds: 'reset-modal' }, [SEL.login, ...SIGN_IN_TAPS, SEL.otpSubmit, SEL.doItLater, SEL.accounts, SEL.fdRd, SEL.fixedDeposit]],
    ];
    for (const [scenario, clicks] of cases) {
      const r = autoRig({ answers: OTP, scenario });
      const summary = await r.run();
      expect(summary.steps.some((s) => s.errorCode === 'security_prompt' && s.status === 'failed')).toBe(true);
      expect(r.host.clicks()).toEqual(clicks);
      expect(r.events).toContainEqual(expect.objectContaining({ type: 'login_mode_lowered', to: 'user_types' }));
      expect((await r.store.getLoginPolicy('hdfc-1'))?.modeCap).toBe('user_types');
    }
  });

  it('a dialog that is not Do It Later stops the reads; nothing on or under it is clicked, and no logout under it', async () => {
    const r = autoRig({ answers: OTP, scenario: { landing: 'other-dialog' } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=done',
      'balance:1234=failed(layout_changed)',
      'fds:1234=failed(layout_changed)',
      'balance:5678=failed(layout_changed)',
      'balance:9012=failed(layout_changed)',
    ]);
    expect(r.host.clicks()).toEqual([SEL.login, ...SIGN_IN_TAPS, SEL.otpSubmit]);
  });
});
