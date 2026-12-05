/**
 * HDFC through the engine, end to end, on the SYNTHETIC HDFC pages and a fake
 * host. No browser and no network: blockNetwork() fails any attempt. Passing
 * here does not show the adapter works on the real HDFC site.
 */
import { hdfcAdapter } from '../adapters/hdfc';
import type { RefreshEvent } from '../events';
import { adapterRig, fills } from '../testing/adapter-rig';
import { HDFC, hdfcHost, hdfcLogin, hdfcPerson, SEL, type HdfcScenario } from '../testing/hdfc-scenario';
import { blockNetwork } from '../testing/network-guard';
import { stepCodes } from '../testing/rig';
import { SENTINEL, type Answer } from '../testing/scenario';
import type { MemoryRefreshStore } from '../storage';
import type { LoginMode, LoginTarget } from '../types';

blockNetwork();

const FDS = [
  { principal: 50000, maturityDate: '2027-03-15' },
  { principal: 100000, maturityDate: '2027-12-01' },
];
const ALL_DONE = ['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done', 'balance:9012=done'];
const LOGOUT = [SEL.logout, SEL.logoutConfirm];
const SIGN_IN_TAPS = [SEL.proceedHere, SEL.sms, SEL.getOtp];

function hdfcRig(
  mode: LoginMode,
  o: { scenario?: HdfcScenario; answers?: Answer[]; login?: LoginTarget; store?: MemoryRefreshStore; person?: false | { typesCredentials: boolean; tapsSignIn: boolean; typesOtp: boolean } } = {},
) {
  const login = o.login ?? hdfcLogin('hdfc-1', { loginMode: mode });
  const r = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, o.scenario, [login.id]), logins: [login], answers: o.answers, store: o.store });
  const typesItAll = mode === 'user_types';
  if (o.person !== false) hdfcPerson(r.clock, r.host, o.person ?? { typesCredentials: typesItAll, tapsSignIn: typesItAll, typesOtp: typesItAll });
  return r;
}

const actions = (events: RefreshEvent[]) =>
  events.filter((e): e is Extract<RefreshEvent, { type: 'action' }> => e.type === 'action').map((e) => e.description);
const usedMode = (events: RefreshEvent[]) => events.find((e): e is Extract<RefreshEvent, { type: 'login_mode' }> => e.type === 'login_mode');
const SAVES = (runId: string) => [
  { runId, bankLoginId: 'hdfc-1', accountId: 'hdfc-1-acc-1234', balance: 123456.78, fds: FDS },
  { runId, bankLoginId: 'hdfc-1', accountId: 'hdfc-1-acc-5678', balance: 2500.5, fds: undefined },
  { runId, bankLoginId: 'hdfc-1', accountId: 'hdfc-1-acc-9012', balance: 7500.25, fds: undefined },
];

describe('HDFC end to end: user_types (the default)', () => {
  it('desktop: the person does the whole sign-in; the app fills and clicks nothing until the dashboard, then reads and logs out', async () => {
    const r = hdfcRig('user_types');
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.sink.saves).toEqual(SAVES(summary.runId));
    expect(fills(r.host)).toEqual([]);
    expect(r.prompter.requests).toEqual([]);
    expect(r.host.clicks()).toEqual([SEL.doItLater, SEL.accounts, SEL.fdRd, SEL.fixedDeposit, SEL.accounts, ...LOGOUT]);
    // Nothing was read off a page before the URL said logged in.
    const firstSnap = r.host.log.find((a) => a.op === 'snapshot') as { url: string };
    expect(firstSnap.url).toMatch(`${HDFC}/retail-app/dashboard`);
    expect(actions(r.events)).toContain('Wait for Fixed Deposits');
  });

  it('mobile: the same through the tab bar and the side menu', async () => {
    const r = hdfcRig('user_types', { scenario: { layout: 'mobile' } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.sink.saves).toEqual(SAVES(summary.runId));
    expect(fills(r.host)).toEqual([]);
    expect(r.host.clicks()).toEqual([SEL.doItLater, SEL.accounts, SEL.mobileMenu, SEL.fdRd, SEL.fixedDeposit, SEL.accounts, ...LOGOUT]);
  });

  it('a "Proceed Here" on the dashboard is left to the person in user_types', async () => {
    const r = hdfcRig('user_types', { scenario: { landing: 'proceed-dialog' } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.host.clicks()).not.toContain(SEL.proceedHere);
  });

  it('the person never finishes the sign-in: login_timeout after the 5-minute window; nothing filled, clicked or read', async () => {
    const r = hdfcRig('user_types', { person: false });
    const t0 = r.clock.now();
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=failed(login_timeout)',
      'balance:1234=skipped(login_failed)',
      'fds:1234=skipped(login_failed)',
      'balance:5678=skipped(login_failed)',
      'balance:9012=skipped(login_failed)',
    ]);
    expect(summary.steps[0].finishedAt! - t0).toBeLessThan(5 * 60 * 1000 + 60_000);
    expect(fills(r.host)).toEqual([]);
    expect(r.host.clicks()).toEqual([]);
    expect(r.host.log.some((a) => a.op === 'snapshot')).toBe(false);
  });
});

describe('HDFC end to end: autofill', () => {
  const autofillAnswers: Answer[] = [{ value: SENTINEL.otp }];

  it('the app fills Customer ID and password, the person taps Login, the app taps Proceed Here, SMS and Get OTP, fills the OTP, the person taps Submit', async () => {
    const r = hdfcRig('autofill', { answers: autofillAnswers });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.sink.saves).toEqual(SAVES(summary.runId));
    expect(fills(r.host)).toEqual([SEL.username, SEL.password, SEL.otp]);
    expect(r.host.clicks()).toEqual([...SIGN_IN_TAPS, SEL.doItLater, SEL.accounts, SEL.fdRd, SEL.fixedDeposit, SEL.accounts, ...LOGOUT]);
    expect(r.host.clicks()).not.toContain(SEL.login);
    expect(r.host.clicks()).not.toContain(SEL.otpSubmit);
    expect(r.prompter.requests.map((q) => q.kind)).toEqual(['otp']);
  });

  it('a login set to auto runs as autofill: the app never taps Login', async () => {
    const r = hdfcRig('auto', { answers: autofillAnswers, person: { typesCredentials: false, tapsSignIn: false, typesOtp: false } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(usedMode(r.events)).toMatchObject({ requested: 'auto', used: 'autofill' });
    expect(r.host.clicks()).not.toContain(SEL.login);
    expect(r.host.clicks()).not.toContain(SEL.otpSubmit);
  });

  it('missing steps are skipped: no Proceed Here, only one SMS option, no Do It Later', async () => {
    const r = hdfcRig('autofill', { answers: autofillAnswers, scenario: { proceedHere: false, oneSms: true, landing: 'dashboard' } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.host.clicks()).toEqual([SEL.getOtp, SEL.accounts, SEL.fdRd, SEL.fixedDeposit, SEL.accounts, ...LOGOUT]);
  });

  it('no OTP at all: the app waits on select-context, then reads', async () => {
    const r = hdfcRig('autofill', { scenario: { proceedHere: false, otp: false } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.prompter.requests).toEqual([]);
  });

  it('two Do It Later popups are dismissed one after the other', async () => {
    const r = hdfcRig('autofill', { answers: autofillAnswers, scenario: { landing: 'two-popups' } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.host.clicks().filter((s) => s === SEL.doItLater)).toHaveLength(2);
  });

  it('a wrong password is login_rejected and nothing is filled again', async () => {
    const r = hdfcRig('autofill', { scenario: { password: 'WRONG-PASSWORD' } });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'login_rejected' });
    expect(fills(r.host)).toEqual([SEL.username, SEL.password]);
    expect(r.host.clicks()).toEqual([]);
  });

  it('a wrong OTP is otp_wrong after one fill', async () => {
    const r = hdfcRig('autofill', { answers: [{ value: 'WRONG-OTP-A' }, { value: 'WRONG-OTP-B' }] });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'otp_wrong' });
    expect(fills(r.host).filter((s) => s === SEL.otp)).toHaveLength(1);
  });

  it('the person never taps Login: login_timeout, and only the two credential fields were filled', async () => {
    const r = hdfcRig('autofill', { person: false });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'login_timeout' });
    expect(fills(r.host)).toEqual([SEL.username, SEL.password]);
    expect(r.host.clicks()).toEqual([]);
  });
});

describe('HDFC end to end: the security prompt', () => {
  it.each<LoginMode>(['user_types', 'autofill'])('%s: the reset-password modal stops everything, nothing on it is clicked, the login is capped to user_types', async (mode) => {
    const r = hdfcRig(mode, { answers: [{ value: SENTINEL.otp }], scenario: { landing: 'reset-modal' } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=failed(security_prompt)',
      'balance:1234=skipped(security_prompt)',
      'fds:1234=skipped(security_prompt)',
      'balance:5678=skipped(security_prompt)',
      'balance:9012=skipped(security_prompt)',
    ]);
    expect(r.host.clicks()).toEqual(mode === 'autofill' ? SIGN_IN_TAPS : []);
    expect(r.events).toContainEqual(expect.objectContaining({ type: 'login_mode_lowered', to: 'user_types' }));
    const policy = await r.store.getLoginPolicy('hdfc-1');
    expect(policy).toMatchObject({ modeCap: 'user_types' });
    expect(policy!.raiseBlockedUntil! - r.clock.now()).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
    expect(r.sink.saves).toEqual([]);
    expect(r.store.dump()).not.toMatch(/password|<html|<form/i);
  });

  it('after autofill hit the modal, the next run is user_types: the app fills nothing', async () => {
    const first = hdfcRig('autofill', { answers: [{ value: SENTINEL.otp }], scenario: { landing: 'reset-modal' } });
    await first.run();
    const second = hdfcRig('autofill', { store: first.store, person: { typesCredentials: true, tapsSignIn: true, typesOtp: true } });
    const summary = await second.run();
    expect(usedMode(second.events)).toMatchObject({ requested: 'autofill', used: 'user_types' });
    expect(fills(second.host)).toEqual([]);
    expect(stepCodes(summary)).toEqual(ALL_DONE);
  });

  it('a security warning, the update-password page, or the modal over Accounts or the FD page stops the run the same way', async () => {
    for (const scenario of [{ landing: 'security-alert' }, { updatePassword: true }, { accounts: 'reset-modal' }, { fds: 'reset-modal' }] as HdfcScenario[]) {
      const r = hdfcRig('user_types', { scenario });
      const summary = await r.run();
      expect(summary.steps.some((s) => s.errorCode === 'security_prompt' && s.status === 'failed')).toBe(true);
      expect(r.host.clicks().filter((s) => LOGOUT.includes(s))).toEqual([]);
      expect(r.events).toContainEqual(expect.objectContaining({ type: 'login_mode_lowered', to: 'user_types' }));
    }
  });
});

describe('HDFC end to end: reads', () => {
  it('a slow FD list is waited for in bounded steps, then read', async () => {
    const r = hdfcRig('user_types', { scenario: { fdLoadMs: 40_000 } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(actions(r.events).filter((a) => a === 'Wait for Fixed Deposits').length).toBeGreaterThanOrEqual(2);
    expect(r.sink.saves[0].fds).toEqual(FDS);
  });

  it('an FD list that never loads fails the FD step; the balances are still saved and no empty FD list is', async () => {
    const r = hdfcRig('user_types', { scenario: { fdLoadMs: null } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=failed(layout_changed)', 'balance:5678=done', 'balance:9012=done']);
    expect(r.sink.saves[0]).toMatchObject({ accountId: 'hdfc-1-acc-1234', balance: 123456.78, fds: undefined });
  });

  it('an unreadable FD card fails the FD step; the bank\'s own "no deposits" line saves an empty list', async () => {
    const bad = hdfcRig('user_types', { scenario: { fds: 'unreadable', fdLoadMs: 0 } });
    expect(stepCodes(await bad.run())).toContain('fds:1234=failed(layout_changed)');
    expect(bad.sink.saves[0].fds).toBeUndefined();
    const empty = hdfcRig('user_types', { scenario: { fds: 'empty', fdLoadMs: 0 } });
    expect(stepCodes(await empty.run())).toEqual(ALL_DONE);
    expect(empty.sink.saves[0].fds).toEqual([]);
  });

  it('Fixed Deposit opening a new tab: the bank tab is followed', async () => {
    const r = hdfcRig('user_types', { scenario: { fdNewTab: true } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(actions(r.events)).toContain('Switch to the new bank tab');
    expect(r.sink.saves[0].fds).toEqual(FDS);
  });

  it('one account only, the single-account view', async () => {
    const login = hdfcLogin('hdfc-1', { accounts: [{ id: 'hdfc-1-acc-1234', kind: 'savings', last4: '1234', hasFds: true }] });
    const r = hdfcRig('user_types', { login, scenario: { accounts: 'single' } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done']);
    expect(r.sink.saves[0]).toMatchObject({ balance: 123456.78, fds: FDS });
  });

  it('no account with FDs reads balances only; two marked as having FDs fail as fd_owner_ambiguous', async () => {
    const none = hdfcLogin('hdfc-1', { accounts: hdfcLogin().accounts.map((a) => ({ ...a, hasFds: false })) });
    const r1 = hdfcRig('user_types', { login: none });
    expect(stepCodes(await r1.run())).toEqual(['login=done', 'balance:1234=done', 'balance:5678=done', 'balance:9012=done']);
    expect(r1.host.clicks()).not.toContain(SEL.fixedDeposit);
    const two = hdfcLogin('hdfc-1', { accounts: hdfcLogin().accounts.map((a) => ({ ...a, hasFds: a.kind === 'savings' })) });
    const r2 = hdfcRig('user_types', { login: two });
    expect(stepCodes(await r2.run())).toEqual([
      'login=done',
      'balance:1234=done',
      'fds:1234=failed(fd_owner_ambiguous)',
      'balance:5678=done',
      'fds:5678=failed(fd_owner_ambiguous)',
      'balance:9012=done',
    ]);
  });

  it('an account the page does not show is account_not_found', async () => {
    const login = hdfcLogin('hdfc-1', { accounts: [{ id: 'x', kind: 'savings', last4: '4444', hasFds: false }] });
    const r = hdfcRig('user_types', { login });
    expect(stepCodes(await r.run())).toEqual(['login=done', 'balance:4444=failed(account_not_found)']);
  });

  it('an Accounts page without its tiles is layout_changed; the FD step still runs', async () => {
    const r = hdfcRig('user_types', { scenario: { accounts: 'no-tiles' } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=done',
      'balance:1234=failed(layout_changed)',
      'fds:1234=done',
      'balance:5678=failed(layout_changed)',
      'balance:9012=failed(layout_changed)',
    ]);
    expect(r.sink.saves).toEqual([{ runId: summary.runId, bankLoginId: 'hdfc-1', accountId: 'hdfc-1-acc-1234', balance: undefined, fds: FDS }]);
  });

  it('a dialog that is not Do It Later stops the reads; nothing on or under it is clicked, and no logout under it', async () => {
    const r = hdfcRig('user_types', { scenario: { landing: 'other-dialog' } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=done',
      'balance:1234=failed(layout_changed)',
      'fds:1234=failed(layout_changed)',
      'balance:5678=failed(layout_changed)',
      'balance:9012=failed(layout_changed)',
    ]);
    expect(r.host.clicks()).toEqual([]);
  });

  it('never clicks the .bb-switch toggle, in any run above', async () => {
    for (const mode of ['user_types', 'autofill'] as LoginMode[]) {
      for (const layout of ['desktop', 'mobile'] as const) {
        const r = hdfcRig(mode, { answers: [{ value: SENTINEL.otp }], scenario: { layout } });
        expect(stepCodes(await r.run())).toEqual(ALL_DONE);
        expect(r.host.clicks().some((s) => /bb-switch/.test(s))).toBe(false);
      }
    }
  });

  it('never lets a credential, the OTP, page text or a full account number reach events, the store, the sink, the summary or the action log', async () => {
    const r = hdfcRig('autofill', { answers: [{ value: SENTINEL.otp }] });
    const summary = await r.run();
    const all = JSON.stringify([r.events, r.store.dump(), r.sink.saves, r.host.log, summary]);
    for (const v of Object.values(SENTINEL)) expect(all).not.toContain(v);
    expect(JSON.stringify([r.events, r.store.dump()])).not.toMatch(/<html|<form|Matures on|1,23,456|\*\*\d{4}/i);
  });
});

describe('HDFC end to end: review round 1 (code-review.md)', () => {
  it('R-SPA: a single-page app; the SMS radio click shows no change, popups replace each other in place: both still work', async () => {
    const r = hdfcRig('autofill', { answers: [{ value: SENTINEL.otp }], scenario: { spa: true, landing: 'two-popups' } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.host.clicks().filter((s) => s === SEL.sms)).toHaveLength(1);
    expect(r.host.clicks().filter((s) => s === SEL.doItLater)).toHaveLength(2);
  });

  it('R-SESSION: a session already open at login is session_open; nothing is read, filled or clicked', async () => {
    for (const mode of ['user_types', 'autofill'] as LoginMode[]) {
      const r = hdfcRig(mode, { scenario: { sessionOpen: true } });
      const summary = await r.run();
      expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'session_open' });
      expect(r.host.log.some((a) => a.op === 'snapshot')).toBe(false);
      expect(fills(r.host)).toEqual([]);
      expect(r.host.clicks()).toEqual([]);
      expect(r.sink.saves).toEqual([]);
    }
  });

  it('R-TWO: two HDFC logins in one run: each logs in, reads and logs out on its own', async () => {
    const a = hdfcLogin('hdfc-1');
    const b = hdfcLogin('hdfc-2');
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, {}, ['hdfc-1', 'hdfc-2']), logins: [a, b] });
    hdfcPerson(r.clock, r.host, { typesCredentials: true, tapsSignIn: true, typesOtp: true });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([...ALL_DONE, ...ALL_DONE]);
    expect(r.host.clicks().filter((s) => s === SEL.logoutConfirm)).toHaveLength(2);
  });

  it('R-FDTIME: an FD list that never loads fails within the 5-minute window', async () => {
    const r = hdfcRig('user_types', { scenario: { fdLoadMs: null } });
    const summary = await r.run();
    const fd = summary.steps.find((s) => s.kind === 'fds')!;
    expect(fd.errorCode).toBe('layout_changed');
    expect(fd.finishedAt! - fd.startedAt!).toBeLessThan(5 * 60 * 1000);
  });
});

describe('HDFC end to end: review round 2 (code-review.md)', () => {
  it.each<LoginMode>(['user_types', 'autofill'])('R2-SESSION (%s): a session open behind a late client-side redirect is session_open; nothing is filled, clicked or saved', async (mode) => {
    const r = hdfcRig(mode, { scenario: { sessionOpen: 'late' }, person: false });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'session_open' });
    expect(fills(r.host)).toEqual([]);
    expect(r.host.clicks()).toEqual([]);
    expect(r.sink.saves).toEqual([]);
  });
});

describe('HDFC end to end: review round 3 (code-review.md)', () => {
  it('R3-FDS: when the page shows none of this login\'s accounts, its FDs are not saved under it', async () => {
    const login = hdfcLogin('hdfc-1', { accounts: [{ id: 'x', kind: 'savings', last4: '4444', hasFds: true }] });
    const r = hdfcRig('user_types', { login });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:4444=failed(account_not_found)', 'fds:4444=failed(account_not_found)']);
    expect(r.sink.saves).toEqual([]);
  });
});
