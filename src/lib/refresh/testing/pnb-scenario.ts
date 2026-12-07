/**
 * Test scaffolding for the PNB adapter: a FakeHost over the SYNTHETIC PNB
 * pages (__fixtures__/pnb) with scripted clicks that follow PNB.py's flow,
 * and a scripted person for the user_types login. Nothing contacts PNB.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { FakeClock } from '../clock';
import type { LoginTarget } from '../types';
import type { SecretResolver } from '../secrets';
import { pnbAdapter } from '../adapters/pnb';
import { FakeHost, fixedSecrets, type Transition } from './fake-host';
import { fixturePages, loadFixtureSet } from './fixture-harness';
import { SENTINEL } from './scenario';

export const PNB_FIXTURES = path.join(__dirname, '..', '__fixtures__', 'pnb');
/** The Retail site: the login pages and (as the synthetic pages assume) the logged-in ones. */
export const PNB = 'https://iretail.pnb.bank.in';
/** The landing page's site; the engine never starts there. */
export const PNB_LANDING = 'https://ibanking.pnb.bank.in';
const AUTH = `${PNB}/corp/AuthenticationController`;
/** The real logged-in pages' links all read Finacle?bwayparam=TOKEN after scrubbing. */
export const PNB_SUMMARY_LINK_REAL = `${PNB}/corp/Finacle?bwayparam=TOKEN`;
export const PNB_LOGGED_OUT = `${PNB}/corp/Finacle?fx=logged-out`;
/** PNB's page for an ended session, as the phone showed it (synthetic; structure only). */
export const PNB_EXPIRED = `${PNB}/corp/Finacle?fx=session-expired`;
const EXPIRED_HTML =
  '<!doctype html><html><head><meta charset="utf-8"><title>PNB E-Banking</title></head><body>' +
  '<div id="header"><img alt="Punjab National Bank"></div><div class="error"><h3>Error</h3><p><b>Your Session has expired.</b></p>' +
  '<h3>Suggestion</h3><ul><li>If issue persist, Please clear the browser cache.</li></ul></div></body></html>';
/** The Account Summary item's link on the real menu fixture, resolved (its token is a placeholder). */
export const PNB_SUMMARY_LINK = `${PNB}/corp/Finacle?bwayparam=SCRUBBED-Account-Details_Account-Summary`;
const APP = `${PNB}/corp/Finacle`;

export const SEL = {
  userId: '[id="AuthenticationFG.USER_PRINCIPAL"]',
  userIdSubmit: '[id="STU_VALIDATE_CREDENTIALS"]',
  password: '[id="AuthenticationFG.ACCESS_CODE"]',
  captcha: '[id="AuthenticationFG.ENTERED_CAPTCHA_CODE"]',
  loginSubmit: '[id="VALIDATE_STU_CREDENTIALS1"]',
  otp: '[id="AuthenticationFG.OTP_VALUE"]',
  otpSubmit: '[id="OTP_SUBMIT"]',
  popupOk: '[id="POPUP_OK"]',
  manageAccounts: '[id="Manage_Accounts"] > a',
  mobileMenu: '[id="mobileMenuToggle"]',
  summaryItem: '[id="Account-Details_Account-Summary"]',
  fdLink: (i: number) => `[id="HREF_AccountSummaryFG.ACCOUNT_NAME_ARRAY[${i}]"]`,
  back: '[id="BACK"]',
  logout: 'a[id="HREF_Logout"]',
};

export interface PnbScenario {
  layout?: 'desktop' | 'mobile';
  /** The bank asks for an OTP after the password (PNB.py never saw one). Default true. */
  otp?: boolean;
  /** The informational popup after login. Default true. */
  popup?: boolean;
  /**
   * Test device for the host's new-tab handling (PNB is not known to do this since the login opens
   * directly on its Retail site): the User ID page's Continue, with the right User ID, opens the
   * password page (or `newTabUrl`) in a NEW tab that sits on about:blank for `newTabDelayMs`.
   */
  newTabDelayMs?: number;
  newTabUrl?: string;
  /** Where the password page's Log In goes when the credentials and CAPTCHA are right (desktop page names). */
  afterLogin?: 'security-prompt';
  /** The home page shows a dialog that is not the known popup. */
  otherDialog?: boolean;
  /** Which summary page the Account Summary item opens (desktop). */
  summary?: 'summary' | 'summary-no-fds' | 'summary-no-table' | 'summary-dialog';
  /**
   * The home page is PNB's REAL menu bar (__fixtures__/pnb/real/home-menu.html: panels shown only on
   * CSS :hover, menu links to Finacle?bwayparam=...), and following the Account Summary link opens
   * the summary page. `summaryLinkGoes` sends that link somewhere else instead ('home': the bank
   * answers with the dashboard again).
   */
  realMenu?: boolean;
  summaryLinkGoes?: 'home' | 'expired';
  /**
   * As PNB does (pre-login probe, task pnb-account-summary-fix): the Account Summary link is
   * single-use, a second request of it lands on PNB's "Your Session has expired" page; and the
   * phone's late request registration (FakeHostConfig.navigateLatencyMs).
   */
  singleUseLinks?: boolean;
  /** Opening an FD row lands on PNB's session-expired page. */
  fdGoes?: 'expired';
  navigateLatencyMs?: number;
  /** Every menu also has a "Change Password" link (as Finacle menus often do). */
  changePasswordLink?: boolean;
  /** The password page's Log In always lands on PNB's "login is locked" page. */
  lockOnSubmit?: boolean;
  /**
   * How long PNB's login page takes to arrive (it can take a minute or more: one of its scripts,
   * dganalytics.js, took 30 s to over 90 s on 2026-12-06). Default: at once.
   */
  loginPageLoadMs?: number;
  /** How long the password page takes to arrive after the User ID page's Continue (desktop). Default: at once. */
  passwordPageLoadMs?: number;
  /** How long the OTP page takes to arrive after the password page's Log In. Default: at once. */
  otpPageLoadMs?: number;
  /** With realLoggedIn: how long the page after Logout stays loading (native refuses to read it meanwhile). Default: at once. */
  loggedOutPageLoadMs?: number;
  /**
   * PNB's REAL logged-in pages (__fixtures__/pnb/real/logged-in-*.html, scrubbed): the dashboard,
   * Account Summary (operative rows and two Term Deposit rows, refs 2 and 3), the Term Deposit
   * details page each row opens, its Back, and Logout to the logged-out page. Desktop only.
   */
  realLoggedIn?: boolean;
  /**
   * With realLoggedIn: rewrites a real page before it is served (a test-local copy; the fixtures stay
   * as scrubbed). `page` is 'landing', 'account-summary', 'term-deposit-details:<row>' or 'logged-out'.
   */
  realEdit?: (page: string, html: string) => string;
  /** The resolver the host fills with (a production vault resolver); default: fixed test values. */
  secrets?: SecretResolver;
  /** What the vault returns. */
  username?: string;
  password?: string;
}

const url = (base: string, fx: string) => `${base}?fx=${fx}`;

export function pnbHost(clock: FakeClock, sc: PnbScenario = {}, loginIds: string[] = ['pnb-1']): FakeHost {
  const layout = sc.layout ?? 'desktop';
  const p = layout === 'desktop' ? 'd' : 'm';
  const useOtp = sc.otp ?? true;
  const usePopup = sc.popup ?? true;

  const U = {
    userId: url(AUTH, `${p}-userid`),
    userIdAgain: layout === 'desktop' ? url(AUTH, 'd-userid-again') : url(AUTH, 'm-userid'),
    password: url(AUTH, `${p}-password`),
    wrongCaptcha: url(AUTH, `${p}-password-captcha`),
    badCredentials: url(AUTH, `${p}-password-bad`),
    locked: url(AUTH, `${p}-locked`),
    otp: url(AUTH, `${p}-otp`),
    otpWrong: url(AUTH, `${p}-otp-wrong`),
    home: url(APP, `${p}-home`),
    homePopup: url(APP, `${p}-home-popup`),
    homeDialog: url(APP, `${p}-home-dialog`),
    homeMenu: url(APP, `${p}-home-menu`),
    summary: layout === 'desktop' ? url(APP, { summary: 'd-summary', 'summary-no-fds': 'd-summary-nofd', 'summary-no-table': 'd-summary-notable', 'summary-dialog': 'd-summary-dialog' }[sc.summary ?? 'summary']) : url(APP, 'm-summary'),
    security: url(APP, 'd-security'),
  };
  const fdRows = sc.realLoggedIn ? [2, 3] : layout === 'desktop' ? [1, 3] : [2, 3];

  const landingAfterLogin = sc.otherDialog ? U.homeDialog : usePopup ? U.homePopup : U.home;
  const afterPassword = sc.afterLogin === 'security-prompt' ? U.security : useOtp ? U.otp : landingAfterLogin;

  const clicks: Record<string, Record<string, Transition>> = {};
  const on = (u: string, sel: string, t: Transition) => ((clicks[u] ??= {})[sel] = t);

  const newTab = sc.newTabDelayMs !== undefined || sc.newTabUrl !== undefined;
  for (const u of [U.userId, U.userIdAgain]) {
    on(u, SEL.userIdSubmit, {
      decide: (f) => {
        if (f.get(SEL.userId) !== SENTINEL.username) return { goto: U.userIdAgain };
        return newTab ? { openWindow: sc.newTabUrl ?? U.password, delayMs: sc.newTabDelayMs } : { goto: U.password };
      },
    });
  }
  for (const u of [U.password, U.wrongCaptcha, U.badCredentials]) {
    on(u, SEL.loginSubmit, {
      decide: (f) => {
        if (sc.lockOnSubmit) return { goto: U.locked };
        if (f.get(SEL.password) !== SENTINEL.password) return { goto: U.badCredentials };
        if (f.get(SEL.captcha) !== SENTINEL.captcha) return { goto: U.wrongCaptcha };
        return { goto: afterPassword };
      },
    });
  }
  for (const u of [U.otp, U.otpWrong, url(AUTH, 'd-otp-resent')]) {
    on(u, SEL.otpSubmit, { decide: (f) => ({ goto: f.get(SEL.otp) === SENTINEL.otp ? landingAfterLogin : U.otpWrong }) });
  }
  on(U.homePopup, SEL.popupOk, { goto: U.home });
  on(U.home, layout === 'desktop' ? SEL.manageAccounts : SEL.mobileMenu, { goto: U.homeMenu });
  on(U.homeMenu, SEL.summaryItem, { goto: U.summary });
  for (const i of fdRows) {
    on(U.summary, SEL.fdLink(i), { goto: sc.fdGoes === 'expired' ? PNB_EXPIRED : url(APP, `${p}-fd-${i}`) });
    on(url(APP, `${p}-fd-${i}`), SEL.back, { goto: U.summary });
  }

  const secrets: Record<string, { username: string; password: string }> = {};
  for (const id of loginIds) secrets[id] = { username: sc.username ?? SENTINEL.username, password: sc.password ?? SENTINEL.password };

  const pages = fixturePages(loadFixtureSet(PNB_FIXTURES));
  const redirects: Record<string, string> = { [pnbAdapter.loginUrl]: U.userId };
  pages[PNB_EXPIRED] = { html: EXPIRED_HTML, title: 'PNB E-Banking' };
  if (sc.realLoggedIn) {
    const real = (f: string, key = f) => {
      const html = fs.readFileSync(path.join(PNB_FIXTURES, 'real', `logged-in-${f}.html`), 'utf8');
      return { html: sc.realEdit ? sc.realEdit(key, html) : html, title: 'PNB' };
    };
    pages[U.home] = real('landing');
    pages[U.summary] = real('account-summary');
    for (const i of fdRows) pages[url(APP, `${p}-fd-${i}`)] = real('term-deposit-details', `term-deposit-details:${i}`);
    pages[PNB_LOGGED_OUT] = real('logged-out');
    redirects[PNB_SUMMARY_LINK_REAL] = U.summary;
    for (const u of [U.home, U.summary, ...fdRows.map((i) => url(APP, `${p}-fd-${i}`))]) on(u, SEL.logout, { goto: PNB_LOGGED_OUT });
  }
  if (sc.realMenu) {
    pages[U.home] = { html: fs.readFileSync(path.join(PNB_FIXTURES, 'real', 'home-menu.html'), 'utf8'), title: 'PNB E-Banking' };
    redirects[PNB_SUMMARY_LINK] = sc.summaryLinkGoes === 'home' ? U.home : sc.summaryLinkGoes === 'expired' ? PNB_EXPIRED : U.summary;
  }
  if (sc.changePasswordLink) {
    for (const k of Object.keys(pages)) {
      pages[k] = { ...pages[k], html: pages[k].html.replace('<li id="Fund_Transfer">', '<li><a id="CHANGE_PASSWORD">Change Password</a></li><li id="Fund_Transfer">') };
    }
  }
  return new FakeHost({
    pages,
    clicks,
    // The engine opens the Retail login page directly; it serves the layout's User ID page.
    redirects,
    navigateLatencyMs: sc.navigateLatencyMs,
    singleUse: sc.singleUseLinks ? { urls: [PNB_SUMMARY_LINK], expired: PNB_EXPIRED } : undefined,
    slowLoadsMs:
      sc.loginPageLoadMs || sc.passwordPageLoadMs || sc.otpPageLoadMs || sc.loggedOutPageLoadMs
        ? {
            ...(sc.loginPageLoadMs ? { [pnbAdapter.loginUrl]: sc.loginPageLoadMs } : {}),
            ...(sc.passwordPageLoadMs ? { [U.password]: sc.passwordPageLoadMs } : {}),
            ...(sc.otpPageLoadMs ? { [U.otp]: sc.otpPageLoadMs } : {}),
            ...(sc.loggedOutPageLoadMs ? { [PNB_LOGGED_OUT]: sc.loggedOutPageLoadMs } : {}),
          }
        : undefined,
    secrets: sc.secrets ?? fixedSecrets(secrets),
    clock,
  });
}

export function pnbLogin(id = 'pnb-1', overrides: Partial<LoginTarget> = {}): LoginTarget {
  return {
    id,
    bank: 'PNB',
    label: 'PNB - Example',
    loginMode: 'auto',
    accounts: [
      { id: `${id}-acc-1234`, kind: 'savings', last4: '1234', hasFds: true },
      { id: `${id}-acc-5678`, kind: 'current', last4: '5678', hasFds: false },
    ],
    ...overrides,
  };
}

/**
 * The person at the bank page, for user_types and autofill: every `everyMs`,
 * does the next thing on the focused login page. In autofill (`typesCredentials`
 * false) the app has filled the credentials; the person types the CAPTCHA and
 * taps. In user_types the person types everything and taps.
 */
export function pnbPerson(clock: FakeClock, host: FakeHost, o: { typesCredentials: boolean; typesOtp: boolean }, everyMs = 2000): void {
  const on = (part: string) => new RegExp(`fx=[dm]-${part}`).test(host.currentUrl);
  const loop = (): void => {
    void clock.sleep(everyMs).then(() => {
      if (on('password')) {
        if (o.typesCredentials) host.userType(SEL.password, SENTINEL.password);
        if (o.typesCredentials || host.hasFilledFields()) {
          host.userType(SEL.captcha, SENTINEL.captcha);
          host.userClick(SEL.loginSubmit);
        }
      } else if (on('userid')) {
        if (o.typesCredentials) host.userType(SEL.userId, SENTINEL.username);
        if (host.hasFilledFields()) host.userClick(SEL.userIdSubmit);
      } else if (on('otp')) {
        if (o.typesOtp) host.userType(SEL.otp, SENTINEL.otp);
        if (host.hasFilledFields()) host.userClick(SEL.otpSubmit);
      }
      loop();
    });
  };
  loop();
}
