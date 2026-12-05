/**
 * HDFC adapter on its SYNTHETIC saved pages (__fixtures__/hdfc). These pages
 * are built from automation/recordings/HDFC.py and the URLs the owner gave;
 * passing here does not show the adapter works on the real HDFC site (see the
 * task's DECISIONS.md).
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Action, Goal, Stage } from '../adapter';
import { hdfcAdapter, parseAmount, parseDate } from '../adapters/hdfc';
import { describeAdapterFixtures, loadFixtureSet, parsePage, type LoadedFixture } from '../testing/fixture-harness';
import { blockNetwork } from '../testing/network-guard';
import type { AccountTarget, LoginMode } from '../types';

blockNetwork();

const DIR = path.join(__dirname, '..', '__fixtures__', 'hdfc');
const O = 'https://now.hdfc.bank.in';
const set = loadFixtureSet(DIR);
const fx = (file: string): LoadedFixture => {
  const f = set.fixtures.find((x) => x.file === file);
  if (!f) throw new Error(`no fixture ${file}`);
  return f;
};
const parsed = (file: string, html?: string) => {
  const f = fx(file);
  const page = parsePage(f.url, html ?? f.html, f.title);
  return { page, c: hdfcAdapter.classify(page) };
};
const account: AccountTarget = { id: 'a', kind: 'savings', last4: '1234', hasFds: true };
const login = (mode?: LoginMode): Goal => (mode ? { kind: 'login', mode } : { kind: 'login' });
const BALANCE: Goal = { kind: 'balance', account };
const FDS: Goal = { kind: 'fds', account };
const next = (file: string, goal: Goal) => {
  const { page, c } = parsed(file);
  return hdfcAdapter.next(goal, page, c);
};
const RESET_MODAL =
  '<div role="dialog" aria-modal="true"><h2>Please reset your password!</h2><p>For your security, please reset your password.</p><button data-role="modal-close">Close</button><button data-role="reset-password">Reset Password</button></div>';
const withModal = (file: string, modal = RESET_MODAL) => fx(file).html.replace('</body>', `${modal}</body>`);

describeAdapterFixtures(hdfcAdapter, DIR);

describe('HDFC fixtures are synthetic and carry no real data', () => {
  const files = set.fixtures.map((f) => f.file);

  it('every page starts with the SYNTHETIC header and the manifest says so', () => {
    for (const f of set.fixtures) expect(f.html.startsWith('<!-- SYNTHETIC:')).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(path.join(DIR, 'expected.json'), 'utf8')) as { _synthetic?: string };
    expect(manifest._synthetic).toMatch(/SYNTHETIC/);
  });

  it('no page, the adapter or its tests hold a run of 5 or more digits other than the synthetic amounts (no account numbers)', () => {
    const SYNTHETIC_AMOUNTS = /\b(123456|50000|100000)\b/g;
    const sources = [
      ...files.map((f) => fs.readFileSync(path.join(DIR, f), 'utf8')),
      fs.readFileSync(path.join(DIR, 'expected.json'), 'utf8'),
      fs.readFileSync(path.join(__dirname, '..', 'adapters', 'hdfc.ts'), 'utf8'),
      fs.readFileSync(path.join(__dirname, '..', 'testing', 'hdfc-scenario.ts'), 'utf8'),
      ...fs.readdirSync(__dirname).filter((f) => f.startsWith('hdfc-')).map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8')),
    ];
    for (const s of sources) {
      const plain = s.replace(SYNTHETIC_AMOUNTS, '');
      expect(plain).not.toMatch(/\d{5,}/);
      expect(plain).not.toMatch(/\d{3,}[ -]\d{3,}[ -]\d{3,}/);
    }
  });

  it('account and phone numbers on the pages are masked to their last four digits', () => {
    const masked = set.fixtures.flatMap((f) => Array.from(f.html.matchAll(/\*+\d+/g), (m) => m[0]));
    expect(masked.length).toBeGreaterThan(0);
    for (const n of masked) expect(n).toMatch(/^\*{2,}\d{4}$/);
  });

  it('no page carries a script, and OAuth parameters are placeholders', () => {
    for (const f of set.fixtures) {
      expect(f.html).not.toMatch(/<script/i);
      const u = new URL(f.url);
      for (const k of ['state', 'nonce', 'code_challenge', 'tab_id']) {
        if (u.searchParams.has(k)) expect(u.searchParams.get(k)).toBe('PLACEHOLDER');
      }
    }
  });
});

describe('HDFC parsing', () => {
  it('reads amounts with paise', () => {
    expect(parseAmount('\u20b91,23,456.78')).toBe(123456.78);
    expect(parseAmount('Rs. 2,500.50')).toBe(2500.5);
    expect(parseAmount('50,000.00')).toBe(50000);
    expect(parseAmount('-\u20b9 75.25')).toBe(-75.25);
    expect(parseAmount('123,456.78')).toBe(123456.78);
    for (const bad of ['', 'n/a', '1,000.505', '--5', '- \u20b9 -5', '12 000', '\u20b9', '1,23,4567', '12,34', '1,2345']) expect(parseAmount(bad)).toBeNaN();
  });

  it('reads HDFC.py dates and refuses anything else', () => {
    expect(parseDate('11 Jun 2026')).toBe('2026-06-11');
    expect(parseDate(' 1 Dec 2027 ')).toBe('2027-12-01');
    for (const bad of ['31 Feb 2027', '11/06/2026', 'June 11 2026', '11 Jux 2026', '']) expect(parseDate(bad)).toBe('');
  });
});

describe('HDFC URLs', () => {
  it.each([
    [`${O}/retail-app/`, 'unknown'],
    [`${O}/retail-app`, 'unknown'],
    [`${O}/auth/realms/retail/protocol/openid-connect/auth?client_id=bb-web-client&state=PLACEHOLDER`, 'pre_login'],
    [`${O}/auth/realms/retail/login-actions/authenticate?tab_id=PLACEHOLDER`, 'pre_login'],
    [`${O}/auth/realms/retail/login-actions/required-action?execution=UPDATE_PASSWORD`, 'security_prompt'],
    [`${O}/auth/realms/retail/protocol/openid-connect/auth?kc_action=update_password`, 'security_prompt'],
    [`${O}/retail-app/select-context`, 'unknown'],
    [`${O}/retail-app/select-context/`, 'unknown'],
    [`${O}/retail-app/dashboard`, 'post_login'],
    [`${O}/retail-app/accounts`, 'post_login'],
    [`${O}/`, 'unknown'],
    ['http://now.hdfc.bank.in/retail-app/dashboard', 'unknown'],
    ['https://now.hdfc.bank.in.example.com/retail-app/dashboard', 'unknown'],
    ['https://evil.example/retail-app/dashboard', 'unknown'],
    ['not a url', 'unknown'],
  ])('%s is %s', (url, want) => {
    expect(hdfcAdapter.urlState(url)).toBe(want);
  });

  it('only the bank origin is allowed, and the login starts at /retail-app/', () => {
    expect(hdfcAdapter.origins).toEqual([O]);
    expect(hdfcAdapter.loginUrl).toBe(`${O}/retail-app/`);
    expect(hdfcAdapter.maxLoginMode).toBe('auto');
    expect(hdfcAdapter.maxLoginSubmits).toBe(1);
    expect(hdfcAdapter.loginAttemptLimit).toBe(3);
  });
});

describe('HDFC security prompt', () => {
  it.each(['desktop/dashboard.html', 'desktop/accounts-multi.html', 'desktop/fds.html', 'desktop/fds-loading.html', 'desktop/login.html', 'desktop/otp.html', 'desktop/otp-method.html', 'desktop/proceed-here.html', 'mobile/dashboard.html', 'mobile/accounts-multi.html'])(
    'the reset-password modal over %s is security_prompt, blocks every action, and next clicks nothing',
    (file) => {
      const html = withModal(file);
      const { page, c } = parsed(file, html);
      expect(c.view).toBe('security_prompt');
      for (const goal of [login('auto'), login('autofill'), login('user_types'), BALANCE, FDS]) {
        expect(hdfcAdapter.next(goal, page, c)).toEqual({ type: 'blocked', reason: 'security_prompt' });
      }
      expect(hdfcAdapter.blockers.some((b) => page.doc.querySelector(b))).toBe(true);
      expect(hdfcAdapter.logout!(page, c)).toBeNull();
    },
  );

  it('the modal is caught by its text alone, without the guessed button markup', () => {
    const modal = '<div role="dialog"><h2>Please reset your password!</h2><p>For your security, please reset your password.</p><button>Close</button><button>Reset Password</button></div>';
    expect(parsed('desktop/dashboard.html', withModal('desktop/dashboard.html', modal)).c.view).toBe('security_prompt');
  });

  it('a hidden modal template is not a prompt and blocks nothing', () => {
    const { page, c } = parsed('desktop/dashboard-reset-hidden.html');
    expect(c.view).toBe('home');
    expect(hdfcAdapter.blockers.some((b) => page.doc.querySelector(b))).toBe(false);
  });

  it('a login error that mentions the password is not a security prompt', () => {
    expect(parsed('desktop/login-error.html').c).toMatchObject({ view: 'login', notice: 'bad_credentials' });
  });

  it('a warning that the access will be locked is not a lock', () => {
    expect(parsed('desktop/login-lock-warning.html').c.notice).toBe('bad_credentials');
    expect(next('desktop/login-locked.html', login('autofill'))).toEqual({ type: 'blocked', reason: 'locked' });
  });
});

const click = (selector: string, label: string): Action => ({ type: 'click', selector, label });
const NEEDS_LOGIN: Stage = { type: 'needs_user', kind: 'login' };

describe('HDFC next: the login', () => {
  it('next never taps Login itself on the login page: the engine fills it and, in auto only, taps Login', () => {
    for (const mode of [undefined, 'user_types', 'autofill', 'auto'] as const) {
      expect(next('desktop/login.html', login(mode))).toEqual(NEEDS_LOGIN);
      expect(next('mobile/login.html', login(mode))).toEqual(NEEDS_LOGIN);
    }
  });

  it('autofill and auto: Proceed Here, the second SMS option, then Get OTP; user_types: the person taps them', () => {
    const steps: Array<[string, Action]> = [
      ['desktop/proceed-here.html', click('button[data-role="proceed-here"]', 'Proceed Here')],
      ['desktop/otp-method.html', click('input[type="radio"][id="otp-sms-1"]', 'SMS option')],
      ['desktop/otp-method-sms.html', click('button[data-role="get-otp"]', 'Get OTP')],
      ['mobile/otp-method.html', click('input[type="radio"][id="otp-sms-1"]', 'SMS option')],
      ['desktop/dashboard-proceed-here.html', click('button[data-role="proceed-here"]', 'Proceed Here')],
    ];
    for (const [file, tap] of steps) {
      expect(next(file, login('autofill'))).toEqual(tap);
      expect(next(file, login('auto'))).toEqual(tap);
      for (const mode of [undefined, 'user_types'] as const) expect(next(file, login(mode))).toEqual(NEEDS_LOGIN);
    }
  });

  it('a missing step is skipped: no second SMS option still taps Get OTP; nothing left is left to the person', () => {
    const one = fx('desktop/otp-method.html').html.replace(/<label><input type="radio" name="otp-channel" id="otp-sms-1">[^<]*<\/label>/, '');
    const page = parsePage(fx('desktop/otp-method.html').url, one);
    expect(hdfcAdapter.next(login('autofill'), page, hdfcAdapter.classify(page))).toEqual(click('button[data-role="get-otp"]', 'Get OTP'));
    expect(next('desktop/select-context.html', login('autofill'))).toEqual(NEEDS_LOGIN);
  });

  it('the OTP page is the OTP stage; the dashboard ends the login', () => {
    expect(next('desktop/otp.html', login('autofill'))).toEqual({ type: 'needs_user', kind: 'otp' });
    expect(next('desktop/dashboard.html', login('user_types'))).toEqual({ type: 'ready' });
    expect(next('desktop/dashboard-do-it-later.html', login('user_types'))).toEqual({ type: 'ready' });
  });

  it('forms: Customer ID and password only on the login page; the OTP form on the OTP page', () => {
    const l = parsed('desktop/login.html');
    expect(hdfcAdapter.loginForm(l.page, l.c)).toEqual({ username: 'input[aria-label="Enter Customer ID/User ID"]', password: 'input[aria-label="Enter Password"]', submit: 'button#kc-login' });
    for (const file of ['desktop/proceed-here.html', 'desktop/otp-method.html', 'desktop/select-context.html', 'desktop/otp.html']) {
      const p = parsed(file);
      expect(hdfcAdapter.loginForm(p.page, p.c)).toBeNull();
    }
    const o = parsed('desktop/otp.html');
    expect(hdfcAdapter.otpForm(o.page, o.c)).toEqual({ input: 'input[aria-label="Enter OTP"]', submit: 'button[data-role="otp-submit"]' });
    expect(hdfcAdapter.captchaForm(o.page, o.c)).toBeNull();
  });
});

describe('HDFC next: the reads', () => {
  it('Do It Later is tapped, one popup after another, before anything under it', () => {
    for (const goal of [BALANCE, FDS]) {
      expect(next('desktop/dashboard-do-it-later.html', goal)).toEqual(click('button[data-role="do-it-later"]', 'Do It Later'));
      expect(next('desktop/dashboard-do-it-later-2.html', goal)).toEqual(click('button[data-role="do-it-later"]', 'Do It Later'));
      expect(next('mobile/dashboard-do-it-later.html', goal)).toEqual(click('button[data-role="do-it-later"]', 'Do It Later'));
    }
  });

  it('any other dialog stops the read, nothing on it is tapped', () => {
    for (const file of ['desktop/dashboard-other-dialog.html', 'desktop/logout-confirm.html']) {
      for (const goal of [BALANCE, FDS]) expect(next(file, goal)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    }
  });

  it('balance: Accounts, then ready on a page with readable tiles; no tiles is a changed layout', () => {
    expect(next('desktop/dashboard.html', BALANCE)).toEqual(click('a[data-role="nav-accounts"]', 'Accounts'));
    expect(next('mobile/dashboard.html', BALANCE)).toEqual(click('a[data-role="nav-accounts"]', 'Accounts'));
    expect(next('desktop/fds.html', BALANCE)).toEqual(click('a[data-role="nav-accounts"]', 'Accounts'));
    expect(next('desktop/accounts-multi.html', BALANCE)).toEqual({ type: 'ready' });
    expect(next('desktop/accounts-single.html', BALANCE)).toEqual({ type: 'ready' });
    expect(next('desktop/accounts-no-tiles.html', BALANCE)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    expect(next('desktop/unknown.html', BALANCE)).toEqual({ type: 'blocked', reason: 'unknown_page' });
  });

  it('FDs: FD/RD, then Fixed Deposit (mobile: the menu first), a bounded wait while loading, then ready', () => {
    expect(next('desktop/dashboard.html', FDS)).toEqual(click('button[data-role="nav-fd-rd"]', 'FD/RD'));
    expect(next('desktop/accounts-multi.html', FDS)).toEqual(click('button[data-role="nav-fd-rd"]', 'FD/RD'));
    expect(next('desktop/dashboard-fd-menu.html', FDS)).toEqual(click('a[data-role="nav-fixed-deposit"]', 'Fixed Deposit'));
    expect(next('mobile/dashboard.html', FDS)).toEqual(click('button[data-role="mobile-menu"]', 'Menu'));
    expect(next('mobile/dashboard-menu.html', FDS)).toEqual(click('button[data-role="nav-fd-rd"]', 'FD/RD'));
    expect(next('mobile/dashboard-fd-menu.html', FDS)).toEqual(click('a[data-role="nav-fixed-deposit"]', 'Fixed Deposit'));
    const wait = next('desktop/fds-loading.html', FDS);
    expect(wait).toMatchObject({ type: 'waitFor', condition: { kind: 'selector' } });
    expect((wait as { timeoutMs: number }).timeoutMs).toBeLessThanOrEqual(20_000);
    expect(next('desktop/fds.html', FDS)).toEqual({ type: 'ready' });
    expect(next('desktop/fds-empty.html', FDS)).toEqual({ type: 'ready' });
    expect(next('desktop/fds-unreadable.html', FDS)).toEqual({ type: 'blocked', reason: 'unknown_page' });
  });

  it('a sign-in page during a read is a lost session', () => {
    expect(next('desktop/login.html', BALANCE)).toEqual(NEEDS_LOGIN);
    expect(next('desktop/dashboard-proceed-here.html', FDS)).toEqual(NEEDS_LOGIN);
  });

  it('reads one copy of each tile, Savings and Current only', () => {
    expect(hdfcAdapter.extractAccounts(parsed('mobile/accounts-multi.html').page)).toEqual(fx('mobile/accounts-multi.html').accounts);
    const one = parsed('desktop/accounts-multi.html', fx('desktop/accounts-multi.html').html.replace('<span class="decimal">.78</span>', '<span class="decimal">78</span>'));
    expect(hdfcAdapter.extractAccounts(one.page)[0].balance).toBeNaN();
  });

  it('never returns an empty FD list from a page it could not read', () => {
    for (const file of ['desktop/fds-loading.html', 'desktop/fds-unreadable.html', 'mobile/fds-loading.html']) {
      const fds = hdfcAdapter.extractFds(parsed(file).page, account);
      expect(fds.length).toBeGreaterThan(0);
      expect(fds.some((f) => !Number.isFinite(f.principal) || f.maturityDate === '')).toBe(true);
    }
    expect(hdfcAdapter.extractFds(parsed('desktop/fds-empty.html').page, account)).toEqual([]);
  });

  it('recoverUrl is null: an unrecognized page is never navigated away from', () => {
    expect(hdfcAdapter.recoverUrl('desktop')).toBeNull();
    expect(hdfcAdapter.recoverUrl('mobile')).toBeNull();
  });
});

describe('HDFC logout', () => {
  it('Logout, then its confirmation; nothing under another dialog or on an unknown page', () => {
    const out = (file: string) => {
      const { page, c } = parsed(file);
      return hdfcAdapter.logout!(page, c);
    };
    expect(out('desktop/accounts-multi.html')).toEqual(click('button[data-role="logout"]', 'Logout'));
    expect(out('mobile/fds.html')).toEqual(click('button[data-role="logout"]', 'Logout'));
    expect(out('desktop/logout-confirm.html')).toEqual(click('button[data-role="logout-confirm"]', 'Confirm logout'));
    expect(out('mobile/logout-confirm.html')).toEqual(click('button[data-role="logout-confirm"]', 'Confirm logout'));
    expect(out('desktop/dashboard-other-dialog.html')).toBeNull();
    expect(out('desktop/dashboard-do-it-later.html')).toBeNull();
    expect(out('desktop/logged-out.html')).toBeNull();
    expect(out('desktop/dashboard-reset-modal.html')).toBeNull();
  });
});

describe('HDFC never acts on the login form, the toggle or a security prompt', () => {
  const FORBIDDEN = [/aria-label="Enter (Customer ID|Password)/, /kc-login/, /bb-switch/, /reset-password/, /modal-close/, /otp-submit/, /cancel/, /update-now/];
  const goals: Goal[] = [login(), login('user_types'), login('autofill'), login('auto'), BALANCE, FDS];

  it('no action on any saved page, in any mode, targets them', () => {
    for (const f of set.fixtures) {
      const page = parsePage(f.url, f.html, f.title);
      const c = hdfcAdapter.classify(page);
      const actions = [...goals.map((g) => hdfcAdapter.next(g, page, c)), hdfcAdapter.logout!(page, c)];
      for (const a of actions) {
        if (!a || a.type !== 'click') continue;
        for (const bad of FORBIDDEN) expect({ file: f.file, selector: a.selector, bad: bad.test(a.selector) }).toEqual({ file: f.file, selector: a.selector, bad: false });
        const el = page.doc.querySelector(a.selector);
        expect(el).not.toBeNull();
        expect(el!.closest('form#kc-form-login')).toBeNull();
      }
    }
  });

  it('user_types clicks nothing on any sign-in page', () => {
    for (const f of set.fixtures) {
      const page = parsePage(f.url, f.html, f.title);
      const c = hdfcAdapter.classify(page);
      if (c.view !== 'login' && c.view !== 'otp') continue;
      expect(hdfcAdapter.next(login('user_types'), page, c).type).not.toBe('click');
    }
  });
});

describe('HDFC review round 1 (code-review.md)', () => {
  const page = (file: string, html: string) => {
    const p = parsePage(fx(file).url, html);
    return { page: p, c: hdfcAdapter.classify(p) };
  };
  const dash = (extra: string) => page('desktop/dashboard.html', fx('desktop/dashboard.html').html.replace('</body>', `${extra}</body>`));
  const blocks = (p: ReturnType<typeof dash>) => hdfcAdapter.blockers.some((b) => p.page.doc.querySelector(b));

  it('R-BLOCK: any showing dialog without one of the app\'s own buttons blocks every action, whatever its markup', () => {
    expect(blocks(dash('<div role="dialog"><h2>Please reset your password!</h2><button>Close</button><button>Reset Password</button></div>'))).toBe(true);
    expect(blocks(dash('<div class="bb-modal"><p>Anything</p><button>OK</button></div>'))).toBe(true);
    expect(blocks(dash('<div class="modal show"><p>Anything</p></div>'))).toBe(true);
    for (const f of ['desktop/dashboard-do-it-later.html', 'desktop/dashboard-proceed-here.html', 'desktop/logout-confirm.html', 'desktop/dashboard.html']) {
      expect(blocks(parsed(f))).toBe(false);
    }
  });

  it('R-TEXT: a dialog that mentions a password is a security prompt, even with a Do It Later button', () => {
    for (const body of [
      '<h2>Password expiry</h2><p>Your password will expire in 3 days.</p><button>Change Password</button>',
      '<p>Change Password</p>',
      '<p>Your password has expired.</p>',
    ]) {
      const p = dash(`<div role="dialog">${body}<button data-role="do-it-later">Do It Later</button></div>`);
      expect(p.c.view).toBe('security_prompt');
      expect(hdfcAdapter.next(BALANCE, p.page, p.c)).toEqual({ type: 'blocked', reason: 'security_prompt' });
    }
    expect(page('desktop/login.html', fx('desktop/login.html').html.replace('<h1>Login to NetBanking</h1>', '<h1>Update your password</h1>')).c.view).toBe('security_prompt');
  });

  it('R-FALSE: an anti-fraud banner or a "never share your password" tip is not a prompt or a refusal', () => {
    expect(dash('<h2>Security alert: beware of suspicious calls</h2>').c.view).toBe('home');
    const tip = page('desktop/login.html', fx('desktop/login.html').html.replace('<h1>', '<p role="alert">Never share your password or OTP with anyone.</p><h1>'));
    expect(tip.c).toEqual({ view: 'login', layout: 'desktop' });
    const otpTip = page('desktop/otp.html', fx('desktop/otp.html').html.replace('<h1>', '<p role="alert">Never share your OTP.</p><h1>'));
    expect(otpTip.c.notice).toBeUndefined();
  });

  it('R-FDAMT: an FD card with a second amount is unreadable, never the maturity amount', () => {
    const html = fx('desktop/fds.html').html.replace('<p>Interest 7.10% p.a.</p>', '<p>Maturity amount &#8377;53,550.00</p>');
    const p = page('desktop/fds.html', html);
    expect(hdfcAdapter.next(FDS, p.page, p.c)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    expect(hdfcAdapter.extractFds(p.page, account).some((f) => !Number.isFinite(f.principal))).toBe(true);
  });

  it('R-LOAD: a progress bar inside a card is not loading; a spinner on Accounts or an app shell waits, bounded', () => {
    const card = page('desktop/fds.html', fx('desktop/fds.html').html.replace('<p>Interest 7.10% p.a.</p>', '<div role="progressbar">tenure</div>'));
    expect(hdfcAdapter.next(FDS, card.page, card.c)).toEqual({ type: 'ready' });
    const acc = page('desktop/accounts-no-tiles.html', fx('desktop/accounts-no-tiles.html').html.replace('<p>Your accounts are shown here.</p>', '<div class="bb-loading-indicator">Loading</div>'));
    expect(hdfcAdapter.next(BALANCE, acc.page, acc.c)).toMatchObject({ type: 'waitFor', timeoutMs: 10_000 });
    const shell = parsePage(`${O}/retail-app/dashboard`, '<html><body><div role="progressbar">Loading</div></body></html>');
    const sc = hdfcAdapter.classify(shell);
    expect(sc.view).toBe('unknown');
    expect(hdfcAdapter.next(login('user_types'), shell, sc)).toMatchObject({ type: 'waitFor' });
    const blank = parsePage(`${O}/retail-app/dashboard`, '<html><body><p>Hello</p></body></html>');
    expect(hdfcAdapter.next(BALANCE, blank, hdfcAdapter.classify(blank))).toEqual({ type: 'blocked', reason: 'unknown_page' });
  });

  it('R-URL: only the pages the reads use are logged in; a Keycloak password action is a security prompt', () => {
    for (const p of ['/retail-app/logout', '/retail-app/error', '/retail-app/profile', '/retail-app/select-context']) expect(hdfcAdapter.urlState(`${O}${p}`)).toBe('unknown');
    for (const p of ['/retail-app/dashboard', '/retail-app/accounts/', '/retail-app/deposits/fixed']) expect(hdfcAdapter.urlState(`${O}${p}`)).toBe('post_login');
    // Another required action is a sign-in page the person handles; a password one is the reset prompt.
    expect(hdfcAdapter.urlState(`${O}/auth/realms/retail/login-actions/required-action?execution=CONFIGURE_TOTP`)).toBe('pre_login');
    expect(hdfcAdapter.urlState(`${O}/auth/realms/retail/login-actions/required-action?execution=UPDATE_PASSWORD`)).toBe('security_prompt');
  });

  it('R-LOGOUT: never from an unknown page, and only into a dialog that asks to log out', () => {
    const unknown = parsePage(`${O}/retail-app/dashboard`, '<html><body><h1>Important notice</h1><button data-role="logout">Logout</button></body></html>');
    const uc = hdfcAdapter.classify(unknown);
    expect(uc.view).toBe('unknown');
    expect(hdfcAdapter.logout!(unknown, uc)).toBeNull();
    const odd = page('desktop/logout-confirm.html', fx('desktop/logout-confirm.html').html.replace('Are you sure you want to logout?', 'Your session will expire soon.'));
    expect(hdfcAdapter.logout!(odd.page, odd.c)).toBeNull();
  });

  it('R-BAL: the sign and paise come from the whole amount; a malformed amount is NaN', () => {
    const read = (amount: string) =>
      hdfcAdapter.extractAccounts(page('desktop/accounts-single.html', fx('desktop/accounts-single.html').html.replace(/<span class="bb-amount">[\s\S]*?<\/span><\/span>/, `<span class="bb-amount">${amount}</span>`)).page)[0].balance;
    expect(read('<span>-</span><span class="currency">&#8377;</span><span class="integer">2,500</span><span class="cents">.50</span>')).toBe(-2500.5);
    expect(read('<span class="integer">2,500</span> <span>.5</span>')).toBe(2500.5);
    expect(read('<span class="integer">2,500</span><span>Dr</span>')).toBeNaN();
  });

  it('R-SMS: a tapped radio counts as chosen; a single SMS option is the one tapped', () => {
    const { page: p, c } = parsed('desktop/otp-method.html');
    expect(hdfcAdapter.next({ kind: 'login', mode: 'autofill', tapped: ['input[type="radio"][id="otp-sms-1"]'] }, p, c)).toEqual(click('button[data-role="get-otp"]', 'Get OTP'));
    const one = page('desktop/otp-method.html', fx('desktop/otp-method.html').html.replace(/<label><input type="radio" name="otp-channel" id="otp-sms-0" checked>[^<]*<\/label>/, ''));
    expect(hdfcAdapter.next(login('autofill'), one.page, one.c)).toEqual(click('input[type="radio"][id="otp-sms-1"]', 'SMS option'));
    // A strange id never breaks classification.
    expect(() => hdfcAdapter.classify(parsePage(fx('desktop/otp-method.html').url, fx('desktop/otp-method.html').html.replace('id="otp-sms-1"', 'id="a\nb]"')))).not.toThrow();
  });

  it('R-DUP: two visible copies of a nav target are not clicked (the click would hit the first match)', () => {
    const two = dash('<nav><a data-role="nav-accounts" href="#">Accounts</a></nav>');
    expect(hdfcAdapter.next(BALANCE, two.page, two.c)).toEqual({ type: 'blocked', reason: 'unknown_page' });
  });
});

describe('HDFC review round 2 (code-review.md)', () => {
  const dash = (extra: string) => {
    const p = parsePage(fx('desktop/dashboard.html').url, fx('desktop/dashboard.html').html.replace('</body>', `${extra}</body>`));
    return { page: p, c: hdfcAdapter.classify(p) };
  };
  it('R2-LIMITS: the blockers fit the Android plugin (at most 16 selectors of at most 512 characters)', () => {
    expect(hdfcAdapter.blockers.length).toBeLessThanOrEqual(16);
    for (const b of hdfcAdapter.blockers) expect(b.length).toBeLessThanOrEqual(512);
  });

  it('R2-HIDDEN: a dialog inside a container its markup hides is not a blocker', () => {
    const p = dash('<div hidden><div role="dialog"><p>Template</p></div></div>');
    expect(p.c.view).toBe('home');
    expect(hdfcAdapter.blockers.some((b) => p.page.doc.querySelector(b))).toBe(false);
  });

  it('R2-ONCE: Get OTP and Proceed Here are tapped once per page; after that the page is the person\'s', () => {
    const otp = parsed('desktop/otp-method-sms.html');
    expect(hdfcAdapter.next({ kind: 'login', mode: 'autofill', tapped: ['button[data-role="get-otp"]'] }, otp.page, otp.c)).toEqual(NEEDS_LOGIN);
    const ph = parsed('desktop/proceed-here.html');
    expect(hdfcAdapter.next({ kind: 'login', mode: 'autofill', tapped: ['button[data-role="proceed-here"]'] }, ph.page, ph.c)).toEqual(NEEDS_LOGIN);
  });

  it('R2-CONFIRM: a logout confirmation in other words is accepted; a dialog not about logging out is not', () => {
    const ok = dash('<div role="dialog"><p>Do you want to log out of NetBanking?</p><button data-role="logout-confirm">Logout</button></div>');
    expect(hdfcAdapter.logout!(ok.page, ok.c)).toEqual(click('button[data-role="logout-confirm"]', 'Confirm logout'));
    const not = dash('<div role="dialog"><p>Your session will expire soon.</p><button data-role="logout-confirm">Logout</button></div>');
    expect(hdfcAdapter.logout!(not.page, not.c)).toBeNull();
  });
});

describe('HDFC review round 3 (code-review.md)', () => {
  it('R3-URL: only the sign-in pages count as one; other credential actions are prompts; the /retail-app/ shell is part of the login', () => {
    expect(hdfcAdapter.urlState(`${O}/auth/realms/retail/account`)).toBe('unknown');
    expect(hdfcAdapter.urlState(`${O}/auth/realms/retail/login-actions/required-action?execution=RESET_CREDENTIALS`)).toBe('security_prompt');
    const shell = parsePage(`${O}/retail-app/`, '<html><body><p>Loading</p></body></html>');
    expect(hdfcAdapter.classify(shell).view).toBe('login');
  });
});
