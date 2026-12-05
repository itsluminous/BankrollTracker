/**
 * Example adapter over synthetic pages (src/lib/refresh/__fixtures__/example).
 * It exists to exercise the engine and the fixture harness; it is not a real
 * bank. A real adapter (PNB, HDFC) follows the same shape: everything about
 * the bank's pages lives in its one file, and its tests run on saved pages.
 *
 * The example bank serves a desktop site at bank.example and a mobile site at
 * m.bank.example. Desktop asks for the CAPTCHA on its own page; mobile puts it
 * inside the login form (so mobile declares no 'captcha' view).
 */
import type { BankAdapter, CaptchaForm, CodeForm, Goal, LoginForm, ParsedPage, Stage, Action, UrlState } from '../adapter';
import type { AccountKind, AccountRead, AccountTarget, Classification, FdRead, Layout, PageNotice, View } from '../types';
import { VIEWS } from '../types';

const DESKTOP = 'https://bank.example';
const MOBILE = 'https://m.bank.example';
const NOTICES: readonly PageNotice[] = ['wrong_otp', 'wrong_captcha', 'bad_credentials', 'locked', 'code_resent'];

function layoutOf(url: string): Layout {
  try {
    return new URL(url).origin === MOBILE ? 'mobile' : 'desktop';
  } catch {
    return 'desktop';
  }
}

function text(el: Element | null): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** "1,23,456.78", "₹ -2,500", "Rs. 50,000" to a number; NaN when there are no digits. */
export function parseAmount(raw: string): number {
  const cleaned = raw.replace(/[^0-9.-]/g, '');
  if (!/\d/.test(cleaned)) return NaN;
  return Number(cleaned);
}

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

/** "15/03/2027" or "15 Mar 2027" to "2027-03-15"; "" when unreadable. */
export function parseDate(raw: string): string {
  const s = raw.trim();
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(s);
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, '0')}`;
  return '';
}

function last4(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  return digits.slice(-4);
}

function kindOf(raw: string): AccountKind | null {
  const t = raw.toLowerCase();
  if (t.startsWith('sav') || t === 'sb') return 'savings';
  if (t.startsWith('cur') || t === 'ca') return 'current';
  return null;
}

function classifyView(doc: Document): View {
  // The security prompt comes first: it can sit on top of any page.
  if (doc.querySelector('[data-modal="reset-password"]') || /please reset your password/i.test(text(doc.body))) {
    return 'security_prompt';
  }
  if (doc.querySelector('#login-form, form.m-login')) return 'login';
  if (doc.querySelector('#otp-form, form.m-otp')) return 'otp';
  if (doc.querySelector('#captcha-form')) return 'captcha';
  if (doc.querySelector('#accounts-table, ul.m-accounts')) return 'accounts';
  if (doc.querySelector('#deposits-table, ul.m-deposits')) return 'fds';
  if (doc.querySelector('nav#main-nav, nav.m-tabs')) return 'home';
  return 'unknown';
}

function noticeOf(doc: Document): PageNotice | undefined {
  const raw = doc.querySelector('[data-notice]')?.getAttribute('data-notice');
  return NOTICES.find((n) => n === raw);
}

const NAV: Record<Layout, { accounts: string; fds: string }> = {
  desktop: { accounts: 'a#nav-accounts', fds: 'a#nav-deposits' },
  mobile: { accounts: 'button[data-tab="accounts"]', fds: 'button[data-tab="deposits"]' },
};

export const exampleAdapter: BankAdapter = {
  bank: 'EXAMPLE',
  displayName: 'Example Bank',
  origins: [DESKTOP, MOBILE],
  loginUrl: `${DESKTOP}/login`,
  layouts: ['desktop', 'mobile'],
  views: VIEWS,
  // The mobile site asks for the CAPTCHA inside the login form, so it has no CAPTCHA page.
  viewsByLayout: { mobile: VIEWS.filter((v) => v !== 'captcha') },
  maxLoginMode: 'auto',
  blockers: ['[data-modal="reset-password"]'],

  classify(page: ParsedPage): Classification {
    const notice = noticeOf(page.doc);
    return { view: classifyView(page.doc), layout: layoutOf(page.url), ...(notice ? { notice } : {}) };
  },

  urlState(url: string): UrlState {
    let path: string;
    try {
      const u = new URL(url);
      if (u.origin !== DESKTOP && u.origin !== MOBILE) return 'unknown';
      path = u.pathname;
    } catch {
      return 'unknown';
    }
    if (path === '/app/welcome') return 'security_prompt';
    if (path.startsWith('/login')) return 'pre_login';
    if (path.startsWith('/app/')) return 'post_login';
    return 'unknown';
  },

  next(goal: Goal, _page: ParsedPage, c: Classification): Action | Stage {
    switch (c.view) {
      case 'security_prompt':
        return { type: 'blocked', reason: 'security_prompt' };
      case 'unknown':
        return { type: 'blocked', reason: 'unknown_page' };
      case 'login':
        return { type: 'needs_user', kind: 'login' };
      case 'otp':
        return { type: 'needs_user', kind: 'otp' };
      case 'captcha':
        return { type: 'needs_user', kind: 'captcha' };
    }
    if (c.notice === 'locked') return { type: 'blocked', reason: 'locked' };
    const nav = NAV[c.layout];
    if (goal.kind === 'login') return { type: 'ready' };
    if (goal.kind === 'balance') {
      return c.view === 'accounts' ? { type: 'ready' } : { type: 'click', selector: nav.accounts, label: 'Accounts' };
    }
    return c.view === 'fds' ? { type: 'ready' } : { type: 'click', selector: nav.fds, label: 'Deposits' };
  },

  recoverUrl(layout: Layout): string | null {
    return `${layout === 'mobile' ? MOBILE : DESKTOP}/app/home`;
  },

  loginForm(page: ParsedPage, c: Classification): LoginForm | null {
    if (c.view !== 'login') return null;
    if (c.layout === 'desktop') {
      return page.doc.querySelector('#login-form') ? { username: '#user', password: '#pass', submit: '#login-btn' } : null;
    }
    const form: LoginForm = { username: 'input[name="uid"]', password: 'input[name="pwd"]', submit: 'button.m-submit' };
    if (page.doc.querySelector('form.m-login input[name="cap"]')) {
      form.captcha = { input: 'input[name="cap"]', image: 'img.m-cap' };
    }
    return form;
  },

  otpForm(_page: ParsedPage, c: Classification): CodeForm | null {
    if (c.view !== 'otp') return null;
    return c.layout === 'desktop'
      ? { input: '#otp', submit: '#otp-submit' }
      : { input: 'input[name="otp"]', submit: 'button.m-otp-go' };
  },

  captchaForm(_page: ParsedPage, c: Classification): CaptchaForm | null {
    if (c.view !== 'captcha') return null;
    return { input: '#captcha-input', submit: '#captcha-submit', image: '#captcha-img' };
  },

  extractAccounts(page: ParsedPage): AccountRead[] {
    const doc = page.doc;
    const desktop = Array.from(doc.querySelectorAll('#accounts-table tr.acct')).map((row) => ({
      last4: last4(text(row.querySelector('.acct-no'))),
      kind: kindOf(text(row.querySelector('.acct-type'))),
      balance: parseAmount(text(row.querySelector('.acct-bal'))),
    }));
    const mobile = Array.from(doc.querySelectorAll('ul.m-accounts li.m-acct')).map((row) => ({
      last4: last4(text(row.querySelector('.m-no'))),
      kind: kindOf(text(row.querySelector('.m-type'))),
      balance: parseAmount(text(row.querySelector('.m-bal'))),
    }));
    return [...desktop, ...mobile].filter((a) => a.last4.length === 4);
  },

  extractFds(page: ParsedPage, account: AccountTarget): FdRead[] {
    const doc = page.doc;
    const rows: FdRead[] = [
      ...Array.from(doc.querySelectorAll('#deposits-table tr.fd')).map((row) => ({
        linkedLast4: last4(text(row.querySelector('.fd-linked'))),
        principal: parseAmount(text(row.querySelector('.fd-amt'))),
        maturityDate: parseDate(text(row.querySelector('.fd-mat'))),
      })),
      ...Array.from(doc.querySelectorAll('ul.m-deposits li.m-fd')).map((row) => ({
        linkedLast4: last4(text(row.querySelector('.m-fd-link'))),
        principal: parseAmount(text(row.querySelector('.m-fd-amt'))),
        maturityDate: parseDate(text(row.querySelector('.m-fd-mat'))),
      })),
    ];
    return rows.filter((fd) => fd.linkedLast4 === account.last4);
  },
};
