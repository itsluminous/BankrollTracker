/**
 * PNB through the engine, end to end, on the SYNTHETIC PNB pages and a fake
 * host. No browser and no network: blockNetwork() fails any attempt. Passing
 * here does not show the adapter works on the real PNB site.
 */
import { pnbAdapter } from '../adapters/pnb';
import type { RefreshEvent } from '../events';
import { adapterRig, fills } from '../testing/adapter-rig';
import { blockNetwork } from '../testing/network-guard';
import { PNB, pnbHost, pnbLogin, pnbPerson, SEL, type PnbScenario } from '../testing/pnb-scenario';
import { stepCodes } from '../testing/rig';
import { SENTINEL, type Answer } from '../testing/scenario';
import type { LoginTarget } from '../types';

blockNetwork();

const FDS = [
  { principal: 50000, maturityDate: '2027-03-15' },
  { principal: 100000, maturityDate: '2027-12-01' },
];

function pnbRig(o: { scenario?: PnbScenario; answers?: Answer[]; login?: LoginTarget } = {}) {
  const login = o.login ?? pnbLogin();
  return adapterRig({ adapter: pnbAdapter, host: (c) => pnbHost(c, o.scenario, [login.id]), logins: [login], answers: o.answers });
}

const actions = (events: RefreshEvent[]) =>
  events.filter((e): e is Extract<RefreshEvent, { type: 'action' }> => e.type === 'action').map((e) => e.description);

const ALL_DONE = ['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done'];

describe('PNB end to end: full refresh', () => {
  it('desktop: User ID, then (test device) a new tab, password and CAPTCHA, OTP, popup, menu, summary and both FD detail pages', async () => {
    const r = pnbRig({ scenario: { newTabDelayMs: 1500 }, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.sink.saves).toEqual([
      { runId: summary.runId, bankLoginId: 'pnb-1', accountId: 'pnb-1-acc-1234', balance: 123456.78, fds: FDS },
      { runId: summary.runId, bankLoginId: 'pnb-1', accountId: 'pnb-1-acc-5678', balance: -2500, fds: undefined },
    ]);
    expect(fills(r.host)).toEqual([SEL.userId, SEL.password, SEL.captcha, SEL.otp]);
    expect(r.host.clicks()).toEqual([
      SEL.userIdSubmit,
      SEL.loginSubmit,
      SEL.otpSubmit,
      SEL.popupOk,
      SEL.manageAccounts,
      SEL.summaryItem,
      SEL.fdLink(1),
      SEL.back,
      SEL.fdLink(3),
      SEL.back,
      SEL.logout,
    ]);
    expect(r.prompter.requests.map((q) => q.kind)).toEqual(['captcha', 'otp']);
    expect(actions(r.events)).toContain('Switch to the new bank tab');
    expect(r.host.log.filter((a) => a.op === 'focusWindow')).toHaveLength(1);
  });

  it('mobile: the same flow through the mobile menu button', async () => {
    const r = pnbRig({ scenario: { layout: 'mobile' }, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.sink.saves[0]).toMatchObject({ accountId: 'pnb-1-acc-1234', balance: 123456.78, fds: FDS });
    expect(r.sink.saves[1]).toMatchObject({ accountId: 'pnb-1-acc-5678', balance: -2500 });
    expect(r.host.clicks()).toEqual([
      SEL.userIdSubmit,
      SEL.loginSubmit,
      SEL.otpSubmit,
      SEL.popupOk,
      SEL.mobileMenu,
      SEL.summaryItem,
      SEL.fdLink(2),
      SEL.back,
      SEL.fdLink(3),
      SEL.back,
      SEL.logout,
    ]);
  });

  it('the flow PNB.py recorded: no OTP page and no popup', async () => {
    const r = pnbRig({ scenario: { otp: false, popup: false }, answers: [{ value: SENTINEL.captcha }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.prompter.requests.map((q) => q.kind)).toEqual(['captcha']);
    expect(r.host.clicks()).not.toContain(SEL.popupOk);
  });

  it('a login with no FD accounts reads balances only', async () => {
    const login = pnbLogin('pnb-1', {
      accounts: [
        { id: 'a-1234', kind: 'savings', last4: '1234', hasFds: false },
        { id: 'a-5678', kind: 'current', last4: '5678', hasFds: false },
      ],
    });
    const r = pnbRig({ login, scenario: { summary: 'summary-no-fds', otp: false }, answers: [{ value: SENTINEL.captcha }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'balance:5678=done']);
    expect(r.sink.saves.map((s) => [s.accountId, s.balance, s.fds])).toEqual([
      ['a-1234', 123456.78, undefined],
      ['a-5678', -2500, undefined],
    ]);
  });

  it('an account marked as having FDs whose bank shows none saves an empty FD list', async () => {
    const r = pnbRig({ scenario: { summary: 'summary-no-fds', otp: false }, answers: [{ value: SENTINEL.captcha }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.sink.saves[0]).toMatchObject({ accountId: 'pnb-1-acc-1234', fds: [] });
  });

  it('two accounts marked as having FDs: FD steps fail as fd_owner_ambiguous, balances are saved', async () => {
    const login = pnbLogin('pnb-1', {
      accounts: [
        { id: 'a-1234', kind: 'savings', last4: '1234', hasFds: true },
        { id: 'a-4321', kind: 'savings', last4: '4321', hasFds: true },
      ],
    });
    const r = pnbRig({ login, scenario: { otp: false }, answers: [{ value: SENTINEL.captcha }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=done',
      'balance:1234=done',
      'fds:1234=failed(fd_owner_ambiguous)',
      'balance:4321=done',
      'fds:4321=failed(fd_owner_ambiguous)',
    ]);
    expect(r.sink.saves.map((s) => [s.accountId, s.balance, s.fds])).toEqual([
      ['a-1234', 123456.78, undefined],
      ['a-4321', 7500.5, undefined],
    ]);
    expect(r.host.clicks().some((s) => s.includes('ACCOUNT_NAME_ARRAY'))).toBe(false);
  });
});

describe('PNB end to end: login modes', () => {
  it('autofill: the app fills, the person types the CAPTCHA and taps every login button', async () => {
    const r = pnbRig({ login: pnbLogin('pnb-1', { loginMode: 'autofill' }), answers: [{ value: SENTINEL.otp }] });
    pnbPerson(r.clock, r.host, { typesCredentials: false, typesOtp: false });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(fills(r.host)).toEqual([SEL.userId, SEL.password, SEL.otp]);
    // The app clicks nothing during login; the login buttons are the person's.
    const engineClicks = r.host.clicks();
    expect(engineClicks).not.toContain(SEL.userIdSubmit);
    expect(engineClicks).not.toContain(SEL.loginSubmit);
    expect(engineClicks).not.toContain(SEL.otpSubmit);
    expect(engineClicks[0]).toBe(SEL.popupOk);
  });

  it('user_types: the person does the whole login on the bank page; the app fills and clicks nothing until logged in', async () => {
    const r = pnbRig({ login: pnbLogin('pnb-1', { loginMode: 'user_types' }) });
    pnbPerson(r.clock, r.host, { typesCredentials: true, typesOtp: true });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(fills(r.host)).toEqual([]);
    expect(r.prompter.requests).toEqual([]);
    expect(r.host.clicks()[0]).toBe(SEL.popupOk);
  });
});

describe('PNB end to end: failures', () => {
  it('a wrong password is login_rejected and nothing is filled again', async () => {
    const r = pnbRig({ scenario: { password: 'WRONG-PASS' }, answers: [{ value: SENTINEL.captcha }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=failed(login_rejected)',
      'balance:1234=skipped(login_failed)',
      'fds:1234=skipped(login_failed)',
      'balance:5678=skipped(login_failed)',
    ]);
    expect(fills(r.host)).toEqual([SEL.userId, SEL.password, SEL.captcha]);
    expect(r.host.clicks().filter((s) => s === SEL.loginSubmit)).toHaveLength(1);
    expect(r.sink.saves).toEqual([]);
  });

  it('a refused User ID is login_rejected after one try', async () => {
    const r = pnbRig({ scenario: { username: 'WRONG-USER' } });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'login_rejected' });
    expect(fills(r.host)).toEqual([SEL.userId]);
  });

  it('two wrong CAPTCHAs are captcha_wrong: PNB allows two tries, below its 3-attempt lock', async () => {
    const r = pnbRig({ answers: [{ value: 'AAAA' }, { value: 'BBBB' }, { value: 'CCCC' }] });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'captcha_wrong' });
    expect(r.prompter.requests.map((q) => [q.attempt, q.maxAttempts])).toEqual([
      [1, 2],
      [2, 2],
    ]);
    expect(r.host.clicks().filter((s) => s === SEL.loginSubmit)).toHaveLength(2);
  });

  it('a wrong OTP is otp_wrong, with no second OTP submit', async () => {
    const r = pnbRig({ answers: [{ value: SENTINEL.captcha }, { value: 'WRONG-OTP' }] });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'otp_wrong' });
    expect(r.host.clicks().filter((s) => s === SEL.otpSubmit)).toHaveLength(1);
  });

  it('no OTP within 5 minutes is otp_timeout and the run ends partial', async () => {
    const r = pnbRig({ answers: [{ value: SENTINEL.captcha }, { never: true }] });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'otp_timeout' });
    expect(summary.status).toBe('partial');
    const ask = r.events.find((e): e is Extract<RefreshEvent, { type: 'needs_user' }> => e.type === 'needs_user' && e.kind === 'otp');
    expect(ask!.deadline - ask!.at).toBe(5 * 60 * 1000);
  });

  it('an Enter pressed on the OTP page while the app also got the OTP submits nothing twice', async () => {
    let r: ReturnType<typeof pnbRig>;
    r = pnbRig({
      scenario: { popup: false },
      answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp, onPage: () => r.host.userSubmits(`${PNB}/corp/Finacle?fx=d-home`, 3000) }],
    });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(fills(r.host)).not.toContain(SEL.otp);
    expect(r.host.clicks()).not.toContain(SEL.otpSubmit);
  });

  it('a tab another site opens is left alone; the bank tab is followed', async () => {
    const r = pnbRig({ scenario: { newTabDelayMs: 0 }, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    void r.clock.sleep(1).then(() => r.host.pageOpensWindow('https://ads.example/offer'));
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.host.log.some((a) => a.op === 'snapshot' && a.url.startsWith('https://ads.example'))).toBe(false);
    expect(r.host.log.filter((a) => a.op === 'focusWindow')).toHaveLength(1);
  });

  it('the security prompt after login stops everything and clicks nothing on it', async () => {
    const r = pnbRig({ scenario: { afterLogin: 'security-prompt' }, answers: [{ value: SENTINEL.captcha }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=failed(security_prompt)',
      'balance:1234=skipped(security_prompt)',
      'fds:1234=skipped(security_prompt)',
      'balance:5678=skipped(security_prompt)',
    ]);
    expect(r.host.clicks()).toEqual([SEL.userIdSubmit, SEL.loginSubmit]);
    expect(r.store.dump()).not.toMatch(/password|<html|<form/i);
  });

  it('a dialog that is not the known popup stops the reads; none of its buttons is clicked', async () => {
    const r = pnbRig({ scenario: { otherDialog: true, otp: false }, answers: [{ value: SENTINEL.captcha }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=done',
      'balance:1234=failed(layout_changed)',
      'fds:1234=failed(layout_changed)',
      'balance:5678=failed(layout_changed)',
    ]);
    expect(r.host.clicks().some((s) => /UPDATE_/.test(s))).toBe(false);
    expect(r.host.clicks()).toEqual([SEL.userIdSubmit, SEL.loginSubmit]);
  });

  it('a summary page without its table is layout_changed, without wandering the menu', async () => {
    const r = pnbRig({ scenario: { summary: 'summary-no-table', otp: false, popup: false }, answers: [{ value: SENTINEL.captcha }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=done',
      'balance:1234=failed(layout_changed)',
      'fds:1234=failed(layout_changed)',
      'balance:5678=failed(layout_changed)',
    ]);
    expect(r.host.clicks().filter((s) => s === SEL.summaryItem)).toHaveLength(1);
    expect(r.sink.saves).toEqual([]);
  });

  it('never lets a credential, CAPTCHA or OTP reach events, the store, the sink, the summary or the action log', async () => {
    const r = pnbRig({ answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    const all = JSON.stringify([r.events, r.store.dump(), r.sink.saves, r.host.log, summary]);
    for (const v of Object.values(SENTINEL)) expect(all).not.toContain(v);
    // No event carries more than the last four digits of an account.
    expect(JSON.stringify(r.events)).not.toMatch(/X{8}\d{4}/);
  });
});

describe('PNB end to end: review round 1 (code-review.md)', () => {
  it('R1: a wrong password on mobile is login_rejected after one submit (no CAPTCHA retry of the same password)', async () => {
    const r = pnbRig({ scenario: { layout: 'mobile', password: 'WRONG-PASS' }, answers: [{ value: SENTINEL.captcha }, { value: 'Z9Z9' }] });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'login_rejected' });
    expect(r.host.clicks().filter((s) => s === SEL.loginSubmit)).toHaveLength(1);
    expect(fills(r.host).filter((s) => s === SEL.password)).toHaveLength(1);
  });

  it('R7: a login tab that opens on another site leaves PNB clicked once, then stops', async () => {
    const r = pnbRig({ scenario: { newTabUrl: 'https://phish.example/login' } });
    const summary = await r.run();
    // The tab on the other site is never followed, so the User ID page stays and reads as refused.
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'login_rejected' });
    expect(r.host.clicks()).toEqual([SEL.userIdSubmit]);
    expect(r.host.log.some((a) => a.op === 'snapshot' && a.url.startsWith('https://phish.example'))).toBe(false);
    // Only the User ID went in, on PNB's own page; nothing reached the other site.
    expect(fills(r.host)).toEqual([SEL.userId]);
  });

  it('R3: a dialog on the summary page stops the reads; nothing under it or on it is clicked and nothing is saved', async () => {
    const r = pnbRig({ scenario: { summary: 'summary-dialog', otp: false, popup: false }, answers: [{ value: SENTINEL.captcha }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=done',
      'balance:1234=failed(layout_changed)',
      'fds:1234=failed(layout_changed)',
      'balance:5678=failed(layout_changed)',
    ]);
    expect(r.host.clicks().some((s) => /UPDATE_|ACCOUNT_NAME_ARRAY/.test(s))).toBe(false);
    expect(r.sink.saves).toEqual([]);
  });
});

describe('PNB end to end: review round 3 (code-review.md)', () => {
  it('X1: a "Change Password" link in every menu neither halts the run nor stops a click; the reads succeed', async () => {
    const r = pnbRig({ scenario: { changePasswordLink: true }, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(ALL_DONE);
    expect(r.host.log.some((a) => a.op === 'refused')).toBe(false);
    expect(r.host.clicks()).not.toContain('[id="CHANGE_PASSWORD"]');
  });
});
