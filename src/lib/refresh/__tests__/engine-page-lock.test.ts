/**
 * The login lock, at the engine/host contract. The Refresh screen shares the bank page with the
 * person while automation runs, so while the app types any credential (user ID, password, a CAPTCHA
 * or OTP it fills) and taps Log In or Submit, nothing the person does may reach the page: a keystroke
 * mixed into the password submits a wrong password, which counts toward the bank's lockout.
 *
 * The fake host models native: while the lock is held, the person's taps, typing and Enter are
 * dropped. On SYNTHETIC bank pages only; no browser and no network.
 */
import { hdfcAdapter } from '../adapters/hdfc';
import { pnbAdapter } from '../adapters/pnb';
import type { RefreshEvent } from '../events';
import { adapterRig } from '../testing/adapter-rig';
import type { FakeHost } from '../testing/fake-host';
import { hdfcHost, hdfcLogin, hdfcPerson, SEL as HSEL } from '../testing/hdfc-scenario';
import { blockNetwork } from '../testing/network-guard';
import { pnbHost, pnbLogin, SEL as PSEL } from '../testing/pnb-scenario';
import { rig, stepCodes } from '../testing/rig';
import { SENTINEL } from '../testing/scenario';

blockNetwork();

type LockEntry = FakeHost['lockLog'][number];

/** Every fill happened with the lock held. */
const fillsLocked = (log: readonly LockEntry[]) => log.filter((e) => e.op === 'fill').every((e) => (e as { locked: boolean }).locked);
const clicksWith = (log: readonly LockEntry[], locked: boolean) =>
  log.filter((e): e is { op: 'click'; selector: string; locked: boolean } => e.op === 'click' && e.locked === locked).map((e) => e.selector);
/** Takes and releases alternate, starting with a take and ending with a release. */
function balanced(log: readonly LockEntry[]): boolean {
  const locks = log.filter((e): e is Extract<LockEntry, { op: 'lock' }> => e.op === 'lock').map((e) => e.locked);
  return locks.length > 0 && locks.length % 2 === 0 && locks.every((l, i) => l === (i % 2 === 0));
}
const lockEvents = (events: RefreshEvent[]) => events.filter((e): e is Extract<RefreshEvent, { type: 'page_lock' }> => e.type === 'page_lock');
/** No prompt to the person is opened while the page is locked: the person is never asked to act on a page that ignores them. */
function noPromptWhileLocked(events: RefreshEvent[]): boolean {
  let locked = false;
  for (const e of events) {
    if (e.type === 'page_lock') locked = e.locked;
    if (e.type === 'needs_user' && locked) return false;
  }
  return !locked;
}

describe('the login lock: every value the app types, and its submit, happen with the page closed to the person', () => {
  it('example bank, desktop: user ID, password, the CAPTCHA page and the OTP page', async () => {
    const r = rig({ answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    const log = r.host.lockLog;
    expect(log.filter((e) => e.op === 'fill')).toHaveLength(4);
    expect(fillsLocked(log)).toBe(true);
    // Each submit is tapped inside the lock; the reads after login tap with the page shared.
    expect(clicksWith(log, true)).toEqual(['#login-btn', '#captcha-submit', '#otp-submit']);
    expect(clicksWith(log, false).length).toBeGreaterThan(0);
    expect(clicksWith(log, false)).not.toEqual(expect.arrayContaining(['#login-btn', '#captcha-submit', '#otp-submit']));
    expect(balanced(log)).toBe(true);
    expect(r.host.pageLocked).toBe(false);
    // The screen is told, one take and one release per section, and never while asking the person.
    const ev = lockEvents(r.events);
    expect(ev.map((e) => e.locked)).toEqual([true, false, true, false, true, false]);
    expect(noPromptWhileLocked(r.events)).toBe(true);
  });

  it('example bank, mobile: the CAPTCHA in the login form is asked first, then all three fields and Log In in one lock', async () => {
    const r = rig({ scenario: { layout: 'mobile' }, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    const log = r.host.lockLog;
    const firstSection = log.slice(0, log.findIndex((e) => e.op === 'lock' && !e.locked) + 1);
    expect(firstSection.map((e) => e.op)).toEqual(['lock', 'fill', 'fill', 'fill', 'click', 'lock']);
    expect(fillsLocked(log)).toBe(true);
    expect(balanced(log)).toBe(true);
    expect(noPromptWhileLocked(r.events)).toBe(true);
  });

  it('PNB: the User ID page and the password page each lock for their fills and their Continue or Login', async () => {
    const login = pnbLogin();
    const r = adapterRig({ adapter: pnbAdapter, host: (c) => pnbHost(c, {}, [login.id]), logins: [login], answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    const log = r.host.lockLog;
    expect(fillsLocked(log)).toBe(true);
    expect(clicksWith(log, true)).toEqual([PSEL.userIdSubmit, PSEL.loginSubmit, PSEL.otpSubmit]);
    expect(clicksWith(log, false)).toContain(PSEL.manageAccounts);
    expect(balanced(log)).toBe(true);
    // The CAPTCHA was asked between the two login pages, with the page open to the person.
    expect(noPromptWhileLocked(r.events)).toBe(true);
  });

  it('HDFC auto: Customer ID, password and the one Login tap lock; Proceed Here, SMS and Get OTP do not; the OTP and its Submit lock', async () => {
    const login = hdfcLogin('hdfc-1', { loginMode: 'auto' });
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, {}, [login.id]), logins: [login], answers: [{ value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=done');
    const log = r.host.lockLog;
    expect(fillsLocked(log)).toBe(true);
    expect(clicksWith(log, true)).toEqual([HSEL.login, HSEL.otpSubmit]);
    expect(clicksWith(log, false)).toEqual(expect.arrayContaining([HSEL.proceedHere, HSEL.sms, HSEL.getOtp]));
    expect(balanced(log)).toBe(true);
  });

  it('HDFC autofill: the lock ends once the fields are in, so the person can tap the bank\'s Login', async () => {
    const login = hdfcLogin('hdfc-1', { loginMode: 'autofill' });
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, {}, [login.id]), logins: [login], answers: [{ value: SENTINEL.otp }] });
    hdfcPerson(r.clock, r.host, { typesCredentials: false, tapsSignIn: false, typesOtp: false });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=done');
    expect(fillsLocked(r.host.lockLog)).toBe(true);
    // The app taps no submit in autofill; the person's taps got through, so the lock was not held then.
    expect(clicksWith(r.host.lockLog, true)).toEqual([]);
    expect(balanced(r.host.lockLog)).toBe(true);
    expect(noPromptWhileLocked(r.events)).toBe(true);
  });

  it('HDFC user_types: the app types nothing, so the page is never locked', async () => {
    const login = hdfcLogin('hdfc-1', { loginMode: 'user_types' });
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, {}, [login.id]), logins: [login] });
    hdfcPerson(r.clock, r.host, { typesCredentials: true, tapsSignIn: true, typesOtp: true });
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=done');
    expect(r.host.lockLog.filter((e) => e.op === 'lock')).toEqual([]);
    expect(lockEvents(r.events)).toEqual([]);
    expect(r.host.personRefused).toBe(0);
  });
});

describe('the login lock keeps the person\'s typing out of what the app submits', () => {
  /**
   * The person types into the login form between every two actions of the app (the moments a key
   * can land: each script action runs whole in the page). Returns what the bank received when the
   * app tapped Log In.
   */
  async function personTypesThroughTheLogin(withLock: boolean) {
    const r = rig({ scenario: { captcha: false, otp: false } });
    if (!withLock) (r.host as { setPageLock?: unknown }).setPageLock = undefined;
    const person = () => {
      r.host.userType('#user', 'person-typed');
      r.host.userType('#pass', 'person-typed');
    };
    let submitted: { user?: string; pwd?: string } = {};
    const realFill = r.host.fill.bind(r.host);
    r.host.fill = async (selector, value, guard, signal) => {
      person();
      await realFill(selector, value, guard, signal);
      person();
    };
    const realClick = r.host.click.bind(r.host);
    r.host.click = async (selector, guard, signal) => {
      person();
      if (selector === '#login-btn') submitted = { user: r.host.pageFieldValue('#user'), pwd: r.host.pageFieldValue('#pass') };
      return realClick(selector, guard, signal);
    };
    const summary = await r.run();
    return { r, summary, submitted };
  }

  it('a person typing into the login form between the app\'s actions never changes what the app submits', async () => {
    const { r, summary, submitted } = await personTypesThroughTheLogin(true);
    expect(summary.status).toBe('done');
    expect(submitted).toEqual({ user: SENTINEL.username, pwd: SENTINEL.password });
    expect(r.host.personRefused).toBeGreaterThan(0);
  });

  it('control: without the lock the same typing would mix into the submitted password', async () => {
    const { submitted } = await personTypesThroughTheLogin(false);
    expect(submitted.pwd).toBe('person-typed');
  });
});

describe('the lock is always released, and a lock the host refuses types nothing', () => {
  it('a lock the host refuses fails the login step before any value is resolved or typed', async () => {
    const resolved: string[] = [];
    const r = rig({ scenario: { captcha: false, otp: false, onResolve: (f) => resolved.push(f) } });
    r.host.failLock = new Error('lock refused');
    const summary = await r.run();
    expect(summary.steps[0].status).toBe('failed');
    expect(r.host.log.filter((a) => a.op === 'fill')).toEqual([]);
    expect(r.host.clicks()).not.toContain('#login-btn');
    expect(resolved).toEqual([]);
    expect(lockEvents(r.events)).toEqual([]);
  });

  it('a fill that fails inside the lock releases it, and the screen is told', async () => {
    const r = rig({ scenario: { captcha: false, otp: false } });
    const realFill = r.host.fill.bind(r.host);
    r.host.fill = async (selector, value, guard, signal) => {
      if (selector === '#pass') throw new Error('bridge lost');
      return realFill(selector, value, guard, signal);
    };
    const summary = await r.run();
    expect(summary.steps[0].status).toBe('failed');
    expect(r.host.pageLocked).toBe(false);
    expect(balanced(r.host.lockLog)).toBe(true);
    expect(lockEvents(r.events).map((e) => e.locked)).toEqual([true, false]);
  });

  it('a release the host refuses leaves the screen saying the page is locked, and the run goes on', async () => {
    const r = rig({ scenario: { captcha: false, otp: false } });
    r.host.failRelease = new Error('release lost');
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(lockEvents(r.events).map((e) => e.locked)).toEqual([true]);
  });

  it('Stop while the app waits for the bank to answer the submit releases the lock', async () => {
    const r = rig({ scenario: { captcha: false, otp: false } });
    const ac = new AbortController();
    const realClick = r.host.click.bind(r.host);
    r.host.click = async (selector, guard, signal) => {
      await realClick(selector, guard, signal);
      if (selector === '#login-btn') ac.abort();
    };
    const summary = await r.run({ signal: ac.signal });
    expect(summary.status).toBe('cancelled');
    expect(r.host.pageLocked).toBe(false);
    expect(balanced(r.host.lockLog)).toBe(true);
  });
});
