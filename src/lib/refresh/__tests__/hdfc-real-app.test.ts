/**
 * HDFC's REAL logged-in app (now.hdfc.bank.in/retail-app/), read and driven by the app.
 *
 * The pages in __fixtures__/hdfc/real/ (dashboard-*, accounts-*, fds-*, logout-confirm-mobile,
 * logged-out) were saved from the owner's own HDFC login in desktop Chrome on 2026-12-07 (a guided
 * capture: the owner logged in, the worker read and opened pages) and scrubbed before anything was read
 * for content: names, account and FD numbers, amounts, dates, scripts and tokens replaced
 * (real.json). The *-mobile pages are the same app at a phone's width (412 px), as the Android
 * WebView draws it.
 *
 * v0.1.5 recognised none of these pages: its logged-in selectors were guesses ([data-role=...]) from
 * HDFC.py, so the dashboard read as an unknown page and the login ended "page looked different" the
 * moment it drew; the accounts list read no account ("**** **** **12 34" splits the last four).
 */
import * as fs from 'fs';
import * as path from 'path';
import { hdfcAdapter } from '../adapters/hdfc';
import type { ParsedPage } from '../adapter';
import { adapterRig } from '../testing/adapter-rig';
import { FakeHost, fixedSecrets, type FakePage, type Transition } from '../testing/fake-host';
import { blockNetwork } from '../testing/network-guard';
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
  fdRdMb: 'bb-mega-menu-nav-ui a#bb-menu-header-deposits-button-mb',
  fixedDeposit: 'bb-mega-menu-nav-ui [aria-labelledby="bb-menu-header-deposits-button"] a[href="/retail-app/deposits/fixed-deposits"]',
  fixedDepositMb: 'bb-mega-menu-nav-ui #deposits-menu-dropdown-mb a[href="/retail-app/deposits/fixed-deposits"]',
  logout: 'bb-header-additional div.logout-icon-container[role="button"][aria-label="Logout"]',
  logoutConfirm: 'ngb-modal-window [role="alertdialog"] button.btn-primary',
  showBalance: 'bb-switch-ui input',
  nextPage: 'bb-pagination-ui ngb-pagination li.page-item:not(.disabled) > a.page-link[aria-label="Next"]',
};

const page = (url: string, html: string): ParsedPage => ({ url, title: 'HDFC', doc: new DOMParser().parseFromString(html, 'text/html') });
const SAVINGS: AccountTarget = { id: 'acc-1234', kind: 'savings', last4: '1234', hasFds: true };

/** What HDFC's sidebar toggle does on a phone (seen live on the accounts page): marks the layout open. */
const sidebarOpen = (html: string) => html.replace('bb-layout bb-layout--horizontal-nav p-0"', 'bb-layout bb-layout--horizontal-nav p-0 bb-layout--nav-expanded"');
/**
 * HDFC's FD/RD menu opened on a phone. ng-bootstrap's dropdown marks its toggle aria-expanded and its
 * menu .show (seen live on desktop; the phone's copy is the same directive).
 */
const fdMenuOpen = (html: string) =>
  html
    .replace(/(id="bb-menu-header-deposits-button-mb"[^>]*?)aria-expanded="false"/, '$1aria-expanded="true"')
    .replace(/(id="deposits-menu-dropdown-mb"[^>]*?class="dropdown-menu)/, '$1 show');

/**
 * A page of a paged FD list at a phone's width, DERIVED from the saved phone list (fds-mobile.html)
 * and the pager saved live on the desktop list (fds-paged-desktop-p*.html: the same component at
 * both widths). HDFC shows 5 FDs per page (perPageDepositList = 5 in its public app code), its heading
 * counts them all ("Fixed Deposits (N)"), and under the rows sit ng-bootstrap's pagination and
 * "Showing <from> - <to> of <N> Deposits". Row i's principal is 10,000 + i.
 */
function pagedFds(from: number, to: number, total: number, opts: { showing?: boolean } = {}): string {
  const html = read('fds-mobile.html');
  // The saved rows, as written in the page: two in a row, each from its own start to the next's.
  const start = '<div class="bb-deposit--text bb-deposit-list-row';
  const a = html.indexOf(start);
  const b = html.indexOf(start, a + 1);
  const end = html.indexOf('<div class="mt-4', b);
  if (a < 0 || b < 0 || end < b) throw new Error('saved FD rows not found');
  const row = html.slice(a, b);
  const rows = Array.from({ length: to - from + 1 }, (_, k) => row.replace('<span class="integer">50,000</span>', `<span class="integer">10,${String(from + k).padStart(3, '0')}</span>`)).join('');
  const pages = Math.ceil(total / 5);
  const current = Math.ceil(to / 5);
  const li = (label: string, enabled: boolean) =>
    `<li class="page-item${enabled ? '' : ' disabled'}"><a aria-label="${label}" class="page-link" href=""${enabled ? '' : ' tabindex="-1" aria-disabled="true"'}><span aria-hidden="true"><bb-icon-ui data-role="pagination-icon-${label.toLowerCase()}"></bb-icon-ui></span></a></li>`;
  const numbers = Array.from({ length: pages }, (_, k) => `<li class="page-item${k + 1 === current ? ' active' : ''}"><a class="page-link" href="">${k + 1}</a></li>`).join('');
  const pager =
    `<div class="mt-4 text-center"><bb-pagination-ui><ngb-pagination role="navigation" class="d-flex justify-content-center bb-pagination"><ul class="pagination">${li('First', current > 1)}${li('Previous', current > 1)}${numbers}${li('Next', current < pages)}${li('Last', current < pages)}</ul></ngb-pagination></bb-pagination-ui>` +
    (opts.showing === false ? '' : `<div class="bb-subtitle fw-normal">Showing ${from} - ${to} of ${total} Deposits </div>`) +
    '</div>';
  const out = html.slice(0, a) + rows + pager + html.slice(end);
  return out.replace(/Fixed Deposits \(\d+\)/g, `Fixed Deposits (${total})`);
}

describe("HDFC's real logged-in pages: what the adapter reads", () => {
  it.each(['desktop', 'mobile'] as const)('%s: dashboard, accounts list and FD list are recognised, in the right layout, with no notice', (layout) => {
    for (const [file, url, view] of [
      [`dashboard-${layout}.html`, URL.dashboard, 'home'],
      [`accounts-${layout}.html`, URL.accounts, 'accounts'],
      [`fds-${layout}.html`, URL.fds, 'fds'],
    ] as const) {
      const c = hdfcAdapter.classify(page(url, read(file)));
      expect({ file, view: c.view, layout: c.layout, notice: c.notice }).toEqual({ file, view, layout: layout as Layout, notice: undefined });
    }
  });

  it.each(['desktop', 'mobile'] as const)('%s: each account on the list with its last four, kind and balance', (layout) => {
    const accounts = hdfcAdapter.extractAccounts(page(URL.accounts, read(`accounts-${layout}.html`)));
    expect(accounts).toEqual([
      { last4: '1234', kind: 'savings', balance: 50_000 },
      { last4: '2345', kind: 'current', balance: 200_000 },
    ]);
  });

  it.each(['desktop', 'mobile'] as const)('%s: each FD with its principal (not its maturity amount) and maturity date', (layout) => {
    const p = page(URL.fds, read(`fds-${layout}.html`));
    const c = hdfcAdapter.classify(p);
    expect(hdfcAdapter.next({ kind: 'fds', account: SAVINGS }, p, c)).toEqual({ type: 'ready' });
    expect(hdfcAdapter.extractFds(p, SAVINGS)).toEqual([
      { principal: 50_000, maturityDate: '2028-03-05' },
      { principal: 75_000, maturityDate: '2029-08-01' },
    ]);
  });

  it('an FD list showing fewer rows than its heading counts is not read (waits, never a partial list)', () => {
    const partial = read('fds-desktop.html').replace('Fixed Deposits (2)', 'Fixed Deposits (3)');
    const p = page(URL.fds, partial);
    const c = hdfcAdapter.classify(p);
    expect(hdfcAdapter.next({ kind: 'fds', account: SAVINGS }, p, c)).toMatchObject({ type: 'waitFor' });
    expect(hdfcAdapter.extractFds(p, SAVINGS)).toEqual([{ principal: NaN, maturityDate: '' }]);
  });

  it("the dashboard's masked totals are never read and the Show Balance switch is never a target", () => {
    for (const layout of ['desktop', 'mobile'] as const) {
      const p = page(URL.dashboard, read(`dashboard-${layout}.html`));
      expect(hdfcAdapter.extractAccounts(p)).toEqual([]);
      const c = hdfcAdapter.classify(p);
      for (const goal of [{ kind: 'balance' as const, account: SAVINGS }, { kind: 'fds' as const, account: SAVINGS }]) {
        const next = hdfcAdapter.next(goal, p, c);
        expect(next.type).toBe('click');
        expect((next as { selector: string }).selector).not.toMatch(/switch|balance/i);
      }
    }
  });

  it("HDFC's slow-internet banner (role alertdialog, shown by its container) is not a dialog that stops the read", () => {
    const shown = read('accounts-desktop.html').replace('network-alert-container low-bandwidth" style="visibility: hidden;"', 'network-alert-container low-bandwidth" style="visibility: visible;"');
    expect(shown).not.toBe(read('accounts-desktop.html'));
    const p = page(URL.accounts, shown);
    const c = hdfcAdapter.classify(p);
    expect(c.view).toBe('accounts');
    expect(hdfcAdapter.next({ kind: 'balance', account: SAVINGS }, p, c)).toEqual({ type: 'ready' });
    for (const b of hdfcAdapter.blockers) {
      for (const el of Array.from(p.doc.querySelectorAll(b))) expect(el.closest('.network-alert-container')).toBeNull();
    }
  });

  it('a single savings account (most HDFC logins: the single-account view, from HDFC\'s public template) is read too', () => {
    const p = page(URL.accounts, read('accounts-single-derived.html'));
    expect(hdfcAdapter.classify(p).view).toBe('accounts');
    expect(hdfcAdapter.extractAccounts(p)).toEqual([{ last4: '1234', kind: 'savings', balance: 50_000 }]);
  });

  it('logout: the header icon, then "Logout" in HDFC\'s own confirmation; nothing under any other dialog', () => {
    const acc = page(URL.accounts, read('accounts-mobile.html'));
    expect(hdfcAdapter.logout!(acc, hdfcAdapter.classify(acc))).toEqual({ type: 'click', selector: SEL.logout, label: 'Logout' });
    const confirm = page(URL.accounts, read('logout-confirm-mobile.html'));
    const cc = hdfcAdapter.classify(confirm);
    expect(hdfcAdapter.logout!(confirm, cc)).toEqual({ type: 'click', selector: SEL.logoutConfirm, label: 'Confirm logout' });
    // A read under that dialog stops: it is not one the read may tap through.
    expect(hdfcAdapter.next({ kind: 'balance', account: SAVINGS }, confirm, cc)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    // A dialog that is not about logging out is never confirmed.
    const other = page(URL.accounts, read('logout-confirm-mobile.html').replace('Are you sure you want to logout?', 'Your session is about to expire.'));
    expect(hdfcAdapter.logout!(other, hdfcAdapter.classify(other))).toBeNull();
  });

  it("any other dialog on the real app, HDFC's two-step-verification popup with Do It Later included (not seen live yet), stops the read untouched", () => {
    const popup = read('logout-confirm-mobile.html')
      .replace('Are you sure you want to logout?', 'Make your transactions more secure. Upgrade your Two-Step Verification.')
      .replace(/<img[^>]*alt="Logout Icon"[^>]*>/, '')
      .replace(/>\s*Logout\s*<\/button>/, '> Secure Now </button>')
      .replace(/>\s*Cancel\s*<\/button>/, '> Do It Later </button>');
    const p = page(URL.dashboard, popup);
    const c = hdfcAdapter.classify(p);
    expect(hdfcAdapter.next({ kind: 'balance', account: SAVINGS }, p, c)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    expect(hdfcAdapter.logout!(p, c)).toBeNull();
    // And the host refuses any action while it shows: a blocker matches it.
    expect(hdfcAdapter.blockers.some((b) => p.doc.querySelector(b))).toBe(true);
  });

  it("HDFC's logout confirmation is the one real-app dialog the host lets the app tap in", () => {
    const confirm = page(URL.accounts, read('logout-confirm-mobile.html'));
    expect(hdfcAdapter.blockers.some((b) => confirm.doc.querySelector(b))).toBe(false);
    const asOther = page(URL.accounts, read('logout-confirm-mobile.html').replace(/<img[^>]*alt="Logout Icon"[^>]*>/, ''));
    expect(hdfcAdapter.blockers.some((b) => asOther.doc.querySelector(b))).toBe(true);
  });

  it('an FD principal with paise keeps them', () => {
    const paise = read('fds-desktop.html').replace('<span class="integer">50,000</span><span class="decimal-separator">.</span><span class="decimals">00</span>', '<span class="integer">50,000</span><span class="decimal-separator">.</span><span class="decimals">50</span>');
    expect(paise).not.toBe(read('fds-desktop.html'));
    expect(hdfcAdapter.extractFds(page(URL.fds, paise), SAVINGS)[0]).toEqual({ principal: 50_000.5, maturityDate: '2028-03-05' });
  });

  it('the accounts list address is a logged-in page', () => {
    expect(hdfcAdapter.urlState(URL.accounts)).toBe('post_login');
    expect(hdfcAdapter.urlState(URL.loggedOut)).toBe('unknown');
  });
});

/** The accepted sign-in on HDFC's real page, then its app, as HDFC navigates between them. */
function realHost(clock: ConstructorParameters<typeof FakeHost>[0]['clock'], loginId: string, layout: Layout, accounts: 'two' | 'single', fdPages?: string[], fdLoading?: { html: string; ms: number }): FakeHost {
  const at = (k: string) => `${LOGIN_PAGE.url}#${k}`;
  const LOGIN = read('login.html');
  const STEP2 = LOGIN.replace(/class="login-step-2([^"]*?) slide-collapsed"/g, 'class="login-step-2$1"');
  const acc = accounts === 'single' ? read('accounts-single-derived.html') : read(`accounts-${layout}.html`);
  const dash = read(`dashboard-${layout}.html`);
  // fdPages replaces the saved FD list: its first page, then (Next) each following page drawn in
  // place, at the same address and in the same document, as HDFC's app does.
  const fds = fdPages ? fdPages[0] : read(`fds-${layout}.html`);
  const pageKey = (k: number) => `${URL.fds}#page-${k + 1}`;
  // The host keys a click by address, which stays the same: Next shows the page after the one shown.
  let shown = 0;
  const nextPage = (): Record<string, Transition> =>
    fdPages && fdPages.length > 1 ? { [SEL.nextPage]: { decide: () => (shown + 1 < fdPages.length ? { morph: pageKey(++shown) } : null) } } : {};
  const pages: Record<string, FakePage> = {
    [LOGIN_PAGE.url]: { html: LOGIN, title: LOGIN_PAGE.title },
    [at('step-2')]: { html: STEP2, title: LOGIN_PAGE.title },
    [at('channel')]: { html: read('after-login-channel.html'), title: LOGIN_PAGE.title },
    [at('otp')]: { html: read('after-login-otp.html'), title: LOGIN_PAGE.title },
    [URL.loggedOut]: { html: read('logged-out.html'), title: 'HDFC Bank' },
  };
  const clicks: Record<string, Record<string, Transition>> = {
    [LOGIN_PAGE.url]: { [SEL.login]: { morph: at('channel') }, [SEL.getOtp]: { morph: at('otp') }, [SEL.otpSubmit]: { goto: URL.dashboard } },
  };
  const add = (url: string, html: string, rules: Record<string, Transition>) => {
    pages[url] = { html, title: 'HDFC Bank' };
    clicks[url] = rules;
  };
  if (layout === 'desktop') {
    add(URL.dashboard, dash, { [SEL.accounts]: { goto: URL.accounts } });
    // The confirmation is the same component at both widths (bb-logout-confirm-modal): the saved phone copy.
    add(URL.accounts, acc, { [SEL.fdRd]: { goto: `${URL.accounts}#fd-menu` }, [SEL.logout]: { goto: `${URL.accounts}#logout` } });
    add(`${URL.accounts}#logout`, read('logout-confirm-mobile.html'), { [SEL.logoutConfirm]: { goto: URL.loggedOut } });
    add(`${URL.accounts}#fd-menu`, read('accounts-desktop-fd-menu.html'), { [SEL.fixedDeposit]: fdLoading ? { goto: `${URL.fds}`, thenMorph: { page: `${URL.fds}#loaded`, afterMs: fdLoading.ms } } : { goto: URL.fds } });
    add(URL.fds, fds, { [SEL.accounts]: { goto: URL.accounts }, ...nextPage() });
  } else {
    add(URL.dashboard, dash, { [SEL.sidebar]: { goto: `${URL.dashboard}#menu` } });
    add(`${URL.dashboard}#menu`, sidebarOpen(dash), { [SEL.accounts]: { goto: URL.accounts } });
    add(URL.accounts, acc, { [SEL.sidebar]: { goto: `${URL.accounts}#menu` }, [SEL.logout]: { goto: `${URL.accounts}#logout` } });
    add(`${URL.accounts}#menu`, read('accounts-mobile-menu.html'), { [SEL.fdRdMb]: { goto: `${URL.accounts}#fd-menu` } });
    add(`${URL.accounts}#fd-menu`, fdMenuOpen(read('accounts-mobile-menu.html')), { [SEL.fixedDepositMb]: { goto: URL.fds } });
    add(URL.fds, fds, { [SEL.sidebar]: { goto: `${URL.fds}#menu` }, ...nextPage() });
    add(`${URL.fds}#menu`, sidebarOpen(fds), { [SEL.accounts]: { goto: URL.accounts } });
    add(`${URL.accounts}#logout`, read('logout-confirm-mobile.html'), { [SEL.logoutConfirm]: { goto: URL.loggedOut } });
  }
  if (fdLoading) {
    pages[`${URL.fds}#loaded`] = { html: fds, title: 'HDFC Bank' };
    pages[URL.fds] = { html: fdLoading.html, title: 'HDFC Bank' };
  }
  (fdPages ?? []).forEach((html, k) => {
    if (k > 0) pages[pageKey(k)] = { html, title: 'HDFC Bank' };
  });
  return new FakeHost({
    pages,
    clicks,
    fills: { [LOGIN_PAGE.url]: { [SEL.user]: { morph: at('step-2') } } },
    redirects: { [hdfcAdapter.loginUrl]: LOGIN_PAGE.url },
    clock,
    secrets: fixedSecrets({ [loginId]: { username: 'SENTINEL-USER', password: 'SENTINEL-PASS' } }),
  });
}

function target(id: string, accounts: AccountTarget[]): LoginTarget {
  return { id, bank: 'HDFC', label: 'HDFC - real app', loginMode: 'auto', accounts };
}

describe("HDFC's real app through the engine (auto): login, every balance, the FDs, logout", () => {
  it.each(['desktop', 'mobile'] as const)('%s: reads both accounts and both FDs, then logs out', async (layout) => {
    const t = target(`hdfc-real-${layout}`, [SAVINGS, { id: 'acc-2345', kind: 'current', last4: '2345', hasFds: false }]);
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => realHost(c, t.id, layout, 'two'), logins: [t], answers: [{ value: '123456' }], options: { userWaitMs: 60_000 } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:2345=done']);
    const saves = Object.fromEntries(r.sink.saves.map((s) => [s.accountId, s]));
    expect(saves['acc-1234']).toMatchObject({ balance: 50_000, fds: [{ principal: 50_000, maturityDate: '2028-03-05' }, { principal: 75_000, maturityDate: '2029-08-01' }] });
    expect(saves['acc-2345']).toMatchObject({ balance: 200_000 });
    const clicks = r.host.clicks();
    expect(clicks).not.toContain(SEL.showBalance);
    expect(clicks.slice(-2)).toEqual([SEL.logout, SEL.logoutConfirm]);
    expect((await r.host.windows()).find((w) => w.focused)?.url).toBe(URL.loggedOut);
  });

  it('a login with one savings account (the single-account view) reads it', async () => {
    const t = target('hdfc-real-single', [{ ...SAVINGS, hasFds: false }]);
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => realHost(c, t.id, 'desktop', 'single'), logins: [t], answers: [{ value: '123456' }], options: { userWaitMs: 60_000 } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done']);
    expect(r.sink.saves).toEqual([expect.objectContaining({ accountId: 'acc-1234', balance: 50_000 })]);
  });
});

describe("HDFC's real FD list over several pages (more than 5 FDs)", () => {
  const fd = (i: number) => ({ principal: 10_000 + i, maturityDate: '2028-03-05' });
  const P1 = read('fds-paged-desktop-p1.html');
  const P2 = read('fds-paged-desktop-p2.html');
  const P2_PRINCIPALS = Array.from(P2.matchAll(/<button class="bb-stack[\s\S]*?<span class="integer">([\d,]+)<\/span>/g)).map((m) => Number(m[1].replace(/,/g, '')));

  it('desktop, saved live: each page is read with its own rows (5, then 4 of 9), not the whole count', () => {
    const one = page(URL.fds, P1);
    const two = page(URL.fds, P2);
    for (const p of [one, two]) expect(hdfcAdapter.next({ kind: 'fds', account: SAVINGS }, p, hdfcAdapter.classify(p))).toEqual({ type: 'ready' });
    expect(hdfcAdapter.extractFds(one, SAVINGS)).toHaveLength(5);
    expect(hdfcAdapter.extractFds(two, SAVINGS)).toHaveLength(4);
    // Each row's principal (its first amount), in the list's order, as the scrubbed pages show them.
    expect(hdfcAdapter.extractFds(one, SAVINGS).map((f) => f.principal)).toEqual([50_000, 75_000, 75_000, 345_678, 50_000]);
    expect(hdfcAdapter.extractFds(two, SAVINGS).map((f) => f.principal)).toEqual(P2_PRINCIPALS);
    for (const f of [...hdfcAdapter.extractFds(one, SAVINGS), ...hdfcAdapter.extractFds(two, SAVINGS)]) expect(f.maturityDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(hdfcAdapter.fdPages?.position(one)).toEqual({ from: 1, to: 5, total: 9 });
    expect(hdfcAdapter.fdPages?.next(one)).toEqual({ type: 'click', selector: SEL.nextPage, label: 'Next page' });
    expect(hdfcAdapter.fdPages?.position(two)).toEqual({ from: 6, to: 9, total: 9 });
    expect(hdfcAdapter.fdPages?.next(two)).toBeNull();
  });

  it('phone: a page of the list is read when it shows its own rows', () => {
    const p = page(URL.fds, pagedFds(1, 5, 7));
    expect(hdfcAdapter.next({ kind: 'fds', account: SAVINGS }, p, hdfcAdapter.classify(p))).toEqual({ type: 'ready' });
    expect(hdfcAdapter.extractFds(p, SAVINGS)).toEqual([1, 2, 3, 4, 5].map(fd));
    expect(hdfcAdapter.fdPages?.position(p)).toEqual({ from: 1, to: 5, total: 7 });
  });

  it('the saved one-page lists are not paged', () => {
    for (const l of ['desktop', 'mobile']) expect(hdfcAdapter.fdPages?.position(page(URL.fds, read(`fds-${l}.html`)))).toBeNull();
  });

  it('desktop through the engine: all 9 FDs over the 2 saved pages are saved', async () => {
    const t = target('hdfc-real-paged-desktop', [SAVINGS]);
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => realHost(c, t.id, 'desktop', 'two', [P1, P2]), logins: [t], answers: [{ value: '123456' }], options: { userWaitMs: 60_000 } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done']);
    const all = [...hdfcAdapter.extractFds(page(URL.fds, P1), SAVINGS), ...hdfcAdapter.extractFds(page(URL.fds, P2), SAVINGS)];
    expect(r.sink.saves).toEqual([expect.objectContaining({ accountId: 'acc-1234', fds: all })]);
    expect(r.host.clicks().filter((x) => x === SEL.nextPage)).toHaveLength(1);
  });

  it('phone through the engine: 12 FDs over 3 pages are saved', async () => {
    const t = target('hdfc-real-paged-3', [SAVINGS]);
    const pages = [pagedFds(1, 5, 12), pagedFds(6, 10, 12), pagedFds(11, 12, 12)];
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => realHost(c, t.id, 'mobile', 'two', pages), logins: [t], answers: [{ value: '123456' }], options: { userWaitMs: 60_000 } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done']);
    expect(r.sink.saves[0].fds).toEqual(Array.from({ length: 12 }, (_, k) => fd(k + 1)));
  });

  it('a Next that does not move the list saves no FDs (a part is never saved as all)', async () => {
    const t = target('hdfc-real-paged-stuck', [SAVINGS]);
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => realHost(c, t.id, 'desktop', 'two', [P1, P1]), logins: [t], answers: [{ value: '123456' }], options: { userWaitMs: 60_000 } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=failed(layout_changed)']);
    expect(r.sink.saves.every((x) => x.fds === undefined)).toBe(true);
  });

  it('a pager whose place cannot be read is not read', () => {
    const p = page(URL.fds, P1.replace('Showing 1 - 5 of 9 Deposits', ''));
    expect(hdfcAdapter.next({ kind: 'fds', account: SAVINGS }, p, hdfcAdapter.classify(p)).type).not.toBe('ready');
  });
});

describe("HDFC's real Fixed Deposits tab of a login with no FDs (saved live)", () => {
  const NONE = { desktop: read('fds-none-desktop.html'), mobile: read('fds-none-mobile.html') };
  const LOADING = read('fds-none-loading-desktop.html');

  it.each(['desktop', 'mobile'] as const)('%s: the tab with no list, once HDFC has finished loading, reads as no FDs', (layout) => {
    const p = page(URL.fds, NONE[layout]);
    const c = hdfcAdapter.classify(p);
    expect(c.view).toBe('fds');
    expect(hdfcAdapter.next({ kind: 'fds', account: SAVINGS }, p, c)).toEqual({ type: 'ready' });
    expect(hdfcAdapter.extractFds(p, SAVINGS)).toEqual([]);
  });

  it('the same tab while HDFC is still loading (its "Book a new Deposit" tile already showing) is waited on, never read as none', () => {
    const p = page(URL.fds, LOADING);
    expect(p.doc.querySelector('bb-fixed-deposit-wrapper .bb-book-deposit')).not.toBeNull();
    const next = hdfcAdapter.next({ kind: 'fds', account: SAVINGS }, p, hdfcAdapter.classify(p));
    expect(next.type).toBe('waitFor');
    expect(hdfcAdapter.extractFds(p, SAVINGS)).toEqual([{ principal: NaN, maturityDate: '' }]);
  });

  it('only on the Fixed Deposits address, and never with an error on the page or no finished loader', () => {
    const at = (url: string, html: string) => hdfcAdapter.extractFds(page(url, html), SAVINGS);
    expect(at(`${ORIGIN}/retail-app/deposits/fixed-deposits/fcnr`, NONE.desktop)).not.toEqual([]);
    expect(at(URL.fds, NONE.desktop.replace('Loading complete', ''))).not.toEqual([]);
    expect(at(URL.fds, NONE.desktop.replace('<div class="col-12 ng-star-inserted"></div>', '<div class="col-12"><bb-common-error-state-ui></bb-common-error-state-ui></div>'))).not.toEqual([]);
  });

  it.each(['desktop', 'mobile'] as const)('%s through the engine: the FD step is done with no FDs, quickly', async (layout) => {
    const t = target(`hdfc-real-none-${layout}`, [SAVINGS]);
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => realHost(c, t.id, layout, 'two', [NONE[layout]]), logins: [t], answers: [{ value: '123456' }], options: { userWaitMs: 60_000 } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done']);
    expect(r.sink.saves).toEqual([expect.objectContaining({ accountId: 'acc-1234', fds: [] })]);
    // On the FD page the engine read once and did not wait (v0.1.6 waited there round after round).
    expect(r.host.log.filter((x) => x.op === 'waitFor' && x.kind === 'selector' && x.url === URL.fds)).toEqual([]);
  });

  it('desktop through the engine: the tab first read while HDFC is loading, then loaded with no FDs, saves none', async () => {
    const t = target('hdfc-real-none-late', [SAVINGS]);
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => realHost(c, t.id, 'desktop', 'two', [NONE.desktop], { html: LOADING, ms: 4_000 }), logins: [t], answers: [{ value: '123456' }], options: { userWaitMs: 60_000 } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done']);
    expect(r.sink.saves).toEqual([expect.objectContaining({ accountId: 'acc-1234', fds: [] })]);
    // It waited on HDFC's loader at least once, and was not read as none before it finished.
    expect(r.host.log.filter((x) => x.op === 'waitFor' && x.kind === 'selector' && x.url === URL.fds).length).toBeGreaterThanOrEqual(1);
  });

  it('a tab that stays loading never saves no FDs', async () => {
    const t = target('hdfc-real-none-stuck', [SAVINGS]);
    const r = adapterRig({ adapter: hdfcAdapter, host: (c) => realHost(c, t.id, 'desktop', 'two', [LOADING]), logins: [t], answers: [{ value: '123456' }], options: { userWaitMs: 60_000 } });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=failed(layout_changed)']);
    expect(r.sink.saves.every((x) => x.fds === undefined)).toBe(true);
  });

  it('HDFC error state anywhere on the page, or no list with no loader showing, is not read', () => {
    const errorAfter = NONE.desktop.replace('<bb-common-dicgc-banner', '<div class="bb-empty-state-ui -container pt-2"><bb-common-error-state-ui></bb-common-error-state-ui></div><bb-common-dicgc-banner');
    expect(errorAfter).not.toBe(NONE.desktop);
    const p = page(URL.fds, errorAfter);
    expect(hdfcAdapter.next({ kind: 'fds', account: SAVINGS }, p, hdfcAdapter.classify(p))).toEqual({ type: 'blocked', reason: 'unknown_page' });
    const noStatus = page(URL.fds, NONE.desktop.replace('Loading complete', ''));
    expect(hdfcAdapter.next({ kind: 'fds', account: SAVINGS }, noStatus, hdfcAdapter.classify(noStatus))).toEqual({ type: 'blocked', reason: 'unknown_page' });
  });

  it("a login with FDs whose list request failed (HDFC shows its summary card, no list, no error) is not read as none", () => {
    // DERIVED: the saved one-page list with its list removed, as HDFC's template draws it when the list
    // request fails (its catchError leaves the list unset and draws no error state; public app code).
    const html = read('fds-desktop.html');
    const a = html.indexOf('<bb-deposit-list-widget');
    const b = html.indexOf('</bb-deposit-list-widget>') + '</bb-deposit-list-widget>'.length;
    const failed = page(URL.fds, html.slice(0, a) + html.slice(b));
    expect(failed.doc.querySelector('bb-deposit-list-widget')).toBeNull();
    expect(failed.doc.querySelector('bb-fixed-deposit-resident-summary')).not.toBeNull();
    expect(hdfcAdapter.extractFds(failed, SAVINGS)).toEqual([{ principal: NaN, maturityDate: '' }]);
    expect(hdfcAdapter.next({ kind: 'fds', account: SAVINGS }, failed, hdfcAdapter.classify(failed)).type).not.toBe('ready');
  });
});

