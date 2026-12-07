/**
 * PNB adapter on its SYNTHETIC saved pages (__fixtures__/pnb). These pages are
 * built from automation/recordings/PNB.py; passing here does not show the
 * adapter works on the real PNB site (see the task's DECISIONS.md).
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Goal } from '../adapter';
import { parseAmount, parseDate, pnbAdapter } from '../adapters/pnb';
import { describeAdapterFixtures, loadFixtureSet, parsePage, type LoadedFixture } from '../testing/fixture-harness';
import { blockNetwork } from '../testing/network-guard';
import type { AccountTarget } from '../types';

blockNetwork();

const DIR = path.join(__dirname, '..', '__fixtures__', 'pnb');
const set = loadFixtureSet(DIR);
const fx = (file: string): LoadedFixture => {
  const f = set.fixtures.find((x) => x.file === file);
  if (!f) throw new Error(`no fixture ${file}`);
  return f;
};
const parsed = (file: string) => {
  const f = fx(file);
  const page = parsePage(f.url, f.html, f.title);
  return { page, c: pnbAdapter.classify(page) };
};
const account: AccountTarget = { id: 'a', kind: 'savings', last4: '1234', hasFds: true };
const LOGIN: Goal = { kind: 'login' };
const BALANCE: Goal = { kind: 'balance', account };
const FDS: Goal = { kind: 'fds', account };

describeAdapterFixtures(pnbAdapter, DIR);

describe('PNB fixtures are synthetic and carry no real data', () => {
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
      fs.readFileSync(path.join(__dirname, '..', 'adapters', 'pnb.ts'), 'utf8'),
      fs.readFileSync(path.join(__dirname, '..', 'testing', 'pnb-scenario.ts'), 'utf8'),
      ...fs.readdirSync(__dirname).filter((f) => f.startsWith('pnb-')).map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8')),
    ];
    for (const s of sources) {
      const plain = s.replace(/base64,[A-Za-z0-9+/=]+/g, '').replace(SYNTHETIC_AMOUNTS, '');
      expect(plain).not.toMatch(/\d{5,}/);
      // A number written in groups of digits separated by spaces or dashes is caught too.
      expect(plain).not.toMatch(/\d{3,}[ -]\d{3,}[ -]\d{3,}/);
    }
  });

  it('account numbers on the pages are masked to their last four digits', () => {
    const numbers = set.fixtures.flatMap((f) => Array.from(f.html.matchAll(/menuPullDownHead">([^ <]+)/g), (m) => m[1]));
    expect(numbers.length).toBeGreaterThan(0);
    for (const n of numbers) expect(n).toMatch(/^X{8}\d{4}$/);
  });

  it('no page carries a script', () => {
    for (const f of set.fixtures) expect(f.html).not.toMatch(/<script/i);
  });
});

describe('PNB parsing', () => {
  it('reads amounts with paise, Cr. and Dr.', () => {
    expect(parseAmount('1,23,456.78 Cr.')).toBe(123456.78);
    expect(parseAmount('2,500.00 Dr.')).toBe(-2500);
    expect(parseAmount('50,000.00')).toBe(50000);
    expect(parseAmount('\u20b9 1,000.50 Cr')).toBe(1000.5);
    expect(parseAmount('-75.25')).toBe(-75.25);
    expect(parseAmount('')).toBeNaN();
    expect(parseAmount('n/a')).toBeNaN();
    expect(parseAmount('Balance 1,000 available')).toBeNaN();
  });

  it('reads the date formats PNB.py accepted, and refuses impossible dates', () => {
    expect(parseDate('18/03/2026')).toBe('2026-03-18');
    expect(parseDate('18-03-2026')).toBe('2026-03-18');
    expect(parseDate('18 Mar 2026')).toBe('2026-03-18');
    expect(parseDate('1-Dec-2027')).toBe('2027-12-01');
    expect(parseDate('31/02/2027')).toBe('');
    expect(parseDate('2027-03-18')).toBe('');
    expect(parseDate('')).toBe('');
  });
});

describe('PNB urlState (native URL only, used before login)', () => {
  it('tells the pages before and after login apart, and knows no other site', () => {
    expect(pnbAdapter.urlState('https://ibanking.pnb.bank.in/')).toBe('pre_login');
    expect(pnbAdapter.urlState(pnbAdapter.loginUrl)).toBe('pre_login');
    for (const o of ['https://iretail.pnb.bank.in', 'https://ibanking.pnb.bank.in']) {
      expect(pnbAdapter.urlState(`${o}/corp/AuthenticationController?x=1`)).toBe('pre_login');
      expect(pnbAdapter.urlState(`${o}/corp/Finacle?x=1`)).toBe('post_login');
      expect(pnbAdapter.urlState(`${o}/other`)).toBe('unknown');
    }
    expect(pnbAdapter.urlState('https://evil.example/corp/Finacle')).toBe('unknown');
    // Exact origins only: look-alike hosts, other ports, http and user info are not PNB.
    for (const u of [
      'https://iretail.pnb.bank.in.evil.example/corp/Finacle',
      'https://x.iretail.pnb.bank.in/corp/Finacle',
      'https://iretail.pnb.bank.in:8443/corp/Finacle',
      'http://iretail.pnb.bank.in/corp/Finacle',
      'https://icorporate.pnb.bank.in/corp/Finacle',
    ]) {
      expect(pnbAdapter.urlState(u)).toBe('unknown');
    }
    expect(pnbAdapter.urlState('not a url')).toBe('unknown');
  });

  it('allows only the two PNB origins, and opens the login on the Retail one', () => {
    expect(pnbAdapter.origins).toEqual(['https://iretail.pnb.bank.in', 'https://ibanking.pnb.bank.in']);
    expect(new URL(pnbAdapter.loginUrl).origin).toBe('https://iretail.pnb.bank.in');
    expect(pnbAdapter.recoverUrl('desktop')).toBeNull();
    expect(pnbAdapter.recoverUrl('mobile')).toBeNull();
  });
});

describe('PNB forms', () => {
  it('User ID page: username only, submitted with Continue', () => {
    for (const file of ['desktop/login-userid.html', 'mobile/login-userid.html']) {
      const { page, c } = parsed(file);
      expect(pnbAdapter.loginForm(page, c)).toEqual({ username: '[id="AuthenticationFG.USER_PRINCIPAL"]', submit: '[id="STU_VALIDATE_CREDENTIALS"]' });
    }
  });

  it('password page: password plus the CAPTCHA in the form, submitted with Log In', () => {
    for (const file of ['desktop/login-password.html', 'mobile/login-password.html', 'desktop/login-wrong-captcha.html']) {
      const { page, c } = parsed(file);
      expect(pnbAdapter.loginForm(page, c)).toEqual({
        password: '[id="AuthenticationFG.ACCESS_CODE"]',
        submit: '[id="VALIDATE_STU_CREDENTIALS1"]',
        captcha: { input: '[id="AuthenticationFG.ENTERED_CAPTCHA_CODE"]', image: 'img[id="dynamicImage"]', length: 6 },
      });
    }
  });

  it('the landing page and logged-in pages have no login form', () => {
    expect(pnbAdapter.loginForm(parsed('desktop/landing.html').page, parsed('desktop/landing.html').c)).toBeNull();
    expect(pnbAdapter.loginForm(parsed('desktop/home.html').page, parsed('desktop/home.html').c)).toBeNull();
  });

  it('OTP page form, and no separate CAPTCHA page', () => {
    const { page, c } = parsed('desktop/otp.html');
    expect(pnbAdapter.otpForm(page, c)).toEqual({ input: '[id="AuthenticationFG.OTP_VALUE"]', submit: '[id="OTP_SUBMIT"]' });
    expect(pnbAdapter.otpForm(parsed('desktop/home.html').page, parsed('desktop/home.html').c)).toBeNull();
    expect(pnbAdapter.captchaForm(page, c)).toBeNull();
  });

  it('the OTP input is marked for SMS autofill', () => {
    expect(fx('mobile/otp.html').html).toMatch(/autocomplete="one-time-code"/);
  });
});

describe('PNB next', () => {
  const next = (file: string, goal: Goal) => {
    const { page, c } = parsed(file);
    return pnbAdapter.next(goal, page, c);
  };

  it('landing page: a login never starts there (it opens directly on the Retail site), and mid-read it means the session is gone', () => {
    expect(next('desktop/landing.html', LOGIN)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    expect(next('mobile/landing.html', LOGIN)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    expect(next('desktop/landing.html', BALANCE)).toEqual({ type: 'needs_user', kind: 'login' });
  });

  it('login pages need the user (credentials and CAPTCHA), OTP page needs the OTP', () => {
    for (const f of ['desktop/login-userid.html', 'desktop/login-password.html', 'mobile/login-password.html']) {
      expect(next(f, LOGIN)).toEqual({ type: 'needs_user', kind: 'login' });
      expect(next(f, BALANCE)).toEqual({ type: 'needs_user', kind: 'login' });
    }
    expect(next('desktop/otp.html', LOGIN)).toEqual({ type: 'needs_user', kind: 'otp' });
    expect(next('mobile/otp.html', LOGIN)).toEqual({ type: 'needs_user', kind: 'otp' });
  });

  it('a locked account and the security prompt stop', () => {
    expect(next('desktop/login-locked.html', LOGIN)).toEqual({ type: 'blocked', reason: 'locked' });
    for (const f of ['desktop/security-prompt.html', 'mobile/security-prompt.html']) {
      for (const g of [LOGIN, BALANCE, FDS]) expect(next(f, g)).toEqual({ type: 'blocked', reason: 'security_prompt' });
    }
  });

  it('logged-in pages are ready for a login goal', () => {
    for (const f of ['desktop/home.html', 'desktop/home-popup.html', 'desktop/summary.html', 'desktop/fd-1.html']) {
      expect(next(f, LOGIN)).toEqual({ type: 'ready' });
    }
  });

  it('home: dismisses only the known informational popup, with its OK', () => {
    expect(next('desktop/home-popup.html', BALANCE)).toEqual({ type: 'click', selector: '[id="POPUP_OK"]', label: 'OK' });
    expect(next('mobile/home-popup.html', FDS)).toEqual({ type: 'click', selector: '[id="POPUP_OK"]', label: 'OK' });
    expect(next('desktop/home-other-dialog.html', BALANCE)).toEqual({ type: 'blocked', reason: 'unknown_page' });
  });

  it('home: opens the menu first when the Account Summary item is not showing (no hover)', () => {
    expect(next('desktop/home.html', BALANCE)).toEqual({ type: 'click', selector: '[id="Manage_Accounts"] > a', label: 'Manage Accounts' });
    expect(next('mobile/home.html', BALANCE)).toEqual({ type: 'click', selector: '[id="mobileMenuToggle"]', label: 'Menu' });
    for (const f of ['desktop/home-menu.html', 'mobile/home-menu.html']) {
      expect(next(f, FDS)).toEqual({ type: 'click', selector: '[id="Account-Details_Account-Summary"]', label: 'Account Summary' });
    }
  });

  it('the summary is ready for balances and FDs; an FD detail page goes Back', () => {
    for (const f of ['desktop/summary.html', 'mobile/summary.html', 'desktop/summary-no-fds.html']) {
      expect(next(f, BALANCE)).toEqual({ type: 'ready' });
      expect(next(f, FDS)).toEqual({ type: 'ready' });
    }
    for (const f of ['desktop/fd-1.html', 'mobile/fd-2.html']) {
      expect(next(f, BALANCE)).toEqual({ type: 'click', selector: '[id="BACK"]', label: 'Back' });
      expect(next(f, FDS)).toEqual({ type: 'click', selector: '[id="BACK"]', label: 'Back' });
    }
  });

  it('a summary page without its table, and an unknown page, stop', () => {
    expect(next('desktop/summary-no-table.html', BALANCE)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    expect(next('desktop/unknown.html', BALANCE)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    expect(next('mobile/unknown.html', LOGIN)).toEqual({ type: 'blocked', reason: 'unknown_page' });
  });

  it('a home page whose menu is gone stops instead of guessing', () => {
    const page = parsePage('https://ibanking.pnb.bank.in/corp/Finacle?x', '<html><body><ul id="menuBar"></ul></body></html>');
    expect(pnbAdapter.next(BALANCE, page, pnbAdapter.classify(page))).toEqual({ type: 'blocked', reason: 'unknown_page' });
  });

  it('every action label passes the engine label rule and every selector is one of the adapter\'s fixed selectors', () => {
    const LABEL = /^[A-Za-z0-9 .,'()&/-]{1,40}$/;
    const FIXED = new Set([
      '[id="POPUP_OK"]',
      '[id="Account-Details_Account-Summary"]',
      '[id="Manage_Accounts"] > a',
      '[id="mobileMenuToggle"]',
      '[id="BACK"]',
    ]);
    let seen = 0;
    for (const f of set.fixtures) {
      for (const g of [LOGIN, BALANCE, FDS]) {
        const { page, c } = parsed(f.file);
        const a = pnbAdapter.next(g, page, c);
        if (a.type === 'navigate') throw new Error(`unexpected navigate on ${f.file}`);
        if (a.type === 'click') {
          seen++;
          expect(a.label).toMatch(LABEL);
          expect(FIXED.has(a.selector)).toBe(true);
        }
      }
    }
    expect(seen).toBeGreaterThan(10);
    // The one built selector only takes a 1-4 digit row index.
    for (const f of set.fixtures.filter((x) => x.view === 'accounts')) {
      for (const row of pnbAdapter.fdDetails!.list(parsed(f.file).page, account)) {
        const a = pnbAdapter.fdDetails!.open(parsed(f.file).page, row.ref);
        expect(a && a.type === 'click' ? a.selector : '').toMatch(/^\[id="HREF_AccountSummaryFG\.ACCOUNT_NAME_ARRAY\[\d{1,4}\]"\]$/);
      }
    }
  });
});

describe('PNB extraction', () => {
  it('reads savings and current accounts, keeps paise, skips Term Deposit rows', () => {
    const { page } = parsed('desktop/summary.html');
    expect(pnbAdapter.extractAccounts(page)).toEqual([
      { last4: '1234', kind: 'savings', balance: 123456.78 },
      { last4: '5678', kind: 'current', balance: -2500 },
      { last4: '4321', kind: 'savings', balance: 7500.5 },
    ]);
  });

  it('lists Term Deposits with their row keys and principals, on both layouts', () => {
    expect(pnbAdapter.fdDetails!.list(parsed('desktop/summary.html').page, account)).toEqual([
      { ref: '1', principal: 50000, last4: '9001' },
      { ref: '3', principal: 100000, last4: '9002' },
    ]);
    expect(pnbAdapter.fdDetails!.list(parsed('mobile/summary.html').page, account)).toEqual([
      { ref: '2', principal: 50000, last4: '9001' },
      { ref: '3', principal: 100000, last4: '9002' },
    ]);
    expect(pnbAdapter.fdDetails!.list(parsed('desktop/summary-no-fds.html').page, account)).toEqual([]);
  });

  it('opens a Term Deposit by its row key, and nothing for a key not on the page', () => {
    const { page } = parsed('desktop/summary.html');
    expect(pnbAdapter.fdDetails!.open(page, '3')).toEqual({ type: 'click', selector: '[id="HREF_AccountSummaryFG.ACCOUNT_NAME_ARRAY[3]"]', label: 'Open deposit' });
    expect(pnbAdapter.fdDetails!.open(page, '9')).toBeNull();
    expect(pnbAdapter.fdDetails!.open(page, '1"] , *[id="x')).toBeNull();
  });

  it('reads the maturity date, the deposit number and the Deposit Amount on a detail page, both layouts and date styles', () => {
    expect(pnbAdapter.fdDetails!.read(parsed('desktop/fd-1.html').page)).toEqual({ maturityDate: '2027-03-15', last4: '9001', depositAmount: 50000 });
    expect(pnbAdapter.fdDetails!.read(parsed('desktop/fd-3.html').page)).toEqual({ maturityDate: '2027-12-01', last4: '9002', depositAmount: 100000 });
    expect(pnbAdapter.fdDetails!.read(parsed('mobile/fd-2.html').page)).toEqual({ maturityDate: '2027-03-15', last4: '9001', depositAmount: 50000 });
    expect(pnbAdapter.fdDetails!.read(parsed('mobile/fd-3.html').page)).toEqual({ maturityDate: '2027-12-01', last4: '9002', depositAmount: 100000 });
  });

  it('missing elements read as unreadable, so the engine fails the step as layout_changed', () => {
    expect(pnbAdapter.fdDetails!.read(parsed('desktop/fd-no-maturity.html').page).maturityDate).toBe('');
    expect(pnbAdapter.extractAccounts(parsed('desktop/summary-no-table.html').page)).toEqual([]);
    const noBalance = parsePage(
      'https://ibanking.pnb.bank.in/corp/Finacle?x',
      fx('desktop/summary.html').html.replace(/<a id="HREF_AccountSummaryFG\.BALANCE_ARRAY\[0\]">[^<]*<\/a>/, ''),
    );
    expect(pnbAdapter.extractAccounts(noBalance)[0]).toEqual({ last4: '1234', kind: 'savings', balance: NaN });
    const noLink = parsePage(
      'https://ibanking.pnb.bank.in/corp/Finacle?x',
      fx('desktop/summary.html').html.replace(/<a id="HREF_AccountSummaryFG\.ACCOUNT_NAME_ARRAY\[1\]">[^<]*<\/a>/, ''),
    );
    expect(pnbAdapter.fdDetails!.list(noLink, account)[0]).toEqual({ ref: '', principal: 50000, last4: '9001' });
  });

  it('never returns more than the last four digits of an account', () => {
    const full = parsePage(
      'https://ibanking.pnb.bank.in/corp/Finacle?x',
      fx('desktop/summary-no-fds.html').html.replace('XXXXXXXX1234', '22-9876'),
    );
    const reads = pnbAdapter.extractAccounts(full);
    expect(reads[0].last4).toBe('9876');
    expect(Object.keys(reads[0]).sort()).toEqual(['balance', 'kind', 'last4']);
  });

  it('reads no FDs through the one-page path', () => {
    expect(pnbAdapter.extractFds(parsed('desktop/summary.html').page, account)).toEqual([]);
    expect(pnbAdapter.fdsUnlinked).toBe(true);
  });
});

describe('PNB review round 1 (code-review.md)', () => {
  const next = (file: string, goal: Goal) => {
    const { page, c } = parsed(file);
    return pnbAdapter.next(goal, page, c);
  };

  it('R1: an error naming the password and the CAPTCHA is a credential refusal, never a CAPTCHA retry', () => {
    expect(parsed('desktop/login-password-or-captcha.html').c.notice).toBe('bad_credentials');
  });

  it('R1: a warning that the User ID will be locked is not a locked account', () => {
    expect(parsed('desktop/login-bad-credentials.html').c.notice).toBe('bad_credentials');
    expect(parsed('desktop/login-locked.html').c.notice).toBe('locked');
    expect(parsed('mobile/login-locked.html').c.notice).toBe('locked');
  });

  it('R2: a message on a logged-in page is not a login notice', () => {
    const { c } = parsed('desktop/home-password-expiry.html');
    expect(c).toEqual({ view: 'home', layout: 'desktop' });
    expect(next('desktop/home-password-expiry.html', BALANCE)).toMatchObject({ type: 'click', label: 'Manage Accounts' });
  });

  it('R3: an unknown dialog on the summary page stops balance and FD reads, and an FD detail page under a dialog is not left by Back', () => {
    expect(next('desktop/summary-dialog.html', BALANCE)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    expect(next('desktop/summary-dialog.html', FDS)).toEqual({ type: 'blocked', reason: 'unknown_page' });
    const fd = fx('desktop/fd-1.html');
    const covered = parsePage(fd.url, fd.html.replace('</body>', '<div role="dialog">Session will expire soon</div></body>'));
    expect(pnbAdapter.next(FDS, covered, pnbAdapter.classify(covered))).toEqual({ type: 'blocked', reason: 'unknown_page' });
  });

  it('R5: Term Deposit rows in a second table are still found', () => {
    const { page } = parsed('desktop/summary-split.html');
    expect(pnbAdapter.extractAccounts(page).map((a) => a.last4)).toEqual(['1234', '5678']);
    expect(pnbAdapter.fdDetails!.list(page, account)).toEqual([
      { ref: '2', principal: 50000, last4: '9001' },
      { ref: '3', principal: 100000, last4: '9002' },
    ]);
  });

  it('R7: an open mobile menu is not toggled shut; Manage Accounts comes first', () => {
    const m = fx('mobile/home-menu.html');
    const collapsed = parsePage(m.url, m.html.replace('<ul><li><a id="Account-Details_Account-Summary">', '<ul hidden><li><a id="Account-Details_Account-Summary">'));
    expect(pnbAdapter.next(BALANCE, collapsed, pnbAdapter.classify(collapsed))).toEqual({
      type: 'click',
      selector: '[id="Manage_Accounts"] > a',
      label: 'Manage Accounts',
    });
  });

  it('R11: a minus after the currency is read, and contradictory or odd forms are not guessed', () => {
    expect(parseAmount('INR -2,500.00')).toBe(-2500);
    expect(parseAmount('\u20b9 -2,500.00')).toBe(-2500);
    expect(parseAmount('(-) 2,500.00')).toBeNaN();
    expect(parseAmount('-500.00 Cr.')).toBeNaN();
    expect(parseAmount('Rs. 1,000.00 Dr')).toBe(-1000);
  });
});

describe('PNB review round 2 (code-review.md)', () => {
  const page = (file: string, edit: (html: string) => string) => {
    const f = fx(file);
    return parsePage(f.url, edit(f.html));
  };
  const nextOn = (p: ReturnType<typeof parsePage>, goal: Goal) => pnbAdapter.next(goal, p, pnbAdapter.classify(p));

  it('S1: nothing is read from an FD detail page under a dialog', () => {
    const p = page('desktop/fd-1.html', (h) => h.replace('</body>', '<div role="dialog">Please update your email address.</div></body>'));
    expect(pnbAdapter.fdDetails!.read(p)).toEqual({ maturityDate: '' });
  });

  it('S3: an FD detail page without the deposit number is not read', () => {
    const p = page('desktop/fd-1.html', (h) => h.replace(/<span id="HREF_actIDOutput">[^<]*<\/span>/, ''));
    expect(pnbAdapter.fdDetails!.read(p)).toEqual({ maturityDate: '' });
  });

  it('S4: a dialog template hidden in markup, or a plain .modal, does not block; a dialog nested in the known popup is one popup', () => {
    const hidden = page('desktop/home.html', (h) => h.replace('</body>', '<div role="dialog" hidden><p>Session timeout</p></div><div class="modal">x</div></body>'));
    expect(nextOn(hidden, BALANCE)).toMatchObject({ type: 'click', label: 'Manage Accounts' });
    const nested = page('desktop/home-popup.html', (h) =>
      h.replace('<div role="dialog" class="popup">', '<div aria-modal="true"><div role="dialog" class="popup">').replace('</button></div>', '</button></div></div>'),
    );
    expect(nextOn(nested, BALANCE)).toEqual({ type: 'click', selector: '[id="POPUP_OK"]', label: 'OK' });
  });

  it('S5: a "Change Password" menu link or a hidden reset dialog is not the security prompt', () => {
    const link = page('desktop/home.html', (h) => h.replace('<li id="Fund_Transfer">', '<li><a id="CHANGE_PASSWORD">Change Password</a></li><li id="Fund_Transfer">'));
    expect(pnbAdapter.classify(link).view).toBe('home');
    const tpl = page('desktop/home.html', (h) => h.replace('</body>', '<div role="dialog" style="display: none"><p>Please reset your password.</p><button id="RESET_NOW">Reset</button></div></body>'));
    expect(pnbAdapter.classify(tpl).view).toBe('home');
    expect(parsed('desktop/security-prompt.html').c.view).toBe('security_prompt');
    expect(parsed('mobile/security-prompt.html').c.view).toBe('security_prompt');
  });

  it('S8: when a row index id is not unique on the page, the row has no key and cannot be opened', () => {
    const p = page('desktop/summary-split.html', (h) => h.replace('ACCOUNT_NAME_ARRAY[2]', 'ACCOUNT_NAME_ARRAY[0]'));
    const rows = pnbAdapter.fdDetails!.list(p, account);
    expect(rows[0].ref).toBe('');
    expect(pnbAdapter.fdDetails!.open(p, '0')).toBeNull();
  });

  it('S10: a warning that the User ID will be locked is not a locked account', () => {
    const p = page('desktop/login-wrong-captcha.html', (h) =>
      h.replace('The CAPTCHA entered is incorrect. Please try again.', 'Incorrect CAPTCHA. 1 attempt left before your User ID is locked.'),
    );
    // It also names the User ID, so it is a credential refusal (fails closed): no second CAPTCHA try.
    expect(pnbAdapter.classify(p).notice).toBe('bad_credentials');
  });

  it('S6: PNB allows two CAPTCHA tries', () => {
    expect(pnbAdapter.maxCaptchaAttempts).toBe(2);
  });
});

describe('PNB review round 3 (code-review.md)', () => {
  const page = (file: string, edit: (html: string) => string) => {
    const f = fx(file);
    return parsePage(f.url, edit(f.html));
  };
  const matchesBlocker = (doc: Document) => pnbAdapter.blockers.some((b) => doc.querySelector(b) !== null);

  it('X1: the blockers match the real prompts but not a menu link or a hidden template', () => {
    expect(matchesBlocker(parsed('desktop/security-prompt.html').page.doc)).toBe(true);
    expect(matchesBlocker(parsed('mobile/security-prompt.html').page.doc)).toBe(true);
    const link = page('desktop/home.html', (h) => h.replace('<li id="Fund_Transfer">', '<li><a id="CHANGE_PASSWORD">Change Password</a></li><li id="Fund_Transfer">'));
    expect(matchesBlocker(link.doc)).toBe(false);
    const tpl = page('desktop/home.html', (h) => h.replace('</body>', '<div role="dialog" style="display: none"><button id="RESET_NOW">Reset</button></div><div role="dialog" hidden><button id="RESET_NOW">Reset</button></div></body>'));
    expect(matchesBlocker(tpl.doc)).toBe(false);
    for (const f of set.fixtures.filter((x) => x.view !== 'security_prompt')) expect(matchesBlocker(parsed(f.file).page.doc)).toBe(false);
  });

  it('X2: a second dialog beside the known popup, even inside one wrapper, stops the read', () => {
    const p = page('desktop/home-popup.html', (h) =>
      h.replace(
        /<div role="dialog" class="popup">[\s\S]*?<\/button><\/div>/,
        (popup) => `<div aria-modal="true">${popup}<div role="dialog"><p>Other notice</p><button id="CONTINUE">Continue</button></div></div>`,
      ),
    );
    expect(pnbAdapter.next(BALANCE, p, pnbAdapter.classify(p))).toEqual({ type: 'blocked', reason: 'unknown_page' });
  });

  it('X2: two OK buttons on the page (a reused id) stop the read instead of clicking the first', () => {
    const p = page('desktop/home-popup.html', (h) => h.replace('</body>', '<p><button id="POPUP_OK">OK</button></p></body>'));
    expect(pnbAdapter.next(BALANCE, p, pnbAdapter.classify(p))).toEqual({ type: 'blocked', reason: 'unknown_page' });
  });
});

describe('PNB review round 4 (code-review.md)', () => {
  const page = (file: string, edit: (html: string) => string) => {
    const f = fx(file);
    return parsePage(f.url, edit(f.html));
  };
  const matchesBlocker = (doc: Document) => pnbAdapter.blockers.some((b) => doc.querySelector(b) !== null);
  const withMenuLink = (h: string) => h.replace('<li id="Fund_Transfer">', '<li><a id="CHANGE_PASSWORD">Change Password</a></li><li id="Fund_Transfer">');

  it('Y1: a dialog template hidden by aria-hidden, inert or visibility neither blocks actions nor reads as a prompt', () => {
    for (const attr of ['aria-hidden="true"', 'inert', 'style="visibility: hidden"']) {
      const p = page('desktop/home.html', (h) => h.replace('</body>', `<div class="modal fade" role="dialog" ${attr}><p>Please reset your password.</p><button id="RESET_NOW">Reset</button></div></body>`));
      expect(matchesBlocker(p.doc)).toBe(false);
      expect(pnbAdapter.classify(p).view).toBe('home');
    }
  });

  it('Y2: a page-wide form around the menu does not make the Change Password link a prompt or a blocker', () => {
    const p = page('desktop/home.html', (h) => withMenuLink(h).replace('<body>', '<body><form id="AppForm" name="AccountSummaryFG">').replace('</body>', '</form></body>'));
    expect(pnbAdapter.classify(p).view).toBe('home');
    expect(matchesBlocker(p.doc)).toBe(false);
  });

  it('Y3: an aria-modal or native dialog security prompt is a blocker and a prompt', () => {
    for (const open of ['<div aria-modal="true">', '<dialog open>']) {
      const close = open.startsWith('<dialog') ? '</dialog>' : '</div>';
      const p = page('desktop/home.html', (h) => h.replace('</body>', `${open}<p>Please reset your password.</p><button id="RESET_NOW">Reset</button>${close}</body>`));
      expect(matchesBlocker(p.doc)).toBe(true);
      expect(pnbAdapter.classify(p).view).toBe('security_prompt');
    }
  });
});

describe('PNB review round 5 (code-review.md)', () => {
  const page = (file: string, edit: (html: string) => string) => {
    const f = fx(file);
    return parsePage(f.url, edit(f.html));
  };
  const matchesBlocker = (doc: Document) => pnbAdapter.blockers.some((b) => doc.querySelector(b) !== null);

  it('Z1: a full-page "reset now" form without a password field, beside the menu, is the security prompt', () => {
    const p = page('desktop/home.html', (h) =>
      h.replace('<h2>Welcome to Internet Banking</h2>', '<form id="pwExpired"><p>Your password has expired.</p><input type="submit" id="RESET_NOW" value="Reset Now"></form>'),
    );
    expect(pnbAdapter.classify(p).view).toBe('security_prompt');
  });

  it('Z2: a closed native dialog used as a template neither blocks nor counts as a dialog', () => {
    const p = page('desktop/home.html', (h) => h.replace('</body>', '<dialog role="dialog"><p>Please reset your password.</p><button id="RESET_NOW">Reset</button></dialog></body>'));
    expect(pnbAdapter.classify(p).view).toBe('home');
    expect(matchesBlocker(p.doc)).toBe(false);
    expect(pnbAdapter.next(BALANCE, p, pnbAdapter.classify(p))).toMatchObject({ type: 'click', label: 'Manage Accounts' });
    const open = page('desktop/home.html', (h) => h.replace('</body>', '<dialog role="dialog" open><p>Please reset your password.</p><button id="RESET_NOW">Reset</button></dialog></body>'));
    expect(pnbAdapter.classify(open).view).toBe('security_prompt');
    expect(matchesBlocker(open.doc)).toBe(true);
  });
});

describe('PNB review round 6 (code-review.md)', () => {
  it('W1: a closed native dialog template inside a content form is not the security prompt', () => {
    const f = fx('desktop/home.html');
    const p = parsePage(
      f.url,
      f.html.replace('<h2>Welcome to Internet Banking</h2>', '<form id="content"><dialog><p>Reset</p><button id="RESET_NOW">Reset</button></dialog></form>'),
    );
    expect(pnbAdapter.classify(p).view).toBe('home');
  });
});
