/**
 * HDFC Bank NetBanking (now.hdfc.bank.in).
 *
 * Everything HDFC-specific lives in this file: when HDFC changes a page, the
 * fix belongs here and in __fixtures__/hdfc. The flow follows
 * automation/recordings/HDFC.py and the URLs kupraki gave:
 *
 *   /retail-app/ --> sign-in pages under /auth/realms/retail/ (Customer ID and
 *   password, [Proceed Here], [OTP method: SMS, Get OTP], [OTP]) -->
 *   /retail-app/select-context --> /retail-app/dashboard, maybe with
 *   "Do It Later" popups --> Accounts --> FD/RD --> Fixed Deposit (slow)
 *   --> Logout, then its confirmation.
 *
 * HDFC showed a "Please reset your password!" modal when a script logged in,
 * so the login is the person's by default:
 * - maxLoginMode is autofill. A login set to auto runs as autofill.
 * - user_types: the app fills and clicks nothing until /retail-app/dashboard;
 *   kupraki types, taps and enters the OTP on the bank page.
 * - autofill: the engine fills Customer ID and password; kupraki taps Login.
 *   Then, as kupraki asked, the app taps Proceed Here, the second SMS option
 *   and Get OTP when each is showing, skipping any that is not. The OTP goes
 *   through the engine's OTP prompt and kupraki taps Submit. The Login button
 *   is never clicked by the app in any mode.
 * - The reset-password modal, the update-password page or any security
 *   warning is security_prompt: nothing on it is clicked, ever.
 *
 * After login (both modes): every "Do It Later" popup is dismissed with its
 * own button, the .bb-switch__slider toggle HDFC.py clicked is never touched,
 * and any other dialog stops the read. A missing optional button is skipped;
 * a missing required one ends that step as layout_changed (no guessing, no
 * empty FD list from a page that could not be read).
 *
 * The names and selectors marked "from HDFC.py" come from that recording;
 * everything marked "guess" is invented and shared with the SYNTHETIC
 * fixtures, and is on the live-check list in the task's DECISIONS.md.
 * Selectors are data: the engine passes them to the host, never inside script.
 */
import type { Action, BankAdapter, CaptchaForm, CodeForm, Goal, LoginForm, ParsedPage, Stage, UrlState } from '../adapter';
import { isActionable } from '../dom';
import type { AccountKind, AccountRead, AccountTarget, Classification, FdRead, Layout, PageNotice, View } from '../types';

const ORIGIN = 'https://now.hdfc.bank.in';

/** Selectors. One place to change when HDFC changes its markup. */
const SEL = {
  // Login page. The accessible names are from HDFC.py; carrying them as aria-label is a guess.
  username: 'input[aria-label="Enter Customer ID/User ID"]',
  password: 'input[aria-label="Enter Password"]',
  loginButton: 'button#kc-login', // guess (HDFC.py: the button named "Login"); never clicked by the app
  error: '[data-role="error"], [role="alert"]', // guess
  info: '[data-role="info"], [role="status"]', // guess
  // Sign-in steps the app taps in autofill only (names from HDFC.py, attributes guessed).
  proceedHere: 'button[data-role="proceed-here"]',
  getOtp: 'button[data-role="get-otp"]',
  radio: 'input[type="radio"]',
  // OTP entry (guess: HDFC.py had kupraki type it and pressed "Submit").
  otpInput: 'input[aria-label="Enter OTP"]',
  otpSubmit: 'button[data-role="otp-submit"]',
  selectContext: '[data-role="select-context"]', // guess
  // Logged-in pages (guess, except the names).
  mainNav: '[data-role="main-nav"], [data-role="tab-bar"], [data-role="dashboard"]',
  accountsLink: 'a[data-role="nav-accounts"]', // HDFC.py: link "Accounts"
  fdRd: 'button[data-role="nav-fd-rd"]', // HDFC.py: button "FD/RD"
  fixedDeposit: 'a[data-role="nav-fixed-deposit"]', // HDFC.py: link "Fixed Deposit"
  mobileMenu: 'button[data-role="mobile-menu"]',
  logout: 'button[data-role="logout"]', // HDFC.py: button "Logout"
  logoutConfirm: 'button[data-role="logout-confirm"]', // HDFC.py: a second "Logout"
  doItLater: 'button[data-role="do-it-later"]', // HDFC.py: button "Do It Later"
  // Accounts (from HDFC.py).
  accountsOverview: '[data-role="accounts-overview"]', // guess
  multiTile: 'bb-multiple-account-product-tile-ui',
  singleTile: '.bb-product-kind',
  mask: 'bb-common-mask-account-number span',
  integer: '.integer',
  decimal: '.decimal', // guess: HDFC.py read .integer only and dropped paise
  // Fixed deposits (guess, except "Matures on").
  fdOverview: '[data-role="fd-overview"]',
  fdCard: '[data-role="fd-card"]',
  fdEmpty: '[data-role="fd-empty"]',
  loading: '.bb-loading-indicator, [role="progressbar"]',
  // Dialogs: role and aria only; a native <dialog> counts only when open.
  dialog: '[role="dialog"]:not(dialog), [role="alertdialog"]:not(dialog), [aria-modal="true"]:not(dialog), dialog[open]',
  // Security prompt (guess): HDFC's modal buttons are Close and Reset Password; Keycloak's form.
  resetPassword: '[data-role="reset-password"]',
  passwordUpdateForm: 'form#kc-passwd-update-form',
} as const;

const NOT_HIDDEN = [
  ':not([hidden])',
  ':not([inert])',
  ':not([aria-hidden="true"])',
  ':not([style*="display: none"])',
  ':not([style*="display:none"])',
  ':not([style*="visibility: hidden"])',
  ':not([style*="visibility:hidden"])',
].join('');
const SHOWING_DIALOGS = ['[role="dialog"]:not(dialog)', '[role="alertdialog"]:not(dialog)', '[aria-modal="true"]:not(dialog)', 'dialog[open]'].map(
  (d) => `${d}${NOT_HIDDEN}`,
);
/**
 * Sent with every action; the host refuses to act while one matches. A subset of what
 * isSecurityPrompt finds: the update-password form, and a Reset Password control inside a
 * dialog its own markup does not hide. A text-only warning is caught at the next read.
 */
const BLOCKERS: readonly string[] = [`${SEL.passwordUpdateForm}${NOT_HIDDEN}`, ...SHOWING_DIALOGS.map((d) => `${d} ${SEL.resetPassword}`)];

const SECURITY_TEXT = /(reset|change|update) your password|unusual (activity|login|sign.?in)|suspicious|security (alert|warning)/i;
const MOBILE_MARKER = 'body.bb-layout--mobile'; // guess
/** HDFC.py chose the second "SMS Mobile number" radio (.nth(1)). */
const SMS_LABEL = /sms mobile number/i;
const SMS_INDEX = 1;
/** How long one wait for the slow FD list lasts; the engine re-reads after each (1a205d9 waited 10 s once). */
const FD_WAIT_MS = 15_000;

function text(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** The element for `selector` if it is showing and, when given, its text matches. */
function shown(doc: Document, selector: string, label?: RegExp): Element | null {
  const el = doc.querySelector(selector);
  if (!el || !isActionable(el)) return null;
  return !label || label.test(text(el)) ? el : null;
}

/** "Rs. 1,23,456.78", "\u20b91,23,456.78" or "-2,500.00" to a number with paise; anything else NaN. */
export function parseAmount(raw: string): number {
  const s = raw.replace(/\s+/g, ' ').trim();
  const m = /^(-)?\s*(?:rs\.?|inr|\u20b9)?\s*(-)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)$/i.exec(s);
  if (!m || (m[1] && m[2])) return NaN;
  const n = Number(m[3].replace(/,/g, ''));
  if (!Number.isFinite(n)) return NaN;
  return m[1] || m[2] ? -n : n;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** "11 Jun 2026" (HDFC.py's format) to "2026-06-11"; "" when unreadable. */
export function parseDate(raw: string): string {
  const m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(raw.trim());
  if (!m || !MONTHS[m[2].toLowerCase()]) return '';
  const [day, month, year] = [Number(m[1]), MONTHS[m[2].toLowerCase()], Number(m[3])];
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function layoutOf(doc: Document): Layout {
  return doc.querySelector(MOBILE_MARKER) ? 'mobile' : 'desktop';
}

/** Visible dialogs, outermost only. */
function visibleDialogs(doc: Document): Element[] {
  const all = Array.from(doc.querySelectorAll(SEL.dialog)).filter((d) => isActionable(d) && !d.closest('dialog:not([open])'));
  return all.filter((d) => !all.some((o) => o !== d && o.contains(d)));
}

/** A forced password reset or change, or a security warning. A hidden template does not count. */
function isSecurityPrompt(page: ParsedPage): boolean {
  const doc = page.doc;
  if (urlStateOf(page.url) === 'security_prompt') return true;
  if (doc.querySelector(SEL.passwordUpdateForm) && isActionable(doc.querySelector(SEL.passwordUpdateForm) as Element)) return true;
  const resets = Array.from(doc.querySelectorAll(SEL.resetPassword));
  if (resets.some((el) => isActionable(el) && !el.closest('dialog:not([open])') && !!el.closest(SEL.dialog))) return true;
  if (visibleDialogs(doc).some((d) => SECURITY_TEXT.test(text(d)))) return true;
  const notices = Array.from(doc.querySelectorAll('[role="alert"], h1, h2')).filter((el) => isActionable(el));
  return notices.some((el) => SECURITY_TEXT.test(text(el)));
}

/** The SMS option HDFC.py chose (the second "SMS Mobile number" radio), or null. */
function smsRadio(doc: Document): Element | null {
  const labelOf = (r: Element) => {
    const id = r.getAttribute('id');
    const forLabel = id ? doc.querySelector(`label[for="${id.replace(/["\\]/g, '')}"]`) : null;
    return text(r.closest('label') ?? forLabel) || r.getAttribute('aria-label') || '';
  };
  const sms = Array.from(doc.querySelectorAll(SEL.radio)).filter((r) => SMS_LABEL.test(labelOf(r)));
  return sms[SMS_INDEX] ?? null;
}

/** A selector for one radio, by its id. Null when the id cannot be used safely. */
function radioSelector(el: Element): string | null {
  const id = el.getAttribute('id') ?? '';
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id)) return null;
  const sel = `input[type="radio"][id="${id}"]`;
  return el.ownerDocument.querySelectorAll(sel).length === 1 ? sel : null;
}

const checked = (el: Element) => el.hasAttribute('checked') || el.getAttribute('aria-checked') === 'true';

function hasCredentialField(doc: Document): boolean {
  return !!doc.querySelector(SEL.username) || !!doc.querySelector(SEL.password);
}

function hasSignInStep(doc: Document): boolean {
  return !!shown(doc, SEL.proceedHere, /^proceed here$/i) || !!smsRadio(doc) || !!shown(doc, SEL.getOtp, /^get otp$/i);
}

function onSignInPage(url: string): boolean {
  try {
    const u = new URL(url);
    return u.origin === ORIGIN && (u.pathname.startsWith('/auth/realms/retail/') || /^\/retail-app\/select-context\/?$/.test(u.pathname));
  } catch {
    return false;
  }
}

function classifyView(page: ParsedPage): View {
  const doc = page.doc;
  // The security prompt comes first: it can sit on top of any page.
  if (isSecurityPrompt(page)) return 'security_prompt';
  if (hasCredentialField(doc)) return 'login';
  const otp = doc.querySelector(SEL.otpInput);
  if (otp && isActionable(otp)) return 'otp';
  // Proceed Here, the OTP-method page and the select-context page are steps of the login.
  if (hasSignInStep(doc) || doc.querySelector(SEL.selectContext)) return 'login';
  if (doc.querySelector(SEL.fdOverview)) return 'fds';
  if (doc.querySelector(SEL.accountsOverview) || doc.querySelector(SEL.multiTile) || doc.querySelector(SEL.singleTile)) return 'accounts';
  if (doc.querySelector(SEL.mainNav)) return 'home';
  // A sign-in or select-context page showing none of the above is still part of the login: in
  // autofill the engine waits there for kupraki (login_timeout if it never moves on).
  if (onSignInPage(page.url)) return 'login';
  return 'unknown';
}

/**
 * The bank's message on a login or OTP page. Only a statement that the access IS locked
 * counts as locked, not a warning that it will be; a refusal that names the Customer ID or
 * password is a credential refusal, so refused credentials are never filled again.
 */
function noticeOf(doc: Document, view: View): PageNotice | undefined {
  if (view !== 'login' && view !== 'otp') return undefined;
  const err = Array.from(doc.querySelectorAll(SEL.error)).filter((e) => isActionable(e)).map(text).join(' ');
  const warnsOfLock = /\b(will be|before|after|until|attempts? (left|remaining))\b[^.]{0,60}\b(locked|disabled|blocked)\b/i.test(err);
  if (!warnsOfLock && /\b(has been|is|been|are) (temporarily |permanently )?(locked|disabled|blocked)\b|\blocked out\b/i.test(err)) return 'locked';
  if (view === 'login' && /customer id|user ?id|password|credential/i.test(err)) return 'bad_credentials';
  if (view === 'otp' && /\botp\b|one time password/i.test(err)) return 'wrong_otp';
  const info = Array.from(doc.querySelectorAll(SEL.info)).filter((e) => isActionable(e)).map(text).join(' ');
  if (view === 'otp' && /new otp|resent|re-sent|sent again/i.test(info)) return 'code_resent';
  return undefined;
}

/**
 * The next sign-in tap the app makes in autofill, as kupraki asked: Proceed Here, the
 * second SMS option, Get OTP, each only when it is showing. Never on a page with a
 * credential field (the Login tap is kupraki's), so never the Login button.
 */
function signInTap(doc: Document): Action | null {
  if (hasCredentialField(doc)) return null;
  if (shown(doc, SEL.proceedHere, /^proceed here$/i)) return { type: 'click', selector: SEL.proceedHere, label: 'Proceed Here' };
  const sms = smsRadio(doc);
  if (sms && isActionable(sms) && !checked(sms)) {
    const sel = radioSelector(sms);
    if (sel) return { type: 'click', selector: sel, label: 'SMS option' };
  }
  if (shown(doc, SEL.getOtp, /^get otp$/i)) return { type: 'click', selector: SEL.getOtp, label: 'Get OTP' };
  return null;
}

/**
 * A dialog on a logged-in page. Only "Do It Later" is ever tapped, with its own button, when
 * every showing dialog holds that one button; any other dialog stops the read untouched.
 */
function dialogStep(doc: Document): Action | Stage | null {
  const dialogs = visibleDialogs(doc);
  if (dialogs.length === 0) return null;
  const buttons = Array.from(doc.querySelectorAll(SEL.doItLater));
  const button = buttons.length === 1 ? buttons[0] : null;
  if (button && isActionable(button) && /^do it later$/i.test(text(button)) && dialogs.every((d) => d.contains(button))) {
    return { type: 'click', selector: SEL.doItLater, label: 'Do It Later' };
  }
  return { type: 'blocked', reason: 'unknown_page' };
}

function towardAccounts(doc: Document): Action | Stage {
  if (shown(doc, SEL.accountsLink, /^accounts$/i)) return { type: 'click', selector: SEL.accountsLink, label: 'Accounts' };
  return { type: 'blocked', reason: 'unknown_page' };
}

/** Fixed Deposit when the FD/RD menu is open; else FD/RD; else (mobile) the menu that holds it. */
function towardFds(doc: Document): Action | Stage {
  if (shown(doc, SEL.fixedDeposit, /^fixed deposits?$/i)) return { type: 'click', selector: SEL.fixedDeposit, label: 'Fixed Deposit' };
  if (shown(doc, SEL.fdRd, /^fd\s*\/\s*rd$/i)) return { type: 'click', selector: SEL.fdRd, label: 'FD/RD' };
  if (shown(doc, SEL.mobileMenu)) return { type: 'click', selector: SEL.mobileMenu, label: 'Menu' };
  return { type: 'blocked', reason: 'unknown_page' };
}

function fdLoading(doc: Document): boolean {
  const overview = doc.querySelector(SEL.fdOverview);
  if (!overview) return false;
  if (overview.getAttribute('aria-busy') === 'true') return true;
  return Array.from(overview.querySelectorAll(SEL.loading)).some((el) => isActionable(el));
}

/** HDFC.py's rule for one FD card: the last amount before "Matures on <date>". */
const FD_TEXT = /\u20b9\s*([\d,]+(?:\.\d+)?)[^\u20b9]*?Matures on (\d{1,2} [A-Za-z]{3} \d{4})/g;

/** Each card as an FD, or an unreadable one (NaN / '') so the engine fails the step. */
function readFdCards(doc: Document): FdRead[] {
  return Array.from(doc.querySelectorAll(`${SEL.fdOverview} ${SEL.fdCard}`)).map((card) => {
    const matches = Array.from(text(card).matchAll(FD_TEXT));
    if (matches.length !== 1) return { principal: NaN, maturityDate: '' };
    return { principal: parseAmount(matches[0][1]), maturityDate: parseDate(matches[0][2]) };
  });
}

/** The FD page can be read: not loading, and either readable FD cards or the bank's own "no deposits" line. */
function fdReadable(doc: Document): boolean {
  if (fdLoading(doc)) return false;
  const cards = readFdCards(doc);
  const empty = doc.querySelector(`${SEL.fdOverview} ${SEL.fdEmpty}`);
  if (cards.length > 0) return !empty && cards.every((f) => Number.isFinite(f.principal) && f.principal >= 0 && f.maturityDate !== '');
  return !!empty && isActionable(empty) && /\bno (fixed )?deposits?\b/i.test(text(empty));
}

function kindOf(raw: string): AccountKind | null {
  if (/\bsavings a\/c\b/i.test(raw)) return 'savings';
  if (/\bcurrent a\/c\b/i.test(raw)) return 'current';
  return null;
}

/** One tile's view for the layout: HDFC renders a desktop and a mobile copy of each tile. */
function tileViews(doc: Document, layout: Layout): Element[] {
  const multi = Array.from(doc.querySelectorAll(SEL.multiTile)).map((tile) => {
    const want = tile.querySelector(layout === 'mobile' ? '.mobile-view' : '.desktop-view');
    return want ?? tile.querySelector(layout === 'mobile' ? '.desktop-view' : '.mobile-view') ?? tile;
  });
  if (multi.length > 0) return multi;
  return Array.from(doc.querySelectorAll(SEL.singleTile));
}

function last4Of(tile: Element): string {
  for (const span of Array.from(tile.querySelectorAll(SEL.mask))) {
    const m = /^\*{2,}\s*(\d{4})$/.exec(text(span));
    if (m) return m[1];
  }
  return '';
}

function balanceOf(tile: Element): number {
  const integer = tile.querySelector(SEL.integer);
  if (!integer) return NaN;
  const whole = text(integer);
  if (whole.includes('.')) return parseAmount(whole);
  const dec = integer.parentElement?.querySelector(SEL.decimal);
  const decText = dec ? text(dec) : '';
  if (decText && !/^\.\d{1,2}$/.test(decText)) return NaN;
  return parseAmount(`${whole}${decText}`);
}

export function urlStateOf(url: string): UrlState {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return 'unknown';
  }
  if (u.origin !== ORIGIN) return 'unknown';
  const p = u.pathname;
  // Keycloak's required action for a new password (guess: live-check item).
  const action = (u.searchParams.get('execution') ?? u.searchParams.get('kc_action') ?? '').toUpperCase();
  if (p.startsWith('/auth/realms/retail/') && action === 'UPDATE_PASSWORD') return 'security_prompt';
  if (p === '/retail-app' || p === '/retail-app/') return 'pre_login';
  if (p.startsWith('/auth/realms/retail/')) return 'pre_login';
  // Where sign-in hands over to the app: not logged in yet, so the engine keeps waiting.
  if (/^\/retail-app\/select-context\/?$/.test(p)) return 'unknown';
  if (p.startsWith('/retail-app/')) return 'post_login';
  return 'unknown';
}

export const hdfcAdapter: BankAdapter = {
  bank: 'HDFC',
  displayName: 'HDFC',
  origins: [ORIGIN],
  loginUrl: `${ORIGIN}/retail-app/`,
  layouts: ['desktop', 'mobile'],
  // The OTP-method, Proceed Here and select-context pages are login views; no CAPTCHA page.
  views: ['login', 'otp', 'home', 'accounts', 'fds', 'security_prompt', 'unknown'],
  // HDFC flagged a script login with its reset-password modal: never let the app submit it.
  maxLoginMode: 'autofill',
  blockers: BLOCKERS,
  // HDFC's FD page names no account; the engine gives the FDs to the one account marked as having them.
  fdsUnlinked: true,

  classify(page: ParsedPage): Classification {
    const view = classifyView(page);
    const notice = noticeOf(page.doc, view);
    return { view, layout: layoutOf(page.doc), ...(notice ? { notice } : {}) };
  },

  urlState: urlStateOf,

  next(goal: Goal, page: ParsedPage, c: Classification): Action | Stage {
    const doc = page.doc;
    if (c.view === 'security_prompt') return { type: 'blocked', reason: 'security_prompt' };
    if (c.notice === 'locked') return { type: 'blocked', reason: 'locked' };
    switch (c.view) {
      case 'unknown':
        return { type: 'blocked', reason: 'unknown_page' };
      case 'otp':
        return { type: 'needs_user', kind: 'otp' };
      case 'login': {
        // The in-between sign-in taps are the app's in autofill only; in user_types (or with no
        // mode given) they are kupraki's.
        if (goal.kind === 'login' && goal.mode === 'autofill') {
          const tap = signInTap(doc);
          if (tap) return tap;
        }
        return { type: 'needs_user', kind: 'login' };
      }
    }
    if (goal.kind === 'login') return { type: 'ready' };
    // A dialog on a logged-in page is handled before anything is read or clicked under it.
    const dialog = dialogStep(doc);
    if (dialog) return dialog;
    if (goal.kind === 'balance') {
      if (c.view === 'accounts') return hdfcAdapter.extractAccounts(page).length > 0 ? { type: 'ready' } : { type: 'blocked', reason: 'unknown_page' };
      return towardAccounts(doc);
    }
    if (c.view === 'fds') {
      if (fdLoading(doc)) {
        return { type: 'waitFor', condition: { kind: 'selector', selector: `${SEL.fdOverview}[aria-busy="false"]` }, timeoutMs: FD_WAIT_MS, label: 'Fixed Deposits' };
      }
      return fdReadable(doc) ? { type: 'ready' } : { type: 'blocked', reason: 'unknown_page' };
    }
    return towardFds(doc);
  },

  // An unrecognized page or dialog might be a security warning this adapter failed to name;
  // navigating away from it would be acting on it, so a read stops there instead.
  recoverUrl(): string | null {
    return null;
  },

  loginForm(page: ParsedPage, c: Classification): LoginForm | null {
    if (c.view !== 'login') return null;
    const doc = page.doc;
    const form: LoginForm = { submit: SEL.loginButton };
    if (doc.querySelector(SEL.username)) form.username = SEL.username;
    if (doc.querySelector(SEL.password)) form.password = SEL.password;
    return form.username || form.password ? form : null;
  },

  otpForm(_page: ParsedPage, c: Classification): CodeForm | null {
    return c.view === 'otp' ? { input: SEL.otpInput, submit: SEL.otpSubmit } : null;
  },

  captchaForm(): CaptchaForm | null {
    return null;
  },

  extractAccounts(page: ParsedPage): AccountRead[] {
    const out: AccountRead[] = [];
    for (const tile of tileViews(page.doc, layoutOf(page.doc))) {
      const kind = kindOf(text(tile));
      if (!kind) continue; // HDFC.py read Savings and Current accounts only
      const l4 = last4Of(tile);
      if (!l4) continue;
      out.push({ last4: l4, kind, balance: balanceOf(tile) });
    }
    return out;
  },

  // All FDs on the page (they name no account; see fdsUnlinked). A page that is still loading or
  // shows neither cards nor the bank's "no deposits" line gives an unreadable FD, never [].
  extractFds(page: ParsedPage, _account: AccountTarget): FdRead[] {
    void _account;
    if (!fdReadable(page.doc)) return [{ principal: NaN, maturityDate: '' }];
    return readFdCards(page.doc);
  },

  logout(page: ParsedPage, c: Classification): Action | null {
    if (c.view === 'security_prompt') return null;
    const doc = page.doc;
    const dialogs = visibleDialogs(doc);
    const confirm = shown(doc, SEL.logoutConfirm, /^log ?out$/i);
    if (confirm && dialogs.length > 0 && dialogs.every((d) => d.contains(confirm))) {
      return { type: 'click', selector: SEL.logoutConfirm, label: 'Confirm logout' };
    }
    // Never under another dialog.
    if (dialogs.length === 0 && shown(doc, SEL.logout, /^log ?out$/i)) return { type: 'click', selector: SEL.logout, label: 'Logout' };
    return null;
  },
};
