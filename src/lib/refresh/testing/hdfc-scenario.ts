/**
 * Test scaffolding for the HDFC adapter: a FakeHost over the SYNTHETIC HDFC
 * pages (__fixtures__/hdfc) with scripted clicks that follow HDFC.py's flow,
 * and a scripted person at the bank page. Nothing contacts HDFC.
 */
import * as path from 'path';
import type { FakeClock } from '../clock';
import type { LoginTarget } from '../types';
import type { SecretResolver } from '../secrets';
import { FakeHost, fixedSecrets, type Transition } from './fake-host';
import { fixturePages, loadFixtureSet } from './fixture-harness';
import { SENTINEL } from './scenario';

export const HDFC_FIXTURES = path.join(__dirname, '..', '__fixtures__', 'hdfc');
export const HDFC = 'https://now.hdfc.bank.in';

export const SEL = {
  username: 'input[aria-label="Enter Customer ID/User ID"]',
  password: 'input[aria-label="Enter Password"]',
  login: 'input#kc-login',
  proceedHere: 'button[data-role="proceed-here"]',
  sms: 'input[type="radio"][id="otp-sms-1"]',
  getOtp: 'button[data-role="get-otp"]',
  otp: 'input[aria-label="Enter OTP"]',
  otpSubmit: 'button[data-role="otp-submit"]',
  doItLater: 'button[data-role="do-it-later"]',
  accounts: 'a[data-role="nav-accounts"]',
  fdRd: 'button[data-role="nav-fd-rd"]',
  fixedDeposit: 'a[data-role="nav-fixed-deposit"]',
  mobileMenu: 'button[data-role="mobile-menu"]',
  logout: 'button[data-role="logout"]',
  logoutConfirm: 'button[data-role="logout-confirm"]',
  toggle: '.bb-switch__slider',
};

export interface HdfcScenario {
  layout?: 'desktop' | 'mobile';
  /** HDFC asks to end a session open elsewhere, after Login. Default true. */
  proceedHere?: boolean;
  /** The OTP-method and OTP pages after Login. Default true. */
  otp?: boolean;
  /** The OTP-method page has only one SMS option (the second is missing). */
  oneSms?: boolean;
  /** What the dashboard shows first (desktop names; mobile has dashboard, do-it-later, reset-modal, proceed-dialog). */
  landing?: 'dashboard' | 'do-it-later' | 'two-popups' | 'reset-modal' | 'proceed-dialog' | 'other-dialog' | 'security-alert';
  /** Login goes straight to Keycloak's update-password page. */
  updatePassword?: boolean;
  accounts?: 'multi' | 'single' | 'no-tiles' | 'reset-modal';
  fds?: 'fds' | 'empty' | 'unreadable' | 'reset-modal';
  /** How long the FD list takes to load; null: it never loads. Default 12 s (HDFC.py waited 10 s). */
  fdLoadMs?: number | null;
  /** Fixed Deposit opens in a new tab. */
  fdNewTab?: boolean;
  /** The resolver the host fills with (a production vault resolver); default: fixed test values. */
  secrets?: SecretResolver;
  /** What the vault returns as the password. */
  password?: string;
  /**
   * Single-page app: the SMS radio click changes nothing the snapshot shows (a live property),
   * and Do It Later popups replace each other in place (same URL and load).
   */
  spa?: boolean;
  /**
   * The first login page shows the Customer ID field only; its Login leads to the full login page
   * (a login over two pages, which HDFC.py did not show: used to prove one Login tap per login).
   */
  splitLogin?: boolean;
  /** /retail-app/ lands on a logged-in dashboard: a session is still open. 'late': via select-context, after a moment. */
  sessionOpen?: boolean | 'late';
  /** How long the logout confirmation page, and the page after it, stay loading. Default: at once. */
  logoutConfirmLoadMs?: number;
  loggedOutLoadMs?: number;
}

export function hdfcHost(clock: FakeClock, sc: HdfcScenario = {}, loginIds: string[] = ['hdfc-1']): FakeHost {
  const set = loadFixtureSet(HDFC_FIXTURES);
  const layout = sc.layout ?? 'desktop';
  const urlOf = (name: string, l: 'desktop' | 'mobile' = layout): string => {
    const f = set.fixtures.find((x) => x.file === `${l}/${name}.html`) ?? set.fixtures.find((x) => x.file === `desktop/${name}.html`);
    if (!f) throw new Error(`no fixture ${name}`);
    return f.url;
  };
  const pages = fixturePages(set);
  if (sc.oneSms) {
    const u = urlOf('otp-method');
    pages[u] = { ...pages[u], html: pages[u].html.replace(/<label><input type="radio" name="otp-channel" id="otp-sms-1">[^<]*<\/label>/, '') };
  }

  const splitLoginUrl = `${urlOf('login')}&split=1`;
  if (sc.splitLogin) {
    const full = pages[urlOf('login')];
    pages[splitLoginUrl] = { ...full, html: full.html.replace(/<input id="password"[^>]*>/, '') };
  }

  const landing = urlOf(
    {
      dashboard: 'dashboard',
      'do-it-later': 'dashboard-do-it-later',
      'two-popups': 'dashboard-do-it-later',
      'reset-modal': 'dashboard-reset-modal',
      'proceed-dialog': 'dashboard-proceed-here',
      'other-dialog': 'dashboard-other-dialog',
      'security-alert': 'security-alert',
    }[sc.landing ?? 'do-it-later'],
  );
  const dashboard = urlOf('dashboard');
  const selectContext = urlOf('select-context');
  const accountsUrl = urlOf({ multi: 'accounts-multi', single: 'accounts-single', 'no-tiles': 'accounts-no-tiles', 'reset-modal': 'accounts-reset-modal' }[sc.accounts ?? 'multi']);
  const fdsUrl = urlOf({ fds: 'fds', empty: 'fds-empty', unreadable: 'fds-unreadable', 'reset-modal': 'fds-reset-modal' }[sc.fds ?? 'fds']);
  const fdsLoading = urlOf('fds-loading');
  const fdLoadMs = sc.fdLoadMs === undefined ? 12_000 : sc.fdLoadMs;

  let host: FakeHost;
  /** Goes to `url` now, then (like a redirect the app does by itself) to `then` after `ms`. */
  const goThen = (url: string, then: string, ms: number): { goto: string } => {
    void clock.sleep(ms).then(() => {
      if (host.currentUrl === url) host.userNavigate(then);
    });
    return { goto: url };
  };
  const toLanding = () => goThen(selectContext, landing, 1500);
  const useOtp = sc.otp ?? true;
  const afterProceed = () => (useOtp ? { goto: urlOf('otp-method') } : toLanding());
  const afterLogin = () => (sc.updatePassword ? { goto: urlOf('kc-update-password', 'desktop') } : (sc.proceedHere ?? true) ? { goto: urlOf('proceed-here') } : afterProceed());

  const clicks: Record<string, Record<string, Transition>> = {};
  const on = (u: string, sel: string, t: Transition) => ((clicks[u] ??= {})[sel] = t);

  for (const u of [urlOf('login'), urlOf('login-error', 'desktop')]) {
    on(u, SEL.login, {
      decide: (f) => (f.get(SEL.username) === SENTINEL.username && f.get(SEL.password) === (SENTINEL.password) ? afterLogin() : { goto: urlOf('login-error', 'desktop') }),
    });
  }
  if (sc.splitLogin) on(splitLoginUrl, SEL.login, { goto: urlOf('login') });
  on(urlOf('proceed-here'), SEL.proceedHere, { decide: () => afterProceed() });
  if (!sc.spa) on(urlOf('otp-method'), SEL.sms, { goto: urlOf('otp-method-sms') });
  for (const u of [urlOf('otp-method'), urlOf('otp-method-sms')]) on(u, SEL.getOtp, { goto: urlOf('otp') });
  for (const u of [urlOf('otp'), urlOf('otp-wrong', 'desktop')]) {
    on(u, SEL.otpSubmit, { decide: (f) => (f.get(SEL.otp) === SENTINEL.otp ? toLanding() : { goto: urlOf('otp-wrong', 'desktop') }) });
  }
  let popups = 0;
  on(urlOf('dashboard-do-it-later'), SEL.doItLater, sc.spa
    ? { decide: () => ({ morph: sc.landing === 'two-popups' && ++popups === 1 ? urlOf('dashboard-do-it-later-2', 'desktop') : dashboard }) }
    : { goto: sc.landing === 'two-popups' ? urlOf('dashboard-do-it-later-2', 'desktop') : dashboard });
  if (sc.spa) {
    // After an in-place change the window still has the first URL; its clicks are those of the page it shows.
    for (const sel of [SEL.accounts, SEL.fdRd, SEL.logout]) {
      on(urlOf('dashboard-do-it-later'), sel, { goto: sel === SEL.accounts ? accountsUrl : sel === SEL.fdRd ? urlOf('dashboard-fd-menu') : urlOf('logout-confirm') });
    }
  }
  on(urlOf('dashboard-do-it-later-2', 'desktop'), SEL.doItLater, { goto: dashboard });
  on(urlOf('dashboard-proceed-here'), SEL.proceedHere, { goto: dashboard });

  const fdOpen = (): { goto: string } | { openWindow: string } => {
    const first = fdLoadMs === 0 ? fdsUrl : fdsLoading;
    if (sc.fdNewTab) {
      if (fdLoadMs) {
        void clock.sleep(fdLoadMs).then(() => {
          if (host.currentUrl === fdsLoading) host.userNavigate(fdsUrl);
        });
      }
      return { openWindow: first };
    }
    return fdLoadMs ? goThen(fdsLoading, fdsUrl, fdLoadMs) : { goto: first };
  };
  const loggedIn = [
    dashboard,
    urlOf('dashboard-fd-menu'),
    ...(layout === 'mobile' ? [urlOf('dashboard-menu')] : []),
    accountsUrl,
    fdsUrl,
    fdsLoading,
  ];
  for (const u of loggedIn) {
    on(u, SEL.accounts, { goto: accountsUrl });
    on(u, SEL.fdRd, { goto: urlOf('dashboard-fd-menu') });
    if (layout === 'mobile') on(u, SEL.mobileMenu, { goto: urlOf('dashboard-menu') });
    on(u, SEL.logout, { goto: urlOf('logout-confirm') });
  }
  on(urlOf('dashboard-fd-menu'), SEL.fixedDeposit, { decide: () => fdOpen() });
  on(urlOf('logout-confirm'), SEL.logoutConfirm, { goto: urlOf('logged-out', 'desktop') });

  const secrets: Record<string, { username: string; password: string }> = {};
  for (const id of loginIds) secrets[id] = { username: SENTINEL.username, password: sc.password ?? SENTINEL.password };

  if (sc.sessionOpen === 'late') {
    void clock.sleep(1500).then(() => {
      if (host.currentUrl === selectContext) host.userNavigate(dashboard);
    });
  }
  host = new FakeHost({
    pages,
    clicks,
    // /retail-app/ sends the browser to the Keycloak sign-in page.
    redirects: {
      [`${HDFC}/retail-app/`]: sc.sessionOpen === 'late' ? selectContext : sc.sessionOpen ? dashboard : sc.splitLogin ? splitLoginUrl : urlOf('login'),
    },
    slowLoadsMs: {
      ...(sc.logoutConfirmLoadMs ? { [urlOf('logout-confirm')]: sc.logoutConfirmLoadMs } : {}),
      ...(sc.loggedOutLoadMs ? { [urlOf('logged-out', 'desktop')]: sc.loggedOutLoadMs } : {}),
    },
    secrets: sc.secrets ?? fixedSecrets(secrets),
    clock,
  });
  return host;
}

export function hdfcLogin(id = 'hdfc-1', overrides: Partial<LoginTarget> = {}): LoginTarget {
  return {
    id,
    bank: 'HDFC',
    label: 'HDFC - Example',
    loginMode: 'user_types',
    accounts: [
      { id: `${id}-acc-1234`, kind: 'savings', last4: '1234', hasFds: true },
      { id: `${id}-acc-5678`, kind: 'savings', last4: '5678', hasFds: false },
      { id: `${id}-acc-9012`, kind: 'current', last4: '9012', hasFds: false },
    ],
    ...overrides,
  };
}

/**
 * The person at the bank page: every `everyMs`, does the next thing on the focused
 * sign-in page. user_types: types the credentials and taps Login, Proceed Here,
 * the SMS option and Get OTP, types the OTP and taps Submit. autofill: the app
 * filled the credentials (and the OTP); the person only taps Login and Submit.
 */
export function hdfcPerson(
  clock: FakeClock,
  host: FakeHost,
  o: { typesCredentials: boolean; tapsSignIn: boolean; typesOtp: boolean },
  everyMs = 2000,
): void {
  const fx = () => new URL(host.currentUrl).searchParams.get('fx') ?? '';
  const loop = (): void => {
    void clock.sleep(everyMs).then(() => {
      const page = fx().replace(/^[dm]-/, '');
      if (page === 'login' || page === 'login-error') {
        if (o.typesCredentials) {
          host.userType(SEL.username, SENTINEL.username);
          host.userType(SEL.password, SENTINEL.password);
        }
        if (host.hasFilledFields()) host.userClick(SEL.login);
      } else if ((page === 'proceed-here' || page === 'dashboard-proceed') && o.tapsSignIn) {
        host.userClick(SEL.proceedHere);
      } else if (page === 'otp-method' && o.tapsSignIn) {
        if (!host.userClick(SEL.sms)) host.userClick(SEL.getOtp);
      } else if (page === 'otp-method-sms' && o.tapsSignIn) {
        host.userClick(SEL.getOtp);
      } else if (page === 'otp' || page === 'otp-wrong') {
        if (o.typesOtp) host.userType(SEL.otp, SENTINEL.otp);
        if (host.hasFilledFields()) host.userClick(SEL.otpSubmit);
      }
      loop();
    });
  };
  loop();
}
