/**
 * PNB (Punjab National Bank) retail internet banking.
 *
 * Everything PNB-specific lives in this file: when PNB changes a page, the
 * fix belongs here and in __fixtures__/pnb. The flow follows
 * automation/recordings/PNB.py, except that it starts on the User ID page:
 *
 *   User ID page (iretail.pnb.bank.in, opened directly)
 *   --> password page with the CAPTCHA in the form --> [OTP page] --> home,
 *   sometimes with an informational "OK" popup --> Manage Accounts menu
 *   --> Account Summary (savings, current and Term Deposit rows)
 *   --> one detail page per Term Deposit for its maturity date --> Back.
 *
 * The landing page (ibanking.pnb.bank.in) has no login of its own: its
 * "Retail Internet Banking" link opens the login on iretail.pnb.bank.in, so the
 * engine opens that login page directly (LOGIN_URL, the link's own address).
 *
 * The selectors come from PNB.py. The landing page, the User ID page (its
 * User ID field and Continue button) and the password + CAPTCHA page (its
 * password field, CAPTCHA field and picture, and Log In) were checked against
 * the REAL pages in __fixtures__/pnb/real (2026-12-06). Everything else PNB.py
 * does not show is a guess that the synthetic fixtures share: the OTP page, the
 * mobile layout, error and info messages, the security prompt, logged-in URLs
 * and the ids marked "guess" below. Each guess is on the live-check list in the
 * task's DECISIONS.md.
 *
 * Rules kept here, not in the engine:
 * - Only the known informational popup is dismissed (its OK button). Any
 *   other dialog stops the read; nothing else on it is clicked.
 * - The engine has no hover, and PNB's menu panels open only on CSS :hover (real
 *   menu and PNB's public new_style_HW.css, 2026-12-06), so the Account Summary
 *   item is in the page but never drawn: the host refuses to click it. The
 *   engine follows the item's own link instead, started from the page as a tap
 *   starts it (the host's guarded navigate), and clicks it only when it has no
 *   usable link. PNB's links are single-use (a second request of one, or of any
 *   link of a page already left, ends the session): the engine loads a URL at most
 *   once per login and never acts again on a page a navigation left, and a "Your
 *   Session has expired" page ends the read as session_lost.
 * - FD rows name no linked account (fdsUnlinked): the engine gives them to the
 *   one account marked as having FDs and refuses to guess between two.
 * - Amounts keep paise. "Dr." is a negative balance.
 * - A missing element yields null / NaN / '' so the engine fails the step as
 *   layout_changed; nothing is guessed. Selectors are data: the engine passes
 *   them to the host as arguments, never inside script source.
 */
import type { Action, BankAdapter, CaptchaForm, CodeForm, FdDetail, FdRow, Goal, LoginForm, ParsedPage, Stage, UrlState } from '../adapter';
import { isActionable, isHiddenShell } from '../dom';
import type { AccountKind, AccountRead, Classification, Layout, PageNotice, View } from '../types';

/** The Retail login and, presumably, the logged-in pages (not seen yet). */
const RETAIL_ORIGIN = 'https://iretail.pnb.bank.in';
/** The landing page with the link; kept so a bank redirect back to it is recognized, not refused. */
const LANDING_ORIGIN = 'https://ibanking.pnb.bank.in';
const ORIGINS: readonly string[] = [RETAIL_ORIGIN, LANDING_ORIGIN];
/**
 * PNB's maintenance page. On 2026-12-10, from at least 05:19 to 05:28 IST, an anonymous GET of
 * LOGIN_URL answered 302 to it (its host did not even resolve); by 05:42 the login page was back.
 */
const MAINTENANCE_PAGES: readonly string[] = ['https://netbanking.netpnb.com/error/MaintenancePage.html'];
/** Exactly where the landing page's "Retail Internet Banking" link points (real page, 2026-12-06). */
const LOGIN_URL =
  `${RETAIL_ORIGIN}/corp/AuthenticationController?FORMSGROUP_ID__=AuthenticationFG&__START_TRAN_FLAG__=Y` +
  '&__FG_BUTTONS__=LOAD&ACTION.LOAD=Y&AuthenticationFG.LOGIN_FLAG=1&BANK_ID=024';

/** Path parts of the pages before and after login (the User ID page's path is real; the rest a guess). */
const PRE_LOGIN_PATHS = [/^\/$/, /^\/corp\/AuthenticationController/i];
const POST_LOGIN_PATHS = [/^\/corp\/Finacle/i];
/** Where PNB's menu links point (real menu: href="Finacle?bwayparam=..." on the /corp/ pages). */
const MENU_LINK_PATH = '/corp/Finacle';

/** Selectors. One place to change when PNB changes its markup. */
const SEL = {
  // Landing page: any link to the Retail login (real page: two, one hidden in the phone layout).
  retailLink: `a[href*="//iretail.pnb.bank.in/corp/AuthenticationController"]`,
  // Login pages (labels "User ID :*" and "Password:*" in PNB.py).
  userId: '[id="AuthenticationFG.USER_PRINCIPAL"]', // real page
  userIdSubmit: '[id="STU_VALIDATE_CREDENTIALS"]', // real page: an input "Continue", disabled until the page's onkeyup validate() in the User ID field enables it
  password: '[id="AuthenticationFG.ACCESS_CODE"]', // real page: type password, label "Password:*"
  captchaInput: '[id="AuthenticationFG.ENTERED_CAPTCHA_CODE"]', // real page (and PNB.py): text field, maxlength 6
  // Real page: an <img> whose src is an inline PNG (140x50), next to a "Refresh" submit (REFRESH_CAPTCHA).
  captchaImage: 'img[id="dynamicImage"]',
  loginSubmit: '[id="VALIDATE_STU_CREDENTIALS1"]', // real page: an input "Log In" (PNB.py clicks the text "Log In")
  // OTP page (not in PNB.py at all).
  otpInput: '[id="AuthenticationFG.OTP_VALUE"]',
  otpSubmit: '[id="OTP_SUBMIT"]',
  // Messages the bank shows on a page (guess).
  errorMessage: '.errorMessage, .redbg',
  infoMessage: '.infoMessage',
  // Logged-in pages.
  menuBar: '[id="menuBar"], [id="Manage_Accounts"]',
  // Synthetic pages only: on the real menu the id is on the link itself (href javascript:void(0)) and a
  // click does not open its :hover panel, so this fallback matches nothing there (the summary link is followed).
  manageAccounts: '[id="Manage_Accounts"] > a',
  mobileMenu: '[id="mobileMenuToggle"]', // guess
  accountSummaryItem: '[id="Account-Details_Account-Summary"]', // from PNB.py; real menu: an <a href="Finacle?bwayparam=...">
  // Role and aria only: a class such as .modal also matches templates that CSS keeps hidden.
  // A native <dialog> counts only when open, whatever role it carries.
  dialog: '[role="dialog"]:not(dialog), [role="alertdialog"]:not(dialog), [aria-modal="true"]:not(dialog), dialog[open]',
  popupOk: '[id="POPUP_OK"]', // guess: PNB.py clicks the button named "OK"
  // Account Summary (from PNB.py). PNB.py's selector was "#SummaryList tr.listwhiterow, tr.listgreyrow",
  // whose second part is not scoped, so rows are taken wherever they are, as long as they carry PNB's
  // account-summary ids; a row split into a second table is not silently dropped.
  summaryList: '[id="SummaryList"]',
  summaryRowCandidates: '.listwhiterow, .listgreyrow',
  rowNumber: '.menuPullDownHead',
  // Prefixes stop before "[i]": jsdom's selector engine mishandles a quoted prefix that ends in "[".
  rowDisplayName: '[id^="HREF_AccountSummaryFG.ACCOUNT_DISPLAY_NAME_ARRAY"]',
  rowType: '[id^="AccountSummaryFG.ACCOUNT_TYPE_ARRAY"]',
  rowName: '[id^="HREF_AccountSummaryFG.ACCOUNT_NAME_ARRAY"]',
  rowBalance: '[id^="HREF_AccountSummaryFG.BALANCE_ARRAY"]',
  // Term Deposit detail page.
  fdDetail: '[id="HREF_maturityDateOutput"], [id="HREF_actIDOutput"]', // real page (2026-12-07); the date id is also in PNB.py
  fdMaturity: '[id="HREF_maturityDateOutput"]', // from PNB.py
  // Real page (2026-12-07): the deposit's own account ID, as the summary row shows it ("...DP...").
  fdNumber: '[id="HREF_actIDOutput"]',
  // Real page (2026-12-07): "Deposit Amount", the principal saved (kupraki's choice, 2026-12-07).
  fdDepositAmount: '[id="HREF_depositAmountOutput"]',
  back: '[id="BACK"]', // from PNB.py
  // Security prompt: a forced password change or reset. Nothing on it is clicked.
  securityForm: 'form#changePassword',
  securityButton: '[id="RESET_NOW"], [id="CHANGE_PASSWORD"]',
  // Real pages (2026-12-07): the header's Logout link, no confirmation; it lands on a logged-out page.
  logout: 'a[id="HREF_Logout"]',
} as const;

/**
 * Sent with every action; the host refuses to act while one matches an element that is rendered
 * (it or its content has a visible box; see the host contract). They are a subset of what isSecurityPrompt finds: the password-change form, or the
 * reset/change controls inside a dialog that its own markup does not hide (a control in a plain
 * form is left to isSecurityPrompt at the next read). A "Change Password" menu link, a page-wide
 * form around the menu, or a hidden template does not stop every click. A dialog hidden only by
 * an ancestor or by CSS still matches the selector, but the phone host does not count it while it
 * is not rendered.
 */
const NOT_HIDDEN = [
  ':not([hidden])',
  ':not([inert])',
  ':not([aria-hidden="true"])',
  ':not([style*="display: none"])',
  ':not([style*="display:none"])',
  ':not([style*="visibility: hidden"])',
  ':not([style*="visibility:hidden"])',
].join('');
// Inline styles are matched only as written above (one space or none, lower case); other spellings
// still match the blocker (they fail closed: one wait, then layout_changed).
const SHOWING_DIALOGS = ['[role="dialog"]:not(dialog)', '[role="alertdialog"]:not(dialog)', '[aria-modal="true"]:not(dialog)', 'dialog[open]'].map(
  (d) => `${d}${NOT_HIDDEN}`,
);
const BLOCKERS: readonly string[] = [
  `form#changePassword${NOT_HIDDEN}`,
  ...['RESET_NOW', 'CHANGE_PASSWORD'].flatMap((id) => SHOWING_DIALOGS.map((d) => `${d} [id="${id}"]`)),
];

/** The popup PNB.py dismissed with OK. Only a popup whose text matches this is ever dismissed. */
const INFO_POPUP_TEXT = /(do not|never) share your (otp|password)|will never ask/i;
const SECURITY_TEXT = /(reset|change) your password|unusual activity/i;
/**
 * PNB's page for an ended session: "Error / Your Session has expired." on the phone (2026-12-06),
 * "Session Expired" titled on the pre-login site. PNB's links are single-use: requesting one a second
 * time, or a second link of a page already left, ends the session (probe, task pnb-account-summary-fix).
 */
const SESSION_EXPIRED_TEXT = /\b(your )?session (has )?expired\b/i;
const MOBILE_MARKER = 'body.mobile'; // guess: how PNB marks its phone layout
/** PNB's CAPTCHA is 6 characters (the real field's maxlength): a shorter one on the page is not complete. */
const CAPTCHA_LENGTH = 6;

function text(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function shown(doc: Document, selector: string): Element | null {
  const el = doc.querySelector(selector);
  return el && isActionable(el) ? el : null;
}

/**
 * "1,23,456.78 Cr." to 123456.78; "2,500.00 Dr." and "INR -2,500.00" to -2500. Keeps paise. Anything
 * else (no digits, extra words, "(-) 2,500") is NaN, so the engine fails the step rather than guess a sign.
 */
export function parseAmount(raw: string): number {
  const s = raw.replace(/\s+/g, ' ').trim();
  const m = /^(-)?\s*(?:rs\.?|inr|\u20b9)?\s*(-)?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*(cr\.?|dr\.?)?$/i.exec(s);
  if (!m) return NaN;
  const n = Number(m[3].replace(/,/g, ''));
  if (!Number.isFinite(n)) return NaN;
  const minus = m[1] === '-' || m[2] === '-';
  const debit = /^dr/i.test(m[4] ?? '');
  if (minus && /^cr/i.test(m[4] ?? '')) return NaN; // "-500 Cr." contradicts itself
  return minus || debit ? -n : n;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/**
 * "18/03/2026", "18-03-2026", "18 Mar 2026", "18-Mar-2026", or PNB's Term Deposit details page's
 * "18/03/26" (two-digit years are 20yy) to "2026-03-18"; "" when unreadable.
 */
export function parseDate(raw: string): string {
  const s = raw.trim();
  let day: number;
  let month: number;
  let year: number;
  let m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})$/.exec(s);
  if (m) {
    [day, month, year] = [Number(m[1]), Number(m[2]), m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])];
  } else {
    m = /^(\d{1,2})[ -]([A-Za-z]{3})[ -](\d{4})$/.exec(s);
    if (!m || !MONTHS[m[2].toLowerCase()]) return '';
    [day, month, year] = [Number(m[1]), MONTHS[m[2].toLowerCase()], Number(m[3])];
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function last4(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 4 ? digits.slice(-4) : '';
}

function kindOf(raw: string): AccountKind | null {
  if (/savings/i.test(raw)) return 'savings';
  if (/current/i.test(raw)) return 'current';
  return null;
}

const isTermDeposit = (typeText: string) => /term deposit|fixed deposit/i.test(typeText);

/** Account Summary rows: any listwhiterow / listgreyrow that carries PNB's account-type id. */
function summaryRows(doc: Document): Element[] {
  return Array.from(doc.querySelectorAll(SEL.summaryRowCandidates)).filter((row) => row.querySelector(SEL.rowType));
}

/**
 * The row's index in PNB's ...ARRAY[i] ids, from the link that opens it. '' (so the engine fails
 * the step) when that id is not unique on the page, for example if a second table restarts at 0.
 */
function rowIndex(row: Element): string {
  const id = row.querySelector(SEL.rowName)?.getAttribute('id') ?? '';
  const index = /\[(\d{1,4})\]$/.exec(id)?.[1] ?? '';
  if (!index) return '';
  return row.ownerDocument.querySelectorAll(nameLink(index)).length === 1 ? index : '';
}

const nameLink = (index: string) => `[id="HREF_AccountSummaryFG.ACCOUNT_NAME_ARRAY[${index}]"]`;

function accountNumberText(row: Element): string {
  const head = text(row.querySelector(SEL.rowNumber));
  if (head) return head.split(' ')[0];
  return text(row.querySelector(SEL.rowDisplayName));
}

function layoutOf(doc: Document): Layout {
  return doc.querySelector(MOBILE_MARKER) ? 'mobile' : 'desktop';
}

/** A visible forced password change or reset. A hidden template or a menu link does not count. */
function isSecurityPrompt(doc: Document): boolean {
  if (shown(doc, SEL.securityForm)) return true;
  // A reset/change control counts inside a dialog, or inside a form that is not page-wide: a form that
  // also holds the menu (as Finacle pages may) does not make the menu's Change Password link a prompt.
  const inOwnForm = (el: Element) => {
    const form = el.closest('form');
    return !!form && !form.querySelector(SEL.menuBar);
  };
  // A control inside a closed native <dialog> is a template, never a prompt.
  const showing = (el: Element) =>
    isActionable(el) && !el.closest('dialog:not([open])') && (!!el.closest(SEL.dialog) || inOwnForm(el));
  if (Array.from(doc.querySelectorAll(SEL.securityButton)).some(showing)) return true;
  return visibleDialogs(doc).some((d) => SECURITY_TEXT.test(text(d)));
}

/**
 * PNB's session-ended page: its title or visible text says the session expired, and it has no menu,
 * login field or account table (a logged-in page that merely mentions expiry is not it).
 */
function isSessionExpired(page: ParsedPage): boolean {
  const doc = page.doc;
  if (doc.querySelector(SEL.menuBar) || doc.querySelector(SEL.summaryList) || doc.querySelector(SEL.password) || doc.querySelector(SEL.userId)) return false;
  return SESSION_EXPIRED_TEXT.test(page.title) || SESSION_EXPIRED_TEXT.test(text(doc.body));
}

/** Visible dialogs, outermost only (a dialog nested in another is one dialog); one whose whole content its markup hides is not one. */
function visibleDialogs(doc: Document): Element[] {
  const all = Array.from(doc.querySelectorAll(SEL.dialog)).filter((d) => isActionable(d) && !isHiddenShell(d));
  return all.filter((d) => !all.some((o) => o !== d && o.contains(d)));
}

function classifyView(doc: Document): View {
  // The security prompt comes first: it can sit on top of any page.
  if (isSecurityPrompt(doc)) return 'security_prompt';
  if (doc.querySelector(SEL.password) || doc.querySelector(SEL.userId) || doc.querySelector(SEL.retailLink)) return 'login';
  if (doc.querySelector(SEL.otpInput)) return 'otp';
  if (doc.querySelector(SEL.fdDetail)) return 'fd_detail';
  if (doc.querySelector(SEL.summaryList) || summaryRows(doc).length > 0) return 'accounts';
  // The Account Summary page without its table: PNB changed it. Stop rather than wander the menu.
  if (Array.from(doc.querySelectorAll('h1, h2')).some((h) => /account summary/i.test(text(h)))) return 'unknown';
  if (doc.querySelector(SEL.menuBar)) return 'home';
  return 'unknown';
}

/**
 * Reads the bank's message on a login or OTP page. Order matters: an error that mentions the
 * User ID or password is a credential refusal even if it also mentions the CAPTCHA, so refused
 * credentials are never re-submitted (PNB locks the User ID after a few invalid attempts), and
 * only a statement that the account IS locked counts as locked, not a warning that it will be.
 */
function noticeOf(doc: Document, view: View): PageNotice | undefined {
  if (view !== 'login' && view !== 'otp') return undefined;
  const err = Array.from(doc.querySelectorAll(SEL.errorMessage)).map(text).join(' ');
  const warnsOfLock = /\b(will be|before|after|until|attempts? (left|remaining))\b[^.]{0,60}\b(locked|disabled|blocked)\b/i.test(err);
  if (!warnsOfLock && /\b(has been|is|been|are) (temporarily |permanently )?(locked|disabled|blocked)\b|\blocked out\b/i.test(err)) return 'locked';
  if (view === 'login' && /user ?id|password|credential/i.test(err)) return 'bad_credentials';
  if (view === 'otp' && /\botp\b|one time password/i.test(err)) return 'wrong_otp';
  if (view === 'login' && /captcha|characters shown/i.test(err)) return 'wrong_captcha';
  const info = Array.from(doc.querySelectorAll(SEL.infoMessage)).map(text).join(' ');
  if (view === 'otp' && /resent|re-sent|sent again/i.test(info)) return 'code_resent';
  return undefined;
}

/**
 * A dialog on a logged-in page. Only the known informational popup is dismissed, and only with
 * its own OK button; any other dialog stops the read and nothing on it is clicked.
 */
function dialogStep(doc: Document): Action | Stage | null {
  const all = Array.from(doc.querySelectorAll(SEL.dialog)).filter((d) => isActionable(d) && !isHiddenShell(d));
  if (all.length === 0) return null;
  const blocked: Stage = { type: 'blocked', reason: 'unknown_page' };
  // The OK button must be the only one on the page (the click goes by id), and every showing
  // dialog must hold it: a second dialog beside the popup, even inside one wrapper, stops the read.
  const oks = doc.querySelectorAll(SEL.popupOk);
  const ok = oks.length === 1 ? oks[0] : null;
  if (!ok || !isActionable(ok) || !all.every((d) => d.contains(ok))) return blocked;
  // All showing dialogs hold the button, so they nest; the innermost one is the popup itself.
  const popup = all.find((d) => !all.some((o) => o !== d && d.contains(o)));
  return popup && INFO_POPUP_TEXT.test(text(popup)) ? { type: 'click', selector: SEL.popupOk, label: 'OK' } : blocked;
}

/**
 * The Account Summary item's own link as an absolute URL, or null. Only a link to PNB's menu
 * address on the Retail site counts (https, same origin, path /corp/Finacle, a query), resolved
 * against the page's URL, on an <a> whose markup does not hide it (hidden, inert, aria-hidden or an
 * inline display:none on it or an ancestor; a CSS rule such as PNB's :hover panel is not markup).
 * When the page holds the item more than once (a second copy of the menu), every copy must pass and
 * the first is used. Anything else is null and the item is clicked as before.
 */
export function summaryLink(doc: Document, pageUrl: string): string | null {
  const items = Array.from(doc.querySelectorAll(SEL.accountSummaryItem));
  if (items.length === 0) return null;
  const links = items.map((el) => (el.tagName === 'A' && isActionable(el) ? menuLink(el.getAttribute('href'), pageUrl) : null));
  return links.every((l) => l !== null) ? links[0] : null;
}

function menuLink(href: string | null, pageUrl: string): string | null {
  if (!href || !href.trim()) return null;
  let u: URL;
  try {
    u = new URL(href, pageUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.origin !== RETAIL_ORIGIN || u.username || u.password) return null;
  if (u.pathname !== MENU_LINK_PATH || !u.search) return null;
  u.hash = '';
  return u.href;
}

/**
 * The next step on a logged-in page toward the Account Summary. PNB opens its menu panels on
 * :hover only, which the engine cannot give, so the item's own link is followed (summaryLink).
 * Without one, the item is clicked if its markup shows it, else Manage Accounts, then the mobile
 * menu button (Manage Accounts first, so an open mobile menu is not toggled shut again).
 */
function towardSummary(doc: Document, pageUrl: string): Action | Stage {
  const link = summaryLink(doc, pageUrl);
  if (link) return { type: 'navigate', url: link, label: 'Account Summary' };
  if (shown(doc, SEL.accountSummaryItem)) return { type: 'click', selector: SEL.accountSummaryItem, label: 'Account Summary' };
  if (shown(doc, SEL.manageAccounts)) return { type: 'click', selector: SEL.manageAccounts, label: 'Manage Accounts' };
  if (shown(doc, SEL.mobileMenu)) return { type: 'click', selector: SEL.mobileMenu, label: 'Menu' };
  return { type: 'blocked', reason: 'unknown_page' };
}

export const pnbAdapter: BankAdapter = {
  bank: 'PNB',
  displayName: 'PNB',
  origins: ORIGINS,
  loginUrl: LOGIN_URL,
  maintenancePages: MAINTENANCE_PAGES,
  layouts: ['desktop', 'mobile'],
  // No separate CAPTCHA page (it is in the password form); one summary page serves balances and FDs.
  views: ['login', 'otp', 'home', 'accounts', 'fd_detail', 'security_prompt', 'unknown'],
  maxLoginMode: 'auto',
  // Each CAPTCHA try re-submits the password, and PNB warns it locks the User ID after 3 invalid
  // attempts; whether a wrong CAPTCHA counts is not known, so stay below that.
  maxCaptchaAttempts: 2,
  // PNB warns it locks the User ID after 3 invalid attempts: the engine keeps the password submits
  // since PNB last accepted the password at 2 across runs, and does not retry a refused login.
  loginAttemptLimit: 3,
  blockers: BLOCKERS,
  fdsUnlinked: true,

  classify(page: ParsedPage): Classification {
    const view = classifyView(page.doc);
    const notice = noticeOf(page.doc, view);
    return { view, layout: layoutOf(page.doc), ...(notice ? { notice } : {}) };
  },

  urlState(url: string): UrlState {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return 'unknown';
    }
    if (!ORIGINS.includes(u.origin)) return 'unknown';
    if (POST_LOGIN_PATHS.some((p) => p.test(u.pathname))) return 'post_login';
    if (PRE_LOGIN_PATHS.some((p) => p.test(u.pathname))) return 'pre_login';
    return 'unknown';
  },

  next(goal: Goal, page: ParsedPage, c: Classification): Action | Stage {
    const doc = page.doc;
    if (c.view === 'security_prompt') return { type: 'blocked', reason: 'security_prompt' };
    if (c.notice === 'locked') return { type: 'blocked', reason: 'locked' };
    switch (c.view) {
      case 'unknown':
        // During a read, PNB's own "session has expired" page ends the login cleanly (no reload).
        return goal.kind !== 'login' && isSessionExpired(page) ? { type: 'blocked', reason: 'session_lost' } : { type: 'blocked', reason: 'unknown_page' };
      case 'otp':
        return { type: 'needs_user', kind: 'otp' };
      case 'login': {
        // The engine opens LOGIN_URL itself, so the landing page during a login means PNB sent the
        // page back there: stop rather than guess which of its links (or tabs) to follow.
        const onLanding = !doc.querySelector(SEL.userId) && !doc.querySelector(SEL.password);
        if (onLanding && goal.kind === 'login') return { type: 'blocked', reason: 'unknown_page' };
        return { type: 'needs_user', kind: 'login' };
      }
    }
    if (goal.kind === 'login') return { type: 'ready' };
    // A dialog on any logged-in page is handled before anything is read or clicked under it.
    const dialog = dialogStep(doc);
    if (dialog) return dialog;
    switch (c.view) {
      case 'accounts':
        return { type: 'ready' };
      case 'fd_detail':
        return shown(doc, SEL.back) ? { type: 'click', selector: SEL.back, label: 'Back' } : { type: 'blocked', reason: 'unknown_page' };
      default:
        return towardSummary(doc, page.url);
    }
  },

  // The header's Logout link on any logged-in page that shows it, unless a dialog is up.
  logout(page: ParsedPage, c: Classification): Action | null {
    if (c.view === 'security_prompt' || c.view === 'login' || c.view === 'otp') return null;
    if (dialogStep(page.doc)) return null;
    return page.doc.querySelectorAll(SEL.logout).length === 1 && shown(page.doc, SEL.logout) ? { type: 'click', selector: SEL.logout, label: 'Logout' } : null;
  },

  // PNB's logged-in URLs carry session state and are not known: never navigate to a guessed one.
  recoverUrl(): string | null {
    return null;
  },

  loginForm(page: ParsedPage, c: Classification): LoginForm | null {
    if (c.view !== 'login') return null;
    const doc = page.doc;
    if (doc.querySelector(SEL.password)) {
      const form: LoginForm = { password: SEL.password, submit: SEL.loginSubmit };
      if (doc.querySelector(SEL.captchaInput)) form.captcha = { input: SEL.captchaInput, image: SEL.captchaImage, length: CAPTCHA_LENGTH };
      return form;
    }
    const uid = doc.querySelector(SEL.userId);
    if (uid && !uid.hasAttribute('readonly')) return { username: SEL.userId, submit: SEL.userIdSubmit };
    return null;
  },

  otpForm(_page: ParsedPage, c: Classification): CodeForm | null {
    return c.view === 'otp' ? { input: SEL.otpInput, submit: SEL.otpSubmit } : null;
  },

  // PNB asks for the CAPTCHA inside the password form, not on a page of its own.
  captchaForm(): CaptchaForm | null {
    return null;
  },

  extractAccounts(page: ParsedPage): AccountRead[] {
    const out: AccountRead[] = [];
    for (const row of summaryRows(page.doc)) {
      const typeText = text(row.querySelector(SEL.rowType));
      if (isTermDeposit(typeText)) continue;
      const l4 = last4(accountNumberText(row));
      if (l4.length !== 4) continue;
      out.push({ last4: l4, kind: kindOf(typeText), balance: parseAmount(text(row.querySelector(SEL.rowBalance))) });
    }
    return out;
  },

  // Not used: PNB's FD rows have no maturity date, so FDs are read through fdDetails.
  extractFds() {
    return [];
  },

  fdDetails: {
    // The row's balance confirms nothing and is not saved for a deposit: the details page's
    // Deposit Amount is the principal (see read).
    list(page: ParsedPage): FdRow[] {
      return summaryRows(page.doc)
        .filter((row) => isTermDeposit(text(row.querySelector(SEL.rowType))))
        .map((row) => {
          const l4 = last4(accountNumberText(row));
          return { ref: rowIndex(row), principal: parseAmount(text(row.querySelector(SEL.rowBalance))), ...(l4 ? { last4: l4 } : {}) };
        });
    },
    open(page: ParsedPage, ref: string): Action | null {
      if (!/^\d{1,4}$/.test(ref)) return null;
      const selector = nameLink(ref);
      if (page.doc.querySelectorAll(selector).length !== 1) return null;
      return shown(page.doc, selector) ? { type: 'click', selector, label: 'Open deposit' } : null;
    },
    // The principal saved is this page's Deposit Amount (kupraki, 2026-12-07; PNB.py saved the
    // summary row's balance, which can include credited interest). No amount is compared with the
    // row, so the deposit's own number confirms the right row was opened. Without that number, or
    // under a dialog, nothing is read (an empty date fails the step); an unreadable Deposit Amount
    // (NaN) fails it too.
    read(page: ParsedPage): FdDetail {
      const l4 = last4(text(page.doc.querySelector(SEL.fdNumber)));
      if (!l4 || dialogStep(page.doc)) return { maturityDate: '' };
      const amount = parseAmount(text(page.doc.querySelector(SEL.fdDepositAmount)));
      return { maturityDate: parseDate(text(page.doc.querySelector(SEL.fdMaturity))), last4: l4, depositAmount: amount };
    },
  },
};
