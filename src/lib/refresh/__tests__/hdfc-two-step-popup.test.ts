/**
 * HDFC's two-step-verification upgrade popup over its logged-in app ("Make your transactions more
 * secure": Secure Now / Do It Later). On 2026-12-08 it showed on the owner's phone right after an HDFC
 * login, and that login's balance and FD steps failed "page looked different": the adapter only knew
 * a guessed Do It Later button ([data-role="do-it-later"]) that HDFC's page does not have.
 *
 * The popup is DERIVED (real/two-step-popup*-derived.html): HDFC's own template for it (component
 * bb-mfa-enablement in its public app code), inside the modal window HDFC's app opens for every popup
 * (its wrapper as saved live with the logout confirmation). Its first Do It Later shows a second
 * screen ("Secure your transactions later?") whose own Do It Later closes it: there the buttons are
 * the other way round, so the button is found by its role and name, never by its place or colour.
 */
import * as fs from 'fs';
import * as path from 'path';
import { hdfcAdapter } from '../adapters/hdfc';
import type { Action, BankAdapter, ParsedPage } from '../adapter';
import { adapterRig } from '../testing/adapter-rig';
import { FakeHost, fixedSecrets, type FakePage, type Transition } from '../testing/fake-host';
import { blockNetwork } from '../testing/network-guard';
import { isRendered } from '../dom';
import { stepCodes } from '../testing/rig';
import type { AccountTarget, Layout, LoginTarget } from '../types';

blockNetwork();
jest.setTimeout(60_000);

const DIR = path.join(__dirname, '..', '__fixtures__', 'hdfc', 'real');
const read = (f: string) => fs.readFileSync(path.join(DIR, f), 'utf8');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(DIR, '..', 'real.json'), 'utf8')) as { pages: { file: string; url: string; title: string }[] };
const LOGIN_PAGE = MANIFEST.pages.find((p) => p.file === 'real/login.html') as { url: string; title: string };

const ORIGIN = 'https://now.hdfc.bank.in';
const URL = {
  dashboard: `${ORIGIN}/retail-app/dashboard`,
  accounts: `${ORIGIN}/retail-app/my-accounts/list`,
  fds: `${ORIGIN}/retail-app/deposits/fixed-deposits`,
  loggedOut: `${ORIGIN}/retail-app/logoutuser`,
};

const SEL = {
  user: 'input[aria-label="Enter Customer ID/User ID"]',
  login: 'input#kc-login',
  getOtp: '#bb-modal #mfa-get-otp-btn',
  otpSubmit: '#bb-modal #otp-submit-btn',
  sidebar: 'bb-retail-layout button.bb-layout__nav-expand-marker[aria-label="Toggle sidebar"]',
  accounts: 'bb-mega-menu-nav-ui a.bb-layout__horizontal-nav-link[href="/retail-app/my-accounts"]',
  fdRd: 'bb-mega-menu-nav-ui a#bb-menu-header-deposits-button',
  fixedDeposit: 'bb-mega-menu-nav-ui [aria-labelledby="bb-menu-header-deposits-button"] a[href="/retail-app/deposits/fixed-deposits"]',
  logout: 'bb-header-additional div.logout-icon-container[role="button"][aria-label="Logout"]',
  logoutConfirm: 'ngb-modal-window [role="alertdialog"] button.btn-primary',
  showBalance: 'bb-switch-ui input',
};

const POPUP = read('two-step-popup-derived.html');
const LATER = read('two-step-popup-later-derived.html');
const SAVINGS: AccountTarget = { id: 'acc-1234', kind: 'savings', last4: '1234', hasFds: true };

/** A saved logged-in page with a popup open, as HDFC's app draws it (seen live with its logout confirmation). */
function withPopup(html: string, popup: string): string {
  const body = popup.replace(/^<!--[\s\S]*?-->\s*/, '');
  return html
    .replace('<body data-theme="default" preload="">', '<body data-theme="default" preload="" class="modal-open" style="overflow: hidden;">')
    .replace(/<bb-app-root([^>]*)>/, '<bb-app-root$1 aria-hidden="true">')
    .replace('role="status" aria-relevant="additions"></div>', 'role="status" aria-relevant="additions" aria-hidden="true"></div>')
    .replace('</body>', `${body}\n</body>`);
}

const page = (url: string, html: string): ParsedPage => ({ url, title: 'HDFC', doc: new DOMParser().parseFromString(html, 'text/html') });
const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const dash = (layout: Layout) => read(`dashboard-${layout}.html`);
const goal = { kind: 'balance' as const, account: SAVINGS };

/** The one action the adapter asks for on the dashboard with this popup open. */
function next(html: string, url = URL.dashboard) {
  const p = page(url, html);
  return hdfcAdapter.next(goal, p, hdfcAdapter.classify(p));
}

/** What the click would hit: the host clicks the FIRST element the selector matches. */
function target(html: string, selector: string): Element | null {
  return page(URL.dashboard, html).doc.querySelector(selector);
}

describe("HDFC's two-step-verification popup: what the adapter taps", () => {
  it.each(['desktop', 'mobile'] as const)('%s: on both screens it taps Do It Later, and only that button', (layout) => {
    for (const popup of [POPUP, LATER]) {
      const html = withPopup(dash(layout), popup);
      const p = page(URL.dashboard, html);
      expect(hdfcAdapter.classify(p).view).toBe('home');
      const a = next(html);
      expect(a).toMatchObject({ type: 'click', label: 'Do It Later' });
      const sel = (a as { selector: string }).selector;
      const all = Array.from(p.doc.querySelectorAll(sel));
      expect(all).toHaveLength(1);
      expect(all[0].tagName).toBe('BUTTON');
      expect(norm(all[0].textContent)).toBe('do it later');
      // The tap carries its own blockers, which let this popup through and fit the Android plugin
      // (at most 16, each at most 512 characters, as the selector itself).
      const own = (a as { blockers?: readonly string[] }).blockers ?? [];
      expect(own.length).toBeGreaterThan(0);
      expect(own.length).toBeLessThanOrEqual(16);
      for (const b of own) expect(b.length).toBeLessThanOrEqual(512);
      expect(sel.length).toBeLessThanOrEqual(512);
      expect(own.some((b) => p.doc.querySelector(b))).toBe(false);
      // Every other action keeps the adapter's blockers, under which the popup blocks: nothing else
      // (a navigation link, logout) is tapped while it shows.
      expect(hdfcAdapter.blockers.some((b) => p.doc.querySelector(b))).toBe(true);
    }
  });

  it("each screen's part of the selector reaches only its own screen's Do It Later, never Secure Now (the buttons swap places and colours)", () => {
    const sel = (next(withPopup(dash('mobile'), POPUP)) as { selector: string }).selector;
    expect((next(withPopup(dash('mobile'), LATER)) as { selector: string }).selector).toBe(sel);
    const parts = sel.split(', ');
    expect(parts).toHaveLength(2);
    // The first screen's part, then the second's: each matches only on its own screen.
    const hits = parts.map((part) => [POPUP, LATER].map((popup) => Array.from(page(URL.dashboard, withPopup(dash('mobile'), popup)).doc.querySelectorAll(part)).map((el) => norm(el.textContent))));
    expect(hits).toEqual([
      [['do it later'], []],
      [[], ['do it later']],
    ]);
    // A popup whose labels sit the other way round in the same markup is not tapped at all: the button
    // named Do It Later is not the one the selector reaches.
    const swap = (popup: string) => popup.replace('> Secure Now <', '> @@ <').replace('> Do It Later <', '> Secure Now <').replace('> @@ <', '> Do It Later <');
    for (const popup of [POPUP, LATER]) {
      expect(swap(popup)).not.toBe(popup);
      expect(next(withPopup(dash('mobile'), swap(popup)))).toEqual({ type: 'blocked', reason: 'unknown_page' });
    }
    expect(target(dash('mobile'), sel)).toBeNull();
  });

  const LOGGED_IN = (JSON.parse(fs.readFileSync(path.join(DIR, '..', 'real.json'), 'utf8')) as { loggedIn: { file: string; url: string }[] }).loggedIn.filter(
    (x) => !x.file.includes('-derived') && !x.file.includes('logged-out') && !x.file.includes('logout-confirm'),
  );

  it.each(LOGGED_IN.map((x) => [x.file, x.url]))('over the saved %s, the popup on either screen: Do It Later is tapped, and its own blockers let it through', (file, url) => {
    for (const popup of [POPUP, LATER]) {
      const html = withPopup(read(file.replace('real/', '')), popup);
      const p = page(url, html);
      const c = hdfcAdapter.classify(p);
      expect(['home', 'accounts', 'fds', 'unknown']).toContain(c.view);
      for (const g of [goal, { kind: 'fds' as const, account: SAVINGS }]) {
        const a = hdfcAdapter.next(g, p, c) as { type: string; label?: string; blockers?: readonly string[] };
        expect(a).toMatchObject({ type: 'click', label: 'Do It Later' });
        for (const b of a.blockers ?? []) expect(Array.from(p.doc.querySelectorAll(b)).filter(isRendered)).toEqual([]);
      }
    }
  });

  it("with HDFC's slow-internet banner drawn as well, the popup is still dismissed", () => {
    const html = read('dashboard-mobile.html');
    const drawn = html.replace('network-alert-container low-bandwidth" style="visibility: hidden;"', 'network-alert-container low-bandwidth" style="visibility: visible;"');
    expect(drawn).not.toBe(html);
    const p = page(URL.dashboard, withPopup(drawn, POPUP));
    const a = hdfcAdapter.next(goal, p, hdfcAdapter.classify(p)) as { type: string; blockers?: readonly string[] };
    expect(a).toMatchObject({ type: 'click', label: 'Do It Later' });
    for (const b of a.blockers ?? []) expect(Array.from(p.doc.querySelectorAll(b)).filter(isRendered)).toEqual([]);
  });

  it('the name is matched without regard to case or spacing', () => {
    const odd = POPUP.replace('> Do It Later </button>', '>\n  do   it LATER\n</button>');
    expect(odd).not.toBe(POPUP);
    expect(next(withPopup(dash('desktop'), odd))).toMatchObject({ type: 'click', label: 'Do It Later' });
  });

  it('with the money-transfer switch HDFC can show in the popup, still only Do It Later (the switch is never a target)', () => {
    const section =
      '<div class="grey-background holdings-stacked-chart mt-3 d-flex pr-1 mb-3"><div class="d-flex col-10"><div class="py-3 pl-3"><img alt="enable-transfer-toggle" src="assets/common-assets-bank/images/enable-transfer-auth.svg"></div><div class="py-4 pl-4"><div class="bb-heading-3 bb-text-semi-bold"> Also, Enable Money Transfer </div><div class="text-info bb-subtitle pt-1">Add payees instantly and send money.</div></div></div><div class="col-2 pt-4 pr-3 text-end"><bb-switch-ui labelposition="right"><label class="bb-switch"><input type="checkbox" class="bb-switch__input" role="switch"><span class="bb-switch__slider"></span></label></bb-switch-ui></div></div>';
    const withSwitch = POPUP.replace('<hr class="my-4">', `${section}<hr class="my-4">`);
    expect(withSwitch).not.toBe(POPUP);
    const html = withPopup(dash('mobile'), withSwitch);
    const a = next(html) as { type: string; selector: string };
    expect(a).toMatchObject({ type: 'click', label: 'Do It Later' });
    expect(norm(target(html, a.selector)?.textContent)).toBe('do it later');
  });

  it('nothing is tapped when the popup is not on an HDFC logged-in page, or is not that popup', () => {
    const html = withPopup(dash('desktop'), POPUP);
    // Not a logged-in address (a sign-in page, another site): never tapped.
    for (const url of [`${ORIGIN}/retail-app/select-context`, `${ORIGIN}/auth/realms/retail/protocol/openid-connect/auth`, 'https://example.com/retail-app/dashboard']) {
      expect(next(html, url)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    }
    // HDFC's real sign-in page with the same popup over it: never tapped.
    const signIn = withPopup(read('login.html'), POPUP);
    expect(signIn).toContain('security-lock.svg');
    expect(next(signIn).type).not.toBe('click');
    // A logged-in address whose page is not HDFC's real app (a synthetic dashboard) with the same popup: never tapped.
    const synthetic = fs.readFileSync(path.join(DIR, '..', 'desktop', 'dashboard.html'), 'utf8').replace('</body>', `${POPUP}</body>`);
    expect(synthetic).toContain('security-lock.svg');
    expect(next(synthetic)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    // The button renamed: not Do It Later, so nothing is tapped.
    for (const name of ['Do It Now', 'Do It Later Now', 'Secure Now']) {
      expect(next(withPopup(dash('desktop'), POPUP.replace('> Do It Later </button>', `> ${name} </button>`)))).toEqual({ type: 'blocked', reason: 'unknown_page' });
    }
    // Two buttons named Do It Later: which one? Nothing is tapped.
    expect(next(withPopup(dash('desktop'), POPUP.replace('> Secure Now </button>', '> Do It Later </button>')))).toEqual({ type: 'blocked', reason: 'unknown_page' });
    // Another dialog with a Do It Later button (HDFC's logout confirmation reworded): not this popup.
    const other = read('logout-confirm-mobile.html').replace(/>\s*Cancel\s*<\/button>/, '> Do It Later </button>');
    expect(next(other)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    // The popup with a second dialog over it: stops, and the host refuses any tap meanwhile.
    const two = withPopup(dash('desktop'), POPUP).replace('</body>', '<div role="alertdialog" aria-modal="true"><p>Your session will expire.</p><button type="button">OK</button></div></body>');
    expect(next(two)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    const p = page(URL.dashboard, two);
    expect(hdfcAdapter.blockers.some((b) => p.doc.querySelector(b))).toBe(true);
  });

  it('a popup that asks about the password, on either screen, is a security prompt: nothing on it is tapped', () => {
    for (const pw of [
      POPUP.replace('> Make your transactions more secure <', '> Please reset your password <'),
      LATER.replace('> Secure your transactions later?<', '> Your password has expired<'),
    ]) {
      expect([POPUP, LATER]).not.toContain(pw);
      const p = page(URL.dashboard, withPopup(dash('desktop'), pw));
      const c = hdfcAdapter.classify(p);
      expect(c.view).toBe('security_prompt');
      expect(hdfcAdapter.next(goal, p, c)).toEqual({ type: 'blocked', reason: 'security_prompt' });
    }
  });

  it('the popup closing (its window no longer shown) is waited on, not tapped; another closing dialog stops the read', () => {
    const closing = LATER.replace('class="d-block modal modal-hide-overlay fade show"', 'class="d-block modal modal-hide-overlay fade"');
    expect(closing).not.toBe(LATER);
    expect(next(withPopup(dash('desktop'), closing))).toMatchObject({ type: 'waitFor' });
    const other = read('logout-confirm-mobile.html').replace('class="d-block modal safe-deposits-locker-modal fade show"', 'class="d-block modal safe-deposits-locker-modal fade"');
    expect(other).not.toBe(read('logout-confirm-mobile.html'));
    expect(next(other)).toEqual({ type: 'blocked', reason: 'unknown_page' });
  });

  it("the tap's own blockers let only this popup through: any other dialog, a reset-password control or the update-password form refuses it", () => {
    const own = (next(withPopup(dash('desktop'), POPUP)) as { blockers: readonly string[] }).blockers;
    const blocks = (html: string) => own.some((b) => Array.from(page(URL.dashboard, html).doc.querySelectorAll(b)).length > 0);
    for (const popup of [POPUP, LATER]) expect(blocks(withPopup(dash('desktop'), popup))).toBe(false);
    const extra = (html: string) => withPopup(dash('desktop'), POPUP).replace('</body>', `${html}</body>`);
    expect(blocks(extra('<div role="alertdialog" aria-modal="true"><p>Your session will expire soon.</p><button type="button">OK</button></div>'))).toBe(true);
    expect(blocks(extra('<div role="dialog"><p>Please reset your password!</p><button data-role="reset-password">Reset Password</button></div>'))).toBe(true);
    expect(blocks(extra('<form id="kc-passwd-update-form"><input type="password"></form>'))).toBe(true);
    // HDFC's own logout confirmation (live) and the same reworded with a Do It Later: both refuse it.
    expect(blocks(read('logout-confirm-mobile.html'))).toBe(true);
    expect(blocks(read('logout-confirm-mobile.html').replace(/>\s*Cancel\s*<\/button>/, '> Do It Later </button>'))).toBe(true);
    // Each of the popup's dialog elements (the window and its content) is let through by its own blocker.
    const p = page(URL.dashboard, withPopup(dash('desktop'), POPUP));
    for (const b of own) expect(Array.from(p.doc.querySelectorAll(b))).toEqual([]);
  });

  it('a popup HDFC opened before this one, under it (marked aria-hidden as HDFC does), stops the read; the tap is refused too', () => {
    const lower = (body: string) =>
      `<ngb-modal-window tabindex="-1" class="d-block modal fade show" aria-hidden="true"><div class="modal-dialog modal-dialog-centered"><div class="modal-content"><div cdktrapfocus="" class="modal-content-container" role="alertdialog" aria-modal="true">${body}</div></div></div></ngb-modal-window>`;
    const stack = (body: string) => {
      const html = withPopup(dash('desktop'), POPUP);
      const out = html.replace('<ngb-modal-backdrop', `${lower(body)}<ngb-modal-backdrop`);
      expect(out).not.toBe(html);
      return out;
    };
    const reset = stack('<p class="text-center bb-heading-2">Please reset your password!</p><div class="bb-button-bar"><button class="btn btn-primary" type="button">Reset Password</button></div>');
    expect(next(reset)).toEqual({ type: 'blocked', reason: 'security_prompt' });
    const other = stack('<p class="text-center bb-heading-2">Your session will expire soon.</p><div class="bb-button-bar"><button class="btn btn-primary" type="button">OK</button></div>');
    expect(next(other)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    // At the moment of the tap the host sees it too: the tap's own blockers match the lower popup.
    const own = (next(withPopup(dash('desktop'), POPUP)) as { blockers: readonly string[] }).blockers;
    // (by the test host's rule: a match that is drawn)
    for (const html of [reset, other]) expect(own.some((b) => Array.from(page(URL.dashboard, html).doc.querySelectorAll(b)).some(isRendered))).toBe(true);
  });

  it('a Reset Password control inside the popup itself makes it a security prompt and refuses the tap', () => {
    const own = (next(withPopup(dash('desktop'), POPUP)) as { blockers: readonly string[] }).blockers;
    const inside = withPopup(dash('desktop'), POPUP.replace('<hr class="my-4">', '<button type="button" data-role="reset-password">Reset</button><hr class="my-4">'));
    const p = page(URL.dashboard, inside);
    expect(hdfcAdapter.classify(p).view).toBe('security_prompt');
    expect(own.some((b) => p.doc.querySelector(b))).toBe(true);
  });

  it('a password notice on the page under the popup stops the read: Do It Later is not tapped', () => {
    const notice = withPopup(dash('desktop'), POPUP).replace('<bb-dashboard-wrapper', '<div role="alert"><h2>Please change your password</h2></div><bb-dashboard-wrapper');
    expect(notice).not.toBe(withPopup(dash('desktop'), POPUP));
    expect(next(notice)).toEqual({ type: 'blocked', reason: 'security_prompt' });
  });

  it('over an HDFC app page not drawn yet (an unknown page), the popup is dismissed too', () => {
    const shell = withPopup(read('fds-none-desktop.html').replace(/<bb-fixed-deposit-wrapper[\s\S]*<\/bb-fixed-deposit-wrapper>/, ''), POPUP);
    const p = page(URL.dashboard, shell);
    const c = hdfcAdapter.classify(p);
    expect(c.view).toBe('unknown');
    for (const g of [{ kind: 'login' as const }, goal]) expect(hdfcAdapter.next(g, p, c)).toMatchObject({ type: 'click', label: 'Do It Later' });
  });
});

/**
 * The accepted sign-in on HDFC's real page, then its app with the popup open over the dashboard.
 * `popup` decides what each Do It Later tap shows next: the next screen, or the dashboard again.
 */
function popupHost(clock: ConstructorParameters<typeof FakeHost>[0]['clock'], loginId: string, layout: Layout, screens: string[], taps: string[]): FakeHost {
  const at = (k: string) => `${LOGIN_PAGE.url}#${k}`;
  const LOGIN = read('login.html');
  const STEP2 = LOGIN.replace(/class="login-step-2([^"]*?) slide-collapsed"/g, 'class="login-step-2$1"');
  const d = dash(layout);
  const key = (k: number) => `${URL.dashboard}#popup-${k}`;
  // The dashboard first shows screens[0]; each Do It Later shows the next screen, then the dashboard.
  let shown = 0;
  const contentOf: Record<string, string> = {};
  screens.forEach((s, k) => (contentOf[key(k)] = withPopup(d, s)));
  const doItLater = (selector: string): Transition => ({
    decide: () => {
      // What the host clicks: the first element the selector matches in what is showing now.
      const html = shown < screens.length ? contentOf[key(shown)] : d;
      taps.push(norm(page(URL.dashboard, html).doc.querySelector(selector)?.textContent));
      shown += 1;
      return { morph: shown < screens.length ? key(shown) : `${URL.dashboard}#closed` };
    },
  });
  const pages: Record<string, FakePage> = {
    [LOGIN_PAGE.url]: { html: LOGIN, title: LOGIN_PAGE.title },
    [at('step-2')]: { html: STEP2, title: LOGIN_PAGE.title },
    [at('channel')]: { html: read('after-login-channel.html'), title: LOGIN_PAGE.title },
    [at('otp')]: { html: read('after-login-otp.html'), title: LOGIN_PAGE.title },
    [URL.dashboard]: { html: contentOf[key(0)], title: 'HDFC Bank' },
    [`${URL.dashboard}#closed`]: { html: d, title: 'HDFC Bank' },
    [URL.loggedOut]: { html: read('logged-out.html'), title: 'HDFC Bank' },
  };
  screens.forEach((_, k) => (pages[key(k)] = { html: contentOf[key(k)], title: 'HDFC Bank' }));
  const clicks: Record<string, Record<string, Transition>> = {
    [LOGIN_PAGE.url]: { [SEL.login]: { morph: at('channel') }, [SEL.getOtp]: { morph: at('otp') }, [SEL.otpSubmit]: { goto: URL.dashboard } },
  };
  // Every Do It Later the adapter may ask for on the dashboard (the screens' selectors as it names them).
  const dilSelectors = new Set(screens.map((s) => (next(withPopup(d, s)) as { selector?: string }).selector).filter((s): s is string => !!s));
  const dashRules: Record<string, Transition> = Object.fromEntries([...dilSelectors].map((s) => [s, doItLater(s)]));
  const add = (url: string, html: string, rules: Record<string, Transition>) => {
    pages[url] = { html, title: 'HDFC Bank' };
    clicks[url] = rules;
  };
  if (layout === 'desktop') {
    clicks[URL.dashboard] = { ...dashRules, [SEL.accounts]: { goto: URL.accounts } };
    add(URL.accounts, read('accounts-desktop.html'), { [SEL.fdRd]: { goto: `${URL.accounts}#fd-menu` }, [SEL.logout]: { goto: `${URL.accounts}#logout` } });
    add(`${URL.accounts}#logout`, read('logout-confirm-mobile.html'), { [SEL.logoutConfirm]: { goto: URL.loggedOut } });
    add(`${URL.accounts}#fd-menu`, read('accounts-desktop-fd-menu.html'), { [SEL.fixedDeposit]: { goto: URL.fds } });
    add(URL.fds, read('fds-desktop.html'), { [SEL.accounts]: { goto: URL.accounts }, [SEL.logout]: { goto: `${URL.fds}#logout` } });
    add(`${URL.fds}#logout`, read('logout-confirm-mobile.html'), { [SEL.logoutConfirm]: { goto: URL.loggedOut } });
  } else {
    const open = (html: string) => html.replace('bb-layout bb-layout--horizontal-nav p-0"', 'bb-layout bb-layout--horizontal-nav p-0 bb-layout--nav-expanded"');
    const fdOpen = (html: string) =>
      html
        .replace(/(id="bb-menu-header-deposits-button-mb"[^>]*?)aria-expanded="false"/, '$1aria-expanded="true"')
        .replace(/(id="deposits-menu-dropdown-mb"[^>]*?class="dropdown-menu)/, '$1 show');
    const fdRdMb = 'bb-mega-menu-nav-ui a#bb-menu-header-deposits-button-mb';
    const fixedMb = 'bb-mega-menu-nav-ui #deposits-menu-dropdown-mb a[href="/retail-app/deposits/fixed-deposits"]';
    clicks[URL.dashboard] = { ...dashRules, [SEL.sidebar]: { goto: `${URL.dashboard}#menu` } };
    add(`${URL.dashboard}#menu`, open(d), { [SEL.accounts]: { goto: URL.accounts } });
    add(URL.accounts, read('accounts-mobile.html'), { [SEL.sidebar]: { goto: `${URL.accounts}#menu` }, [SEL.logout]: { goto: `${URL.accounts}#logout` } });
    add(`${URL.accounts}#menu`, read('accounts-mobile-menu.html'), { [fdRdMb]: { goto: `${URL.accounts}#fd-menu` } });
    add(`${URL.accounts}#fd-menu`, fdOpen(read('accounts-mobile-menu.html')), { [fixedMb]: { goto: URL.fds } });
    add(URL.fds, read('fds-mobile.html'), { [SEL.sidebar]: { goto: `${URL.fds}#menu` }, [SEL.logout]: { goto: `${URL.fds}#logout` } });
    add(`${URL.fds}#logout`, read('logout-confirm-mobile.html'), { [SEL.logoutConfirm]: { goto: URL.loggedOut } });
    add(`${URL.fds}#menu`, open(read('fds-mobile.html')), { [SEL.accounts]: { goto: URL.accounts } });
    add(`${URL.accounts}#logout`, read('logout-confirm-mobile.html'), { [SEL.logoutConfirm]: { goto: URL.loggedOut } });
  }
  return new FakeHost({
    pages,
    clicks,
    fills: { [LOGIN_PAGE.url]: { [SEL.user]: { morph: at('step-2') } } },
    redirects: { [hdfcAdapter.loginUrl]: LOGIN_PAGE.url },
    clock,
    secrets: fixedSecrets({ [loginId]: { username: 'SENTINEL-USER', password: 'SENTINEL-PASS' } }),
  });
}

function login(id: string): LoginTarget {
  return { id, bank: 'HDFC', label: 'HDFC - popup', loginMode: 'auto', accounts: [SAVINGS] };
}

describe("HDFC's two-step-verification popup after login, through the engine (auto)", () => {
  it.each(['desktop', 'mobile'] as const)('%s: Do It Later on both screens, then the balance and the FDs are read', async (layout) => {
    const t = login(`hdfc-popup-${layout}`);
    const taps: string[] = [];
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => popupHost(c, t.id, layout, [POPUP, LATER], taps), logins: [t], answers: [{ value: '123456' }], options: { userWaitMs: 60_000 } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done']);
    expect(r.sink.saves).toEqual([
      expect.objectContaining({ accountId: 'acc-1234', balance: 50_000, fds: [{ principal: 50_000, maturityDate: '2028-03-05' }, { principal: 75_000, maturityDate: '2029-08-01' }] }),
    ]);
    // Exactly the two Do It Later taps, each on the Do It Later button showing at that moment.
    expect(taps).toEqual(['do it later', 'do it later']);
    expect(r.host.clicks()).not.toContain(SEL.showBalance);
    // Then HDFC's own logout, as without the popup.
    expect(r.host.clicks().slice(-2)).toEqual([SEL.logout, SEL.logoutConfirm]);
    expect((await r.host.windows()).find((w) => w.focused)?.url).toBe(URL.loggedOut);
  });

  it('two popups in a row are both dismissed (four taps), then the balance and the FDs are read', async () => {
    const t = login('hdfc-popup-twice');
    const taps: string[] = [];
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => popupHost(c, t.id, 'mobile', [POPUP, LATER, POPUP, LATER], taps), logins: [t], answers: [{ value: '123456' }], options: { userWaitMs: 60_000 } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done']);
    expect(taps).toEqual(['do it later', 'do it later', 'do it later', 'do it later']);
  });

  it('a dialog that comes up after the read, before the tap, makes the host refuse it: nothing is tapped', async () => {
    const t = login('hdfc-popup-race');
    const taps: string[] = [];
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => popupHost(c, t.id, 'desktop', [POPUP, LATER], taps), logins: [t], answers: [{ value: '123456' }], options: { userWaitMs: 60_000 } });
    const balanceRunning = () => r.events.some((e) => e.type === 'step_changed' && e.step.kind === 'balance' && e.step.status === 'running');
    let armed = true;
    r.host.onSnapshot = (snap) => {
      // The balance step's read of the popup, after which it picks Do It Later: another dialog comes up now.
      if (armed && snap.url === URL.dashboard && balanceRunning() && snap.html.includes('security-lock.svg')) {
        armed = false;
        r.host.pageOverlay('<div role="alertdialog" aria-modal="true"><p>Your session will expire soon.</p><button type="button">OK</button></div>');
      }
    };
    const summary = await r.run();
    expect(armed).toBe(false);
    // The host refused the very Do It Later tap the engine chose (its own blockers saw the new dialog).
    const refused = r.host.log.filter((a) => a.op === 'refused');
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ url: URL.dashboard });
    expect((refused[0] as { selector: string }).selector).toContain('security-lock.svg');
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=failed(layout_changed)', 'fds:1234=failed(layout_changed)']);
    expect(taps).toEqual([]);
  });

  it('a reset-password popup HDFC opened under the two-step popup stops the run as a security prompt: nothing is tapped', async () => {
    const t = login('hdfc-popup-stacked');
    const taps: string[] = [];
    const lower =
      '<ngb-modal-window tabindex="-1" class="d-block modal fade show" aria-hidden="true"><div class="modal-dialog"><div class="modal-content"><div class="modal-content-container" role="alertdialog" aria-modal="true"><p class="bb-heading-2">Please reset your password!</p><div class="bb-button-bar"><button class="btn btn-primary" type="button">Reset Password</button></div></div></div></div></ngb-modal-window>';
    const stacked = POPUP.replace('<ngb-modal-backdrop', `${lower}<ngb-modal-backdrop`);
    expect(stacked).not.toBe(POPUP);
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => popupHost(c, t.id, 'desktop', [stacked, LATER], taps), logins: [t], answers: [{ value: '123456' }], options: { userWaitMs: 60_000 } });
    const summary = await r.run();
    expect(stepCodes(summary).slice(0, 2)).toEqual(['login=done', 'balance:1234=failed(security_prompt)']);
    expect(taps).toEqual([]);
    expect(r.host.clicks().filter((x) => x.includes('bb-button-bar'))).toEqual([]);
  });

  it("a click whose own blockers list is empty keeps the adapter's blockers (an action never runs with none)", async () => {
    const t = login('hdfc-popup-empty-blockers');
    const taps: string[] = [];
    const emptied: BankAdapter = {
      ...hdfcAdapter,
      next: (g, p, c) => {
        const a = hdfcAdapter.next(g, p, c);
        return a.type === 'click' && a.label === 'Do It Later' ? ({ ...a, blockers: [] } as Action) : a;
      },
    };
    const r = adapterRig({ adapter: emptied, host: (c) => popupHost(c, t.id, 'desktop', [POPUP, LATER], taps), logins: [t], answers: [{ value: '123456' }], options: { userWaitMs: 60_000 } });
    const summary = await r.run();
    // The adapter's blockers refuse a tap in the popup: nothing is tapped.
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=failed(layout_changed)', 'fds:1234=failed(layout_changed)']);
    expect(taps).toEqual([]);
  });

  it('a popup that HDFC keeps showing again is dismissed a few times at most, then the step stops', async () => {
    const t = login('hdfc-popup-forever');
    const taps: string[] = [];
    const screens = Array.from({ length: 40 }, (_, k) => (k % 2 === 0 ? POPUP : LATER));
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => popupHost(c, t.id, 'desktop', screens, taps), logins: [t], answers: [{ value: '123456' }], options: { userWaitMs: 60_000 } });
    const summary = await r.run();
    const codes = stepCodes(summary);
    expect(codes[0]).toBe('login=done');
    expect(codes.slice(1)).toEqual(['balance:1234=failed(layout_changed)', 'fds:1234=failed(layout_changed)']);
    // Five in a row per step (the engine's cap for one control on one document), so ten in all, each
    // on the Do It Later showing at that moment.
    expect(taps).toEqual(Array.from({ length: 10 }, () => 'do it later'));
    expect(r.sink.saves).toEqual([]);
  });
});
