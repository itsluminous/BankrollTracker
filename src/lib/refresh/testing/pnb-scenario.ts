/**
 * Test scaffolding for the PNB adapter: a FakeHost over the SYNTHETIC PNB
 * pages (__fixtures__/pnb) with scripted clicks that follow PNB.py's flow,
 * and a scripted person for the user_types login. Nothing contacts PNB.
 */
import * as path from 'path';
import type { FakeClock } from '../clock';
import type { LoginTarget } from '../types';
import type { SecretResolver } from '../secrets';
import { FakeHost, fixedSecrets, type Transition } from './fake-host';
import { fixturePages, loadFixtureSet } from './fixture-harness';
import { SENTINEL } from './scenario';

export const PNB_FIXTURES = path.join(__dirname, '..', '__fixtures__', 'pnb');
export const PNB = 'https://ibanking.pnb.bank.in';
const AUTH = `${PNB}/corp/AuthenticationController`;
const APP = `${PNB}/corp/Finacle`;

export const SEL = {
  retailLink: 'a#retailLogin',
  userId: '[id="AuthenticationFG.USER_PRINCIPAL"]',
  userIdSubmit: '[id="STU_VALIDATE_CREDENTIALS"]',
  password: '[id="AuthenticationFG.ACCESS_CODE"]',
  captcha: '[id="AuthenticationFG.ENTERED_CAPTCHA_CODE"]',
  loginSubmit: '[id="VALIDATE_CREDENTIALS1"]',
  otp: '[id="AuthenticationFG.OTP_VALUE"]',
  otpSubmit: '[id="OTP_SUBMIT"]',
  popupOk: '[id="POPUP_OK"]',
  manageAccounts: '[id="Manage_Accounts"] > a',
  mobileMenu: '[id="mobileMenuToggle"]',
  summaryItem: '[id="Account-Details_Account-Summary"]',
  fdLink: (i: number) => `[id="HREF_AccountSummaryFG.ACCOUNT_NAME_ARRAY[${i}]"]`,
  back: '[id="BACK"]',
};

export interface PnbScenario {
  layout?: 'desktop' | 'mobile';
  /** The bank asks for an OTP after the password (PNB.py never saw one). Default true. */
  otp?: boolean;
  /** The informational popup after login. Default true. */
  popup?: boolean;
  /** How long the new tab sits on about:blank before loading. */
  newTabDelayMs?: number;
  /** Where the password page's Log In goes when the credentials and CAPTCHA are right (desktop page names). */
  afterLogin?: 'security-prompt';
  /** The home page shows a dialog that is not the known popup. */
  otherDialog?: boolean;
  /** Which summary page the Account Summary item opens (desktop). */
  summary?: 'summary' | 'summary-no-fds' | 'summary-no-table' | 'summary-dialog';
  /** Where the landing link's new tab goes (default: the User ID page). */
  newTabUrl?: string;
  /** Every menu also has a "Change Password" link (as Finacle menus often do). */
  changePasswordLink?: boolean;
  /** The password page's Log In always lands on PNB's "login is locked" page. */
  lockOnSubmit?: boolean;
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
    landing: `${PNB}/?fx=${p}-landing`,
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
  const fdRows = layout === 'desktop' ? [1, 3] : [2, 3];

  const landingAfterLogin = sc.otherDialog ? U.homeDialog : usePopup ? U.homePopup : U.home;
  const afterPassword = sc.afterLogin === 'security-prompt' ? U.security : useOtp ? U.otp : landingAfterLogin;

  const clicks: Record<string, Record<string, Transition>> = {};
  const on = (u: string, sel: string, t: Transition) => ((clicks[u] ??= {})[sel] = t);

  // The landing page's link opens the login page in a new tab (8804cd7).
  on(U.landing, SEL.retailLink, { openWindow: sc.newTabUrl ?? U.userId, delayMs: sc.newTabDelayMs });
  for (const u of [U.userId, U.userIdAgain]) {
    on(u, SEL.userIdSubmit, { decide: (f) => ({ goto: f.get(SEL.userId) === SENTINEL.username ? U.password : U.userIdAgain }) });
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
    on(U.summary, SEL.fdLink(i), { goto: url(APP, `${p}-fd-${i}`) });
    on(url(APP, `${p}-fd-${i}`), SEL.back, { goto: U.summary });
  }

  const secrets: Record<string, { username: string; password: string }> = {};
  for (const id of loginIds) secrets[id] = { username: sc.username ?? SENTINEL.username, password: sc.password ?? SENTINEL.password };

  const pages = fixturePages(loadFixtureSet(PNB_FIXTURES));
  if (sc.changePasswordLink) {
    for (const k of Object.keys(pages)) {
      pages[k] = { ...pages[k], html: pages[k].html.replace('<li id="Fund_Transfer">', '<li><a id="CHANGE_PASSWORD">Change Password</a></li><li id="Fund_Transfer">') };
    }
  }
  return new FakeHost({
    pages,
    clicks,
    // loginUrl is the site root; the fixture for it carries a query string.
    redirects: { [`${PNB}/`]: U.landing },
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
      if (on('landing')) host.userClick(SEL.retailLink);
      else if (on('password')) {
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
