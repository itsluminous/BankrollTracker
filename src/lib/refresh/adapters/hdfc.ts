/**
 * HDFC Bank NetBanking (now.hdfc.bank.in).
 *
 * Everything HDFC-specific lives in this file: when HDFC changes a page, the
 * fix belongs here and in __fixtures__/hdfc. The flow follows
 * automation/recordings/HDFC.py and the URLs the owner gave:
 *
 *   /retail-app/ --> sign-in pages under /auth/realms/retail/ (Customer ID and
 *   password, [Proceed Here], [OTP method: SMS, Get OTP], [OTP]) -->
 *   (on the real page the OTP steps open in #bb-modal over the sign-in form, same
 *   document: see SEL.mfaModal and __fixtures__/hdfc/real/after-login-*.html) -->
 *   /retail-app/select-context --> /retail-app/dashboard, maybe with
 *   "Do It Later" popups --> Accounts --> FD/RD --> Fixed Deposit (slow)
 *   --> Logout, then its confirmation.
 *
 * HDFC showed a "Please reset your password!" modal when a script logged in.
 * The default mode is user_types; the faster modes are the person's choice in
 * Settings, which tells them to pick one only after the HDFC test in the
 * Android app showed no reset-password prompt.
 * - user_types: the app fills and clicks nothing until /retail-app/dashboard;
 *   the person types, taps and enters the OTP on the bank page.
 * - autofill: the engine fills Customer ID and password; the person taps Login.
 *   Then, as the owner asked, the app taps Proceed Here, the second SMS option
 *   and Get OTP when each is showing, skipping any that is not. The OTP goes
 *   through the engine's OTP prompt and the person taps Submit. The app never
 *   clicks Login in this mode.
 * - auto: as autofill, and the engine also taps Login (once per login step,
 *   maxLoginSubmits) and submits the OTP from the app's prompt (SMS autofill or
 *   typed) once a code is there; an empty answer is never submitted.
 * - The reset-password modal, the update-password page or any security
 *   warning is security_prompt in every mode: nothing on it is clicked, the
 *   run stops and the login is capped at user_types for the cool-off.
 * - No anti-detection of any kind: the app drives the page the person sees,
 *   with the WebView's own user agent, as a person would.
 *
 * After login (every mode): HDFC's two-step-verification popup is dismissed
 * with its own "Do It Later" button, on each of its two screens (REAL_DO_IT_LATER;
 * on the synthetic pages, the guessed SEL.doItLater), the .bb-switch__slider toggle HDFC.py clicked is never touched,
 * and any other dialog stops the read. A missing optional button is skipped;
 * a missing required one ends that step as layout_changed (no guessing, no
 * empty FD list from a page that could not be read).
 *
 * The names and selectors marked "from HDFC.py" come from that recording;
 * everything marked "guess" is invented and shared with the SYNTHETIC
 * fixtures, and is on the live-check list in the task's DECISIONS.md.
 * The logged-in pages of the real site are read with REAL (below), from pages
 * saved after a real login (__fixtures__/hdfc/real, see real.json): the
 * dashboard, Accounts in the header (or the phone's sidebar), FD/RD > Fixed
 * Deposit, and the header's logout icon and its confirmation. The Show Balance
 * switch is never touched: balances come from the accounts list, not the
 * dashboard's masked totals.
 * Selectors are data: the engine passes them to the host, never inside script.
 */
import type { Action, BankAdapter, CaptchaForm, CodeForm, FdPagePosition, Goal, LoginForm, ParsedPage, Stage, UrlState } from '../adapter';
import type { WaitCondition } from '../host';
import { isActionable, isHiddenShell, isRendered } from '../dom';
import type { AccountKind, AccountRead, AccountTarget, Classification, FdRead, Layout, PageNotice, View } from '../types';

const ORIGIN = 'https://now.hdfc.bank.in';

/** Selectors. One place to change when HDFC changes its markup. */
const SEL = {
  // Login page. The accessible names are from HDFC.py; carrying them as aria-label is a guess.
  username: 'input[aria-label="Enter Customer ID/User ID"]',
  password: 'input[aria-label="Enter Password"]',
  loginButton: 'input#kc-login', // real page (an input type=submit, value Login); the engine clicks it in auto only
  // Real page: the password sits in a step the page draws at opacity 0 until the Customer ID field
  // gets focus (global.min.js removes slide-collapsed from every .login-step-2 then, and on submit).
  passwordSlide: '#password-slide-wrapper',
  error: '[data-role="error"], [role="alert"]', // guess
  info: '[data-role="info"], [role="status"]', // guess
  // Sign-in steps the app taps in autofill and auto (names from HDFC.py, attributes guessed).
  proceedHere: 'button[data-role="proceed-here"]',
  getOtp: 'button[data-role="get-otp"]',
  radio: 'input[type="radio"]',
  // OTP entry (guess: HDFC.py had the person type it and pressed "Submit").
  otpInput: 'input[aria-label="Enter OTP"]',
  otpSubmit: 'button[data-role="otp-submit"]',
  selectContext: '[data-role="select-context"]', // guess
  // Real page (global.min.js, public): after Login HDFC's script POSTs the form by fetch and, when
  // its server accepts the password, draws the OTP steps INTO THE SAME DOCUMENT: #bb-modal opens
  // over the sign-in form with a copy of a hidden template (so each id below is there twice; only
  // the copy in #bb-modal counts). Step 1: "Get an OTP using:" radios (input[name=channels],
  // channel-SMS, channel-BOTH, ...) and Get OTP. Step 2: the OTP field and Submit.
  mfaModal: '#bb-modal',
  // Real page: HDFC's loader (loaderController in global.min.js sets style display flex, then
  // none). While its server answers Login or Get OTP it empties and hides #bb-modal and shows
  // this, so the page shows the filled sign-in form again until the answer is drawn.
  loaderShowing: '#loader-overlay:is([style*="display: flex"], [style*="display:flex"])',
  // The loader is gone: also true on the next document (HDFC navigates after the OTP Submit), which has none.
  loaderDone: 'html:not(:has(#loader-overlay:is([style*="display: flex"], [style*="display:flex"])))',
  // HDFC answered Get OTP: its step was hidden for the request, its loader shows, or the OTP entry is there.
  mfaAnswered: '#bb-modal[hidden], #loader-overlay:is([style*="display: flex"], [style*="display:flex"]), #bb-modal #otpValue',
  mfaGetOtp: '#bb-modal #mfa-get-otp-btn',
  mfaRadio: '#bb-modal input[type="radio"]',
  mfaOtpInput: '#bb-modal #otpValue',
  mfaOtpSubmit: '#bb-modal #otp-submit-btn',
  // "You have entered incorrect OTP." (HDFC's script removes its d-none after a wrong code).
  mfaWrongOtp: '#bb-modal #attemptsText',
  // HDFC's other verification steps after an accepted password (split SMS + email OTP, the
  // choice of method, debit card, app notification, QR): the person's, the app taps nothing.
  mfaPersonStep: ['#split-otp-submit-btn', '#authenticator-list', '#debit-card-submit-btn', '#kavach-cancel-btn', '#kavach-qr-cancel-btn']
    .map((id) => `#bb-modal ${id}`)
    .join(', '),
  // Logged-in pages (guess, except the names).
  mainNav: '[data-role="main-nav"], [data-role="tab-bar"], [data-role="dashboard"]',
  accountsLink: 'a[data-role="nav-accounts"]', // HDFC.py: link "Accounts"
  fdRd: 'button[data-role="nav-fd-rd"]', // HDFC.py: button "FD/RD"
  fixedDeposit: 'a[data-role="nav-fixed-deposit"]', // HDFC.py: link "Fixed Deposit"
  mobileMenu: 'button[data-role="mobile-menu"]',
  logout: 'button[data-role="logout"]', // HDFC.py: button "Logout"
  logoutConfirm: 'button[data-role="logout-confirm"]', // HDFC.py: a second "Logout"
  doItLater: 'button[data-role="do-it-later"]', // HDFC.py: button "Do It Later" (SYNTHETIC pages only; see REAL_DO_IT_LATER)
  // Accounts (from HDFC.py).
  accountsOverview: '[data-role="accounts-overview"]', // guess
  multiTile: 'bb-multiple-account-product-tile-ui',
  singleTile: '.bb-product-kind',
  mask: 'bb-common-mask-account-number span',
  integer: '.integer',
  // Fixed deposits (guess, except "Matures on").
  fdOverview: '[data-role="fd-overview"]',
  fdCard: '[data-role="fd-card"]',
  fdEmpty: '[data-role="fd-empty"]',
  loading: '.bb-loading-indicator, [role="progressbar"]',
  // Dialogs: role and aria only; a native <dialog> counts only when open.
  dialog: '[role="dialog"]:not(dialog), [role="alertdialog"]:not(dialog), [aria-modal="true"]:not(dialog), dialog[open], .bb-modal, .modal.show',
  // Security prompt (guess): HDFC's modal buttons are Close and Reset Password; Keycloak's form.
  resetPassword: '[data-role="reset-password"]',
  passwordUpdateForm: 'form#kc-passwd-update-form',
} as const;

/**
 * HDFC's REAL logged-in app (a Backbase Angular app at /retail-app/), from pages saved after
 * the owner's own login (__fixtures__/hdfc/real/*-desktop.html, *-mobile.html; scrubbed). The SEL
 * entries above for the logged-in pages were guesses that match nothing there; they still drive the
 * SYNTHETIC fixtures. A page is the real app when it holds REAL.layout.
 */
const REAL_PAGES = 'bb-dashboard-wrapper, bb-multiple-account-product-tile-ui, bb-custom-accounts-list .bb-product-kind, bb-deposit-list-widget, bb-fixed-deposit-wrapper';
const REAL = {
  layout: 'bb-retail-layout .bb-layout',
  // Desktop draws the header navigation; a phone (under 992 px) folds it into a sidebar that this
  // class marks as open. Desktop carries both classes.
  layoutDesktop: '.bb-layout.bb-layout--high-resolution-view',
  navOpen: '.bb-layout.bb-layout--nav-expanded',
  sidebarToggle: 'bb-retail-layout button.bb-layout__nav-expand-marker[aria-label="Toggle sidebar"]',
  dashboard: 'bb-dashboard-wrapper',
  accountsList: 'bb-custom-accounts-list',
  fdList: 'bb-deposit-list-widget',
  // The Fixed Deposits tab's page; its list (fdList) is drawn only for a login with FDs.
  fdPage: 'bb-fixed-deposit-wrapper',
  fdBookTile: 'bb-fixed-deposit-wrapper .bb-book-deposit',
  // The tab's summary card ("Total Principal Amount (N Fixed Deposits)"): drawn from the deposit
  // summary for a resident login with deposits, before the list is asked for, so it stays if the list
  // fails. (NRE/NRO and FCNR logins are sent to another tab's address, which is never read as empty.)
  fdSummary: 'bb-fixed-deposit-resident-summary, bb-deposit-summary',
  // HDFC's error state (every failed deposits request draws it: public app code). Anywhere on the
  // page, not only in the wrapper: the reparsed page can move content out of it (see realFdRows).
  fdError: 'bb-common-error-state-ui, .bb-empty-state-ui',
  // HDFC's app-wide loader: its overlay while a request runs, and a screen-reader line that reads
  // "Loading complete" once one has finished.
  loader: 'bb-loader',
  loaderOverlay: 'bb-loader .app-loader',
  accountsLink: 'bb-mega-menu-nav-ui a.bb-layout__horizontal-nav-link[href="/retail-app/my-accounts"]',
  // The FD/RD menu: one copy per layout (the phone's carries -mb).
  fdRdDesktop: 'bb-mega-menu-nav-ui a#bb-menu-header-deposits-button',
  fdRdMobile: 'bb-mega-menu-nav-ui a#bb-menu-header-deposits-button-mb',
  fixedDepositDesktop: 'bb-mega-menu-nav-ui [aria-labelledby="bb-menu-header-deposits-button"] a[href="/retail-app/deposits/fixed-deposits"]',
  fixedDepositMobile: 'bb-mega-menu-nav-ui #deposits-menu-dropdown-mb a[href="/retail-app/deposits/fixed-deposits"]',
  // The header's logout icon, then its confirmation ("Are you sure you want to logout?").
  logout: 'bb-header-additional div.logout-icon-container[role="button"][aria-label="Logout"]',
  logoutConfirm: 'ngb-modal-window [role="alertdialog"] button.btn-primary',
  fdTitle: '.bb-product-kind__title',
  // A list of more than 5 FDs is paged: ng-bootstrap's pagination under the rows, and the line
  // "Showing 1 - 5 of 12 Deposits" beside it (HDFC's public list template).
  fdPager: 'bb-pagination-ui ngb-pagination',
  fdNextPage: 'bb-pagination-ui ngb-pagination li.page-item:not(.disabled) > a.page-link[aria-label="Next"]',
} as const;

/**
 * HDFC's two-step-verification upgrade popup ("Make your transactions more secure", Secure Now / Do It
 * Later), which HDFC shows after some logins (seen on the owner's phone 2026-12-08; HDFC.py tapped its
 * "Do It Later" up to three times). Its markup is from HDFC's public app code (component
 * bb-mfa-enablement, inside the ngb-modal-window every HDFC popup opens in): Do It Later on the first
 * screen shows a second one in the same popup ("Secure your transactions later?") whose own Do It Later
 * closes it. The buttons swap places and colours between the two screens (Secure Now first on the
 * first, Do It Later first on the second), so a button is never chosen by its place or colour alone:
 * the adapter taps one only when it is the one button named "Do It Later" in the one dialog showing
 * (realDoItLater), and each selector below also names its screen, so it cannot reach Secure Now on the
 * other screen if the popup changes between the read and the tap.
 */
const TWO_STEP = {
  // The first screen: its lock picture (templateLogo; bbAdobeCdn may put a CDN address before the path).
  first: '.bb-common-content-image-block > img[src*="security-lock.svg"]',
  // The second screen: the error container, the button bar, then "Visit Profile > Security Center ...".
  later: '.otp-error-container ~ .bb-button-bar ~ span.d-block.bb-subtitle.text-info.mt-4.text-center',
} as const;
const REAL_DO_IT_LATER = [
  // Also by the colour each Do It Later has on its screen (bbButton's btn-secondary / btn-primary).
  `ngb-modal-window .p-4:has(> ${TWO_STEP.first}) > .bb-button-bar > button.btn-secondary:nth-child(2)`,
  `ngb-modal-window .p-4:has(> ${TWO_STEP.later}) > .bb-button-bar > button.btn-primary:nth-child(1)`,
].join(', ');

const NOT_HIDDEN = [
  ':not([hidden])',
  ':not([inert])',
  ':not([aria-hidden="true"])',
  ':not([style*="display: none"])',
  ':not([style*="display:none"])',
  ':not([style*="visibility: hidden"])',
  ':not([style*="visibility:hidden"])',
].join('');
/**
 * HDFC's app keeps a "slow internet" banner (an ngb-alert with role alertdialog) in every page, shown
 * by its container's visibility when the network is slow: a notice, not a dialog.
 */
const NETWORK_BANNER = '.network-alert-container';
const SHOWING_DIALOGS = ['[role="dialog"]:not(dialog)', '[role="alertdialog"]:not(dialog)', '[aria-modal="true"]:not(dialog)', 'dialog[open]', '.bb-modal', '.modal.show'].map(
  (d) => `${d}${NOT_HIDDEN}`,
);
/**
 * The only dialogs the app ever taps in: Do It Later, Proceed Here, the logout confirmation, and
 * HDFC's own OTP steps after Login (by id: the dialog itself is #bb-modal, so a selector that
 * starts at #bb-modal would never match inside it).
 */
const OWN_DIALOG_BUTTONS = [
  SEL.doItLater,
  SEL.proceedHere,
  SEL.logoutConfirm,
  '#mfa-get-otp-btn',
  '#otp-submit-btn',
  // The real app's logout confirmation, by its own icon (its buttons sit in the .bb-button-bar every
  // HDFC modal uses, so they would exempt them all). Whether to tap it is decided at the read, by text.
  'img[alt="Logout Icon"]',
];
/**
 * Sent with every action but the Do It Later tap (which carries DO_IT_LATER_BLOCKERS); the host
 * refuses to act while one matches an element that is rendered,
 * so a prompt that appears between the engine's read and its click stops the click. (The sign-in
 * page always holds an empty div#multi-tab-active-session-alert-modal[aria-modal]: it matches
 * below but has no visible box, so the host lets the sign-in go on; it blocks once HDFC shows
 * its "Another Login Detected" content.) Besides the update-password form and
 * a Reset Password control, ANY showing dialog that does not hold one of the app's own dialog
 * buttons blocks: the real reset modal's markup is not known, and every other dialog stops the
 * read anyway. (A dialog that does hold one of those buttons is judged by its text at the read.)
 */
/** Inside an element its own markup hides: not showing, so not a blocker. */
/** (HDFC's slow-internet banner counts as hidden here too: a notice, not a prompt; see NETWORK_BANNER.) */
const HIDDEN_ANCESTOR = `:not(:is([hidden], [inert], [aria-hidden="true"], [style*="display: none"], [style*="display:none"], ${NETWORK_BANNER}) *)`;
/** The update-password form and a Reset Password control in a dialog: block every action. */
const SECURITY_BLOCKERS: readonly string[] = [
  `${SEL.passwordUpdateForm}${NOT_HIDDEN}${HIDDEN_ANCESTOR}`,
  ...SHOWING_DIALOGS.map((d) => `${d}${HIDDEN_ANCESTOR} ${SEL.resetPassword}`),
];
const BLOCKERS: readonly string[] = [
  ...SECURITY_BLOCKERS,
  ...SHOWING_DIALOGS.map(
    (d) => `${d}${HIDDEN_ANCESTOR}:not(:has(${OWN_DIALOG_BUTTONS.join(',')}))`,
  ),
];
/**
 * The blockers for the Do It Later tap alone (the click action carries them; every other action keeps
 * BLOCKERS, under which HDFC's two-step-verification popup blocks, so nothing else is tapped while it
 * shows). As BLOCKERS, except that the one dialog a rendered dialog may be is that popup, on either of
 * its screens: any other dialog at the moment of the tap (a security prompt that came up after the
 * read) refuses it. Unlike BLOCKERS these ignore aria-hidden and inert: while a popup shows, HDFC's
 * app (ng-bootstrap) marks everything else aria-hidden, a popup opened before it included, and such a
 * dialog under the popup must refuse the tap too. A dialog only aria-hidden is still drawn, so the
 * host, which judges on the real layout, counts it. Also any ngb-modal-window (HDFC's popup windows)
 * but the popup's own. Written compactly to fit the Android plugin (at most 16 blockers of at most 512
 * characters): role$=dialog for "dialog" and "alertdialog"; no :not(dialog), since a closed <dialog>
 * is display none, which the host never counts as showing, and an open one blocks as dialog[open].
 */
const NOT_UNDRAWN = ':not(:is([hidden],[style*="display: none"],[style*="display:none"],[style*="visibility: hidden"],[style*="visibility:hidden"]))';
const UNDRAWN_ANCESTOR = `:not(:is([hidden],[style*="display: none"],[style*="display:none"],${NETWORK_BANNER}) *)`;
const DO_IT_LATER_BLOCKERS: readonly string[] = [
  // The update-password form and a Reset Password control in a dialog, aria-hidden or not.
  `${SEL.passwordUpdateForm}${NOT_UNDRAWN}${UNDRAWN_ANCESTOR}`,
  ...['[role$=dialog]', '[aria-modal=true]', 'dialog[open]', '.bb-modal', '.modal.show'].map((d) => `${d}${NOT_UNDRAWN}${UNDRAWN_ANCESTOR} ${SEL.resetPassword}`),
  ...['[role$=dialog]', '[aria-modal=true]', 'dialog[open]', '.bb-modal', '.modal.show', 'ngb-modal-window'].map(
    (d) => `${d}${NOT_UNDRAWN}${UNDRAWN_ANCESTOR}:not(:has(${TWO_STEP.first},${TWO_STEP.later}))`,
  ),
];

/** In a dialog: any mention of a password (a reset, change or expiry prompt), or a security warning. */
const DIALOG_SECURITY_TEXT = /password|unusual (activity|login|sign.?in)|suspicious|security (alert|warning)|unauthori[sz]ed/i;
/** Anywhere on the page (headings and alerts): only a prompt to reset or change the password. */
const PAGE_SECURITY_TEXT = /\b(reset|change|update|set a new|create a new)\b[^.]{0,30}\bpassword\b|\bpassword\b[^.]{0,30}\b(expired|will expire|has to be changed|must be changed)\b/i;
const MOBILE_MARKER = 'body.bb-layout--mobile'; // guess
/** HDFC.py chose the second "SMS Mobile number" radio (.nth(1)). */
const SMS_LABEL = /sms mobile number/i;
const SMS_INDEX = 1;
/**
 * How long one wait for a slow list lasts (1a205d9 waited 10 s once). The engine re-reads after
 * each; its 25-round cap keeps a list that never loads under the 5-minute window (about 4 min).
 */
const LIST_WAIT_MS = 10_000;
/**
 * One wait for HDFC's loader to go or for its answer to Get OTP; the engine reads again after each.
 * Its round cap (maxRoundsPerStep) bounds the total, shared with the login's taps: a loader that
 * never goes ends the step as layout_changed after 25 rounds (each also settles and reads: some
 * minutes on a phone), nothing typed or tapped again.
 */
const LOADER_WAIT_MS = 10_000;
/**
 * HDFC's password step opens with a 0.35 s animation (opacity and height, global.min.css); typing
 * waits a little longer than that. HDFC.py waited 500 ms between the two fields too.
 */
const PASSWORD_STEP_SETTLE_MS = 500;

function text(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * Showing on HDFC's page: as isActionable, and not inside an element with Bootstrap's d-none class,
 * which is how HDFC's script hides its messages (a snapshot has no CSS, so the class is all there is).
 */
function shownOnPage(el: Element): boolean {
  return isActionable(el) && !el.closest('.d-none');
}

/**
 * The OTP step HDFC draws over its sign-in form after an accepted password, or null. Only a step
 * that is showing in #bb-modal counts (the hidden templates hold the same ids).
 */
function mfaStep(doc: Document): 'channel' | 'otp' | 'person' | null {
  const modal = doc.querySelector(SEL.mfaModal);
  if (!modal || !isActionable(modal)) return null;
  const otp = doc.querySelector(SEL.mfaOtpInput);
  if (otp && shownOnPage(otp)) return 'otp';
  const getOtp = doc.querySelector(SEL.mfaGetOtp);
  if (getOtp && shownOnPage(getOtp)) return 'channel';
  if (Array.from(doc.querySelectorAll(SEL.mfaPersonStep)).some(shownOnPage)) return 'person';
  return null;
}

/**
 * The one element for `selector` that is showing and, when given, whose text matches. Two such
 * elements (a desktop and a mobile copy) give null: the click goes by selector to the first match,
 * which might be the hidden one.
 */
function shown(doc: Document, selector: string, label?: RegExp): Element | null {
  const all = Array.from(doc.querySelectorAll(selector));
  const ok = all.filter((el) => isActionable(el) && (!label || label.test(text(el))));
  return ok.length === 1 && all.length === 1 ? ok[0] : null;
}

/** A visible loading indicator outside the content (a progress bar inside an FD card does not count). */
function loadingShown(root: ParentNode): boolean {
  return Array.from(root.querySelectorAll(SEL.loading)).some((el) => isActionable(el) && !el.closest(SEL.fdCard));
}

/** "Rs. 1,23,456.78", "\u20b91,23,456.78" or "-2,500.00" to a number with paise; anything else NaN. */
export function parseAmount(raw: string): number {
  const s = raw.replace(/\s+/g, ' ').trim();
  const m = /^(-)?\s*(?:rs\.?|inr|\u20b9)?\s*(-)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)$/i.exec(s);
  if (!m || (m[1] && m[2])) return NaN;
  // Commas must group as Indian (1,23,456) or Western (123,456) digits do: "1,23,4567" is two numbers run together.
  const whole = m[3].split('.')[0];
  if (whole.includes(',') && !/^\d{1,2}(,\d{2})*,\d{3}$/.test(whole) && !/^\d{1,3}(,\d{3})+$/.test(whole)) return NaN;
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

/** The real app (HDFC's Backbase retail app), as opposed to a sign-in page or a synthetic fixture. */
function realApp(doc: Document): boolean {
  return !!doc.querySelector(REAL.layout);
}

function layoutOf(doc: Document): Layout {
  if (realApp(doc)) return doc.querySelector(REAL.layoutDesktop) ? 'desktop' : 'mobile';
  return doc.querySelector(MOBILE_MARKER) ? 'mobile' : 'desktop';
}

/** Visible dialogs, outermost only. A dialog whose whole content its markup hides (HDFC's wrapper) is not one. */
function visibleDialogs(doc: Document): Element[] {
  const all = Array.from(doc.querySelectorAll(SEL.dialog)).filter(
    (d) => isActionable(d) && !isHiddenShell(d) && !d.closest('dialog:not([open])') && !d.closest(NETWORK_BANNER),
  );
  return all.filter((d) => !all.some((o) => o !== d && o.contains(d)));
}

/** A forced password reset or change, or a security warning. A hidden template does not count. */
function isSecurityPrompt(page: ParsedPage): boolean {
  const doc = page.doc;
  if (urlStateOf(page.url) === 'security_prompt') return true;
  if (doc.querySelector(SEL.passwordUpdateForm) && isActionable(doc.querySelector(SEL.passwordUpdateForm) as Element)) return true;
  const resets = Array.from(doc.querySelectorAll(SEL.resetPassword));
  if (resets.some((el) => isActionable(el) && !el.closest('dialog:not([open])') && !!el.closest(SEL.dialog))) return true;
  if (visibleDialogs(doc).some((d) => DIALOG_SECURITY_TEXT.test(text(d)))) return true;
  const notices = Array.from(doc.querySelectorAll('[role="alert"], h1, h2, h3, legend')).filter((el) => isActionable(el));
  return notices.some((el) => PAGE_SECURITY_TEXT.test(text(el)));
}

/** The SMS option HDFC.py chose (the second "SMS Mobile number" radio), or null. */
function smsRadio(doc: Document): Element | null {
  const labels = Array.from(doc.querySelectorAll('label'));
  const labelOf = (r: Element) => {
    const id = r.getAttribute('id');
    const forLabel = id ? labels.find((l) => l.getAttribute('for') === id) : undefined;
    return text(r.closest('label') ?? forLabel) || r.getAttribute('aria-label') || '';
  };
  // On the real page the radios are HDFC's OTP channels in #bb-modal (channel-SMS, channel-BOTH, ...).
  const radios = mfaStep(doc) === 'channel' ? SEL.mfaRadio : SEL.radio;
  const sms = Array.from(doc.querySelectorAll(radios)).filter((r) => SMS_LABEL.test(labelOf(r)) && isActionable(r));
  // HDFC.py took the second; with only one SMS option, that one.
  return sms[SMS_INDEX] ?? (sms.length === 1 ? sms[0] : null);
}

/** A selector for one radio, by its id. Null when the id cannot be used safely. */
function radioSelector(el: Element): string | null {
  const id = el.getAttribute('id') ?? '';
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id)) return null;
  const sel = `input[type="radio"][id="${id}"]`;
  return el.ownerDocument.querySelectorAll(sel).length === 1 ? sel : null;
}

const checked = (el: Element) => el.hasAttribute('checked') || el.getAttribute('aria-checked') === 'true';

/**
 * The sign-in form is what the page shows: a credential field, and not HDFC's OTP step drawn over
 * it (the fields stay in the page under that step, already filled; they are not a form to fill
 * again, and reading them as one made every accepted password look refused).
 */
function hasCredentialField(doc: Document): boolean {
  return (!!doc.querySelector(SEL.username) || !!doc.querySelector(SEL.password)) && mfaStep(doc) === null && !hdfcBusy(doc);
}

/**
 * HDFC's loader is showing: its server is answering a submit (Login, Get OTP, Submit). The sign-in
 * form under it is neither a form to fill nor the bank's answer, so the app waits for the answer.
 */
function hdfcBusy(doc: Document): boolean {
  return !!doc.querySelector(SEL.loaderShowing);
}

/** Get OTP: the real page's copy in #bb-modal, or the synthetic pages' button. */
function getOtpSelector(doc: Document): string {
  return mfaStep(doc) === 'channel' ? SEL.mfaGetOtp : SEL.getOtp;
}

function hasSignInStep(doc: Document): boolean {
  return !!shown(doc, SEL.proceedHere, /^proceed here$/i) || !!smsRadio(doc) || !!shown(doc, getOtpSelector(doc), /^get otp$/i);
}

function onSignInPage(url: string): boolean {
  try {
    const u = new URL(url);
    // /retail-app/ itself is the shell that hands over to sign-in: still part of the login.
    return u.origin === ORIGIN && (u.pathname.startsWith('/auth/realms/retail/') || /^\/retail-app(\/|\/select-context\/?)?$/.test(u.pathname));
  } catch {
    return false;
  }
}

function classifyView(page: ParsedPage): View {
  const doc = page.doc;
  // The security prompt comes first: it can sit on top of any page.
  if (isSecurityPrompt(page)) return 'security_prompt';
  if (hasCredentialField(doc)) return 'login';
  // HDFC's OTP steps over the sign-in form: the OTP field is the OTP view; the channel choice is a
  // step of the login (Get OTP), as the synthetic OTP-method page is, and so is any other of its
  // verification steps (the person's: the engine waits on it).
  const step = mfaStep(doc);
  if (step === 'otp') return 'otp';
  if (step === 'channel' || step === 'person') return 'login';
  const otp = doc.querySelector(SEL.otpInput);
  if (otp && isActionable(otp)) return 'otp';
  // Proceed Here, the OTP-method page and the select-context page are steps of the login.
  if (hasSignInStep(doc) || doc.querySelector(SEL.selectContext)) return 'login';
  if (doc.querySelector(SEL.fdOverview) || (realApp(doc) && (doc.querySelector(REAL.fdList) || doc.querySelector(REAL.fdPage)))) return 'fds';
  if (doc.querySelector(SEL.accountsOverview) || doc.querySelector(SEL.multiTile) || doc.querySelector(SEL.singleTile)) return 'accounts';
  if (doc.querySelector(SEL.mainNav) || (realApp(doc) && doc.querySelector(REAL.dashboard))) return 'home';
  // A sign-in or select-context page showing none of the above is still part of the login: in
  // autofill and auto the engine waits there for the person (login_timeout if it never moves on).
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
  // Each message on its own, and only one that is showing: HDFC's page keeps its messages in the
  // markup hidden by d-none, and words from two of them ("... email ID is invalid" and "Please enter
  // your Customer ID") are not one refusal.
  const errs = Array.from(doc.querySelectorAll(SEL.error)).filter((e) => shownOnPage(e)).map(text);
  const locks = errs.some((err) => {
    const warnsOfLock = /\b(will be|before|after|until|attempts? (left|remaining))\b[^.]{0,60}\b(locked|disabled|blocked)\b/i.test(err);
    return !warnsOfLock && /\b(has been|is|been|are) (temporarily |permanently )?(locked|disabled|blocked)\b|\blocked out\b/i.test(err);
  });
  if (locks) return 'locked';
  // A refusal says so; a tip such as "never share your password" in an alert is not one.
  const refused = (err: string) => /\b(invalid|incorrect|wrong|not valid|does not match|did not match|failed|not recogni[sz]ed)\b/i.test(err);
  // HDFC's verification step shows only after it accepted the password: nothing on it is a
  // credential refusal (its "no email ID registered to this customer ID ... is invalid" warning reads like one).
  const step = mfaStep(doc);
  if (view === 'login' && step === null && errs.some((err) => refused(err) && /customer id|user ?id|password|credential/i.test(err))) return 'bad_credentials';
  if (view === 'otp' && errs.some((err) => (refused(err) || /\bexpired\b/i.test(err)) && /\botp\b|one time password/i.test(err))) return 'wrong_otp';
  const wrongOtp = step === 'otp' ? doc.querySelector(SEL.mfaWrongOtp) : null;
  if (wrongOtp && shownOnPage(wrongOtp) && /incorrect otp/i.test(text(wrongOtp))) return 'wrong_otp';
  const info = Array.from(doc.querySelectorAll(SEL.info)).filter((e) => shownOnPage(e)).map(text).join(' ');
  if (view === 'otp' && /new otp|resent|re-sent|sent again/i.test(info)) return 'code_resent';
  return undefined;
}

/**
 * The next sign-in tap the app makes in autofill and auto, as the owner asked: Proceed Here,
 * the second SMS option, Get OTP, each only when it is showing. Never on a page with a
 * credential field, so never the Login button (in auto the engine taps that, once).
 */
function signInTap(doc: Document, tapped: readonly string[]): Action | null {
  // HDFC's other verification steps are the person's.
  if (hasCredentialField(doc) || mfaStep(doc) === 'person') return null;
  // Each button once per page: a Get OTP tapped twice would send a second OTP.
  if (!tapped.includes(SEL.proceedHere) && shown(doc, SEL.proceedHere, /^proceed here$/i)) {
    return { type: 'click', selector: SEL.proceedHere, label: 'Proceed Here' };
  }
  const sms = smsRadio(doc);
  // A radio's checked state is a live property the snapshot may not show: once tapped on this
  // page, it counts as chosen.
  const sel = sms ? radioSelector(sms) : null;
  if (sms && sel && isActionable(sms) && !checked(sms) && !tapped.includes(sel)) {
    return { type: 'click', selector: sel, label: 'SMS option' };
  }
  const getOtp = getOtpSelector(doc);
  if (!tapped.includes(getOtp) && shown(doc, getOtp, /^get otp$/i)) return { type: 'click', selector: getOtp, label: 'Get OTP' };
  return null;
}

/** Controls a person can press: what an accessibility tree calls a button. */
const BUTTON_ROLE = 'button, [role="button"], input[type="button"], input[type="submit"]';
const DO_IT_LATER = /^do it later$/;

/** A control's name as a person reads it: its text (an input's value), any aria-label and title too. */
function namesOf(el: Element): string[] {
  const own = el.tagName === 'INPUT' ? (el.getAttribute('value') ?? '') : (el.textContent ?? '');
  return [own, el.getAttribute('aria-label'), el.getAttribute('title')].filter((n): n is string => n !== null).map((n) => n.replace(/\s+/g, ' ').trim().toLowerCase());
}

/**
 * HDFC's two-step-verification popup on a logged-in page of HDFC's real app: Do It Later, matched as
 * HDFC.py matched it (a button named "Do It Later", any case and spacing), and only when all of this
 * holds: the address is one of HDFC's logged-in pages; exactly one dialog shows, and no other is drawn
 * under it (aria-hidden or not); exactly one control
 * in it is named Do It Later (every name it has says so); and REAL_DO_IT_LATER, the selector the host
 * clicks, matches that button and nothing else on the page; and no password notice is on the page under
 * it. The tap carries DO_IT_LATER_BLOCKERS, so
 * the host refuses it if any other dialog shows by then. This popup while its window is not shown
 * (closing, or still opening) is waited on. Null when no dialog shows; anything else stops the read.
 * Whether the popup is a security prompt was judged before (classify), on its text.
 */
function realDoItLater(page: ParsedPage): Action | Stage | null {
  const doc = page.doc;
  const dialogs = visibleDialogs(doc);
  if (dialogs.length === 0) return null;
  // Its callers already ask for the real app; checked again here, so this can never tap anywhere else.
  if (!realApp(doc) || urlStateOf(page.url) !== 'post_login') return { type: 'blocked', reason: 'unknown_page' };
  // ng-bootstrap marks a popup's window .show once it has drawn and takes that off while it closes:
  // this popup in that state is waited on (any other dialog stops the read, below).
  if (dialogs.every((d) => !!d.closest('ngb-modal-window:not(.show)') && !!d.querySelector(`${TWO_STEP.first}, ${TWO_STEP.later}`))) {
    return { type: 'waitFor', condition: { kind: 'selector', selector: 'html:not(:has(ngb-modal-window:not(.show)))' }, timeoutMs: LOADER_WAIT_MS, label: 'HDFC popup' };
  }
  if (dialogs.length !== 1) return { type: 'blocked', reason: 'unknown_page' };
  // Any other dialog drawn on the page, also one HDFC's app marked aria-hidden under the popup (a popup
  // opened before it, a prompt in the page): stop, nothing tapped; a security prompt when it reads as one.
  const popup = dialogs[0];
  const others = Array.from(doc.querySelectorAll(`${SEL.dialog}, ngb-modal-window`)).filter(
    (d) => !popup.contains(d) && !d.contains(popup) && isRendered(d) && !isHiddenShell(d) && !d.closest(`.d-none, ${NETWORK_BANNER}`),
  );
  if (others.some((d) => DIALOG_SECURITY_TEXT.test(text(d)) || !!d.querySelector(SEL.resetPassword))) return { type: 'blocked', reason: 'security_prompt' };
  if (others.length > 0) return { type: 'blocked', reason: 'unknown_page' };
  const named = Array.from(popup.querySelectorAll(BUTTON_ROLE)).filter((b) => shownOnPage(b) && namesOf(b).some((n) => DO_IT_LATER.test(n)));
  const button = named.length === 1 ? named[0] : null;
  if (!button || !namesOf(button).every((n) => DO_IT_LATER.test(n))) return { type: 'blocked', reason: 'unknown_page' };
  const targets = Array.from(doc.querySelectorAll(REAL_DO_IT_LATER));
  if (targets.length !== 1 || targets[0] !== button) return { type: 'blocked', reason: 'unknown_page' };
  // A password notice on the page under the popup: HDFC's app marks everything under a popup
  // aria-hidden, so classify (which reads only what shows) does not see it. Stop, nothing tapped.
  const under = Array.from(doc.querySelectorAll('[role="alert"], h1, h2, h3, legend')).filter(
    (el) => !popup.contains(el) && !el.closest('[hidden], [style*="display: none"], [style*="display:none"], .d-none'),
  );
  if (under.some((el) => PAGE_SECURITY_TEXT.test(text(el)))) return { type: 'blocked', reason: 'security_prompt' };
  return { type: 'click', selector: REAL_DO_IT_LATER, label: 'Do It Later', blockers: DO_IT_LATER_BLOCKERS };
}

/**
 * A dialog on a logged-in page. HDFC's real app: realDoItLater. The synthetic pages: only their
 * guessed Do It Later button is ever tapped, when every showing dialog holds that one button; any
 * other dialog stops the read untouched.
 */
function dialogStep(page: ParsedPage): Action | Stage | null {
  const doc = page.doc;
  if (realApp(doc)) return realDoItLater(page);
  const dialogs = visibleDialogs(doc);
  if (dialogs.length === 0) return null;
  const buttons = Array.from(doc.querySelectorAll(SEL.doItLater));
  const button = buttons.length === 1 ? buttons[0] : null;
  if (button && isActionable(button) && /^do it later$/i.test(text(button)) && dialogs.every((d) => d.contains(button))) {
    return { type: 'click', selector: SEL.doItLater, label: 'Do It Later' };
  }
  return { type: 'blocked', reason: 'unknown_page' };
}

/**
 * The real app's navigation links can be tapped: always on desktop; on a phone once its sidebar is
 * open. Otherwise the sidebar toggle, when it is there (else null).
 */
function realNav(doc: Document): 'open' | Action | null {
  if (doc.querySelector(REAL.navOpen)) return 'open';
  if (shown(doc, REAL.sidebarToggle)) return { type: 'click', selector: REAL.sidebarToggle, label: 'Menu' };
  return null;
}

function towardAccounts(doc: Document): Action | Stage {
  if (realApp(doc)) {
    // The header's Accounts link (/retail-app/my-accounts): every account, with no filter (the
    // dashboard card's arrow opens the list filtered to one kind).
    const nav = realNav(doc);
    if (nav === 'open' && shown(doc, REAL.accountsLink, /^accounts$/i)) return { type: 'click', selector: REAL.accountsLink, label: 'Accounts' };
    if (nav && nav !== 'open') return nav;
    return { type: 'blocked', reason: 'unknown_page' };
  }
  if (shown(doc, SEL.accountsLink, /^accounts$/i)) return { type: 'click', selector: SEL.accountsLink, label: 'Accounts' };
  return { type: 'blocked', reason: 'unknown_page' };
}

/** The real app: Fixed Deposit in the FD/RD menu when it is open; else FD/RD; else the sidebar. */
function towardRealFds(doc: Document): Action | Stage {
  const nav = realNav(doc);
  if (nav && nav !== 'open') return nav;
  if (nav !== 'open') return { type: 'blocked', reason: 'unknown_page' };
  // Whichever copy of the menu the page holds (the layout class and the menu copy are separate).
  const desktop = !!doc.querySelector(REAL.fdRdDesktop) || (!doc.querySelector(REAL.fdRdMobile) && layoutOf(doc) === 'desktop');
  const toggle = desktop ? REAL.fdRdDesktop : REAL.fdRdMobile;
  const link = desktop ? REAL.fixedDepositDesktop : REAL.fixedDepositMobile;
  const menuOpen = doc.querySelector(toggle)?.getAttribute('aria-expanded') === 'true';
  if (menuOpen && shown(doc, link, /^fixed deposits?$/i)) return { type: 'click', selector: link, label: 'Fixed Deposit' };
  if (!menuOpen && shown(doc, toggle, /^fd\s*\/\s*rd$/i)) return { type: 'click', selector: toggle, label: 'FD/RD' };
  return { type: 'blocked', reason: 'unknown_page' };
}

/** Fixed Deposit when the FD/RD menu is open; else FD/RD; else (mobile) the menu that holds it. */
function towardFds(doc: Document): Action | Stage {
  if (realApp(doc)) return towardRealFds(doc);
  if (shown(doc, SEL.fixedDeposit, /^fixed deposits?$/i)) return { type: 'click', selector: SEL.fixedDeposit, label: 'Fixed Deposit' };
  if (shown(doc, SEL.fdRd, /^fd\s*\/\s*rd$/i)) return { type: 'click', selector: SEL.fdRd, label: 'FD/RD' };
  if (shown(doc, SEL.mobileMenu)) return { type: 'click', selector: SEL.mobileMenu, label: 'Menu' };
  return { type: 'blocked', reason: 'unknown_page' };
}

function waitFor(selector: string, label: string): Action {
  const condition: WaitCondition = { kind: 'selector', selector };
  return { type: 'waitFor', condition, timeoutMs: LIST_WAIT_MS, label };
}

function fdLoading(doc: Document): boolean {
  const overview = doc.querySelector(SEL.fdOverview);
  if (!overview) return false;
  if (overview.getAttribute('aria-busy') === 'true') return true;
  return loadingShown(overview);
}

/** HDFC.py's rule for one FD card: the last amount before "Matures on <date>". */
const FD_TEXT = /\u20b9\s*([\d,]+(?:\.\d+)?)[^\u20b9]*?Matures on (\d{1,2} [A-Za-z]{3} \d{4})/g;

/** Each card as an FD, or an unreadable one (NaN / '') so the engine fails the step. */
function readFdCards(doc: Document): FdRead[] {
  return Array.from(doc.querySelectorAll(`${SEL.fdOverview} ${SEL.fdCard}`)).map((card) => {
    const t = text(card);
    const matches = Array.from(t.matchAll(FD_TEXT));
    // A card with a second amount (a maturity amount, say) is not guessed at: which is the principal?
    if (matches.length !== 1 || (t.match(/\u20b9/g) ?? []).length !== 1) return { principal: NaN, maturityDate: '' };
    return { principal: parseAmount(matches[0][1]), maturityDate: parseDate(matches[0][2]) };
  });
}

/**
 * The real app's Fixed Deposits list (bb-deposit-list-widget): one row per FD, each starting at the
 * FD's own masked number. Desktop and phone lay a row out differently (desktop: principal, "@ rate on
 * <start>", maturity amount, "Matures on <date>"; phone: the same with "Principal Amount" and
 * "Maturity Amount" labels), so a row is read as the page text from its number to the next one: the
 * first amount is the principal, and "Matures on <date>" the maturity. A row with no amount, or
 * other than exactly one maturity date, is unreadable. Null while the list is not there.
 *
 * The text is taken in document order from the list onwards, up to its pager or note: the desktop
 * row nests a button in a button, so the page as the app receives it (serialized and parsed again)
 * moves later rows out of the list element (seen on a saved 9-FD list).
 */
function realFdRows(doc: Document): FdRead[] | null {
  const list = doc.querySelector(REAL.fdList);
  if (!list) return null;
  const segments: string[] = [];
  const end = (el: Element) => el !== list && el.matches('bb-pagination-ui, ngb-pagination, bb-aem-notes, bb-common-dicgc-banner, bb-deposit-list-widget, footer');
  const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, 1 | 4); // elements and text, in document order
  walker.currentNode = list;
  for (let n: Node | null = list; n; n = walker.nextNode()) {
    if (n.nodeType === 1) {
      if (end(n as Element)) break;
      if ((n as Element).matches('bb-common-mask-account-number')) segments.push('');
    } else if (n.nodeType === 3 && segments.length > 0) segments[segments.length - 1] += ` ${n.textContent ?? ''}`;
  }
  return segments.map((raw) => {
    const t = raw.replace(/\s+/g, ' ');
    // The amount's parts are separate elements (symbol, integer, ".", decimals): spaces between them.
    const amount = /\u20b9\s*([\d,]+)(?:\s*\.\s*(\d{1,2}))?/.exec(t);
    const dates = Array.from(t.matchAll(/Matures on (\d{1,2} [A-Za-z]{3} \d{4})/g));
    if (!amount || dates.length !== 1) return { principal: NaN, maturityDate: '' };
    return { principal: parseAmount(amount[2] ? `${amount[1]}.${amount[2]}` : amount[1]), maturityDate: parseDate(dates[0][1]) };
  });
}

/**
 * The Fixed Deposits tab of a login with no FDs, positively: HDFC drew its page (the "Book a new
 * Deposit" tile) and no list, and its loader has finished ("Loading complete", no overlay). HDFC's
 * public code: the tab shows the app loader in ngOnInit (before its page is drawn), keeps it up
 * through the deposit summary and the list request, and hides it once the list request ends, by when
 * a login with FDs has its list drawn. A failed request draws HDFC's error state (fdError), except the
 * list request, which fails silently; its summary card (fdSummary) is drawn before it, so the card's
 * presence tells that case apart. So a finished loader with no list, no error and no summary card
 * means none. The tile alone is not enough: it shows
 * while the summary is still loading too (seen live). Only on the tab's own address.
 */
function realFdEmpty(page: ParsedPage): boolean {
  const doc = page.doc;
  if (!realApp(doc) || doc.querySelector(REAL.fdList) || doc.querySelector(REAL.fdError) || doc.querySelector(REAL.fdSummary)) return false;
  let path = '';
  try {
    path = new URL(page.url).pathname.replace(/\/+$/, '');
  } catch {
    return false;
  }
  if (path !== '/retail-app/deposits/fixed-deposits') return false;
  const tile = doc.querySelector(REAL.fdBookTile);
  const loaders = Array.from(doc.querySelectorAll(REAL.loader));
  if (!tile || loaders.length !== 1 || doc.querySelector(REAL.loaderOverlay)) return false;
  const status = loaders[0].querySelector('output');
  return !!status && text(status) === 'Loading complete';
}

/**
 * The real list's own count: "Fixed Deposits (N)" in its heading. A list showing fewer rows than
 * that (still loading, or paged) is not read: a part of the FDs is never saved as all of them.
 */
function realFdCount(doc: Document): number | null {
  for (const el of Array.from(doc.querySelectorAll(`${REAL.fdList} ${REAL.fdTitle}`))) {
    const m = /^fixed deposits \((\d{1,3})\)$/i.exec(text(el));
    if (m) return Number(m[1]);
  }
  return null;
}

/**
 * A paged list's place: "Showing <from> - <to> of <total> Deposits", the one such line in the list.
 * Null when the list shows no such line (all its FDs on one page); 'unreadable' for two lines, or
 * a pager with no line.
 */
function realFdPosition(doc: Document): FdPagePosition | null | 'unreadable' {
  const list = doc.querySelector(REAL.fdList);
  if (!list) return null;
  // After the list in document order (see realFdRows: the reparsed page can move them out of it).
  const after = (el: Element) => el === list || !!(list.compareDocumentPosition(el) & 4) || list.contains(el);
  const lines = Array.from(doc.querySelectorAll('div, span'))
    .filter(after)
    .filter((el) => el.children.length === 0)
    .map((el) => /^Showing (\d{1,3}) - (\d{1,3}) of (\d{1,3}) Deposits$/i.exec(text(el)))
    .filter((m): m is RegExpExecArray => !!m);
  if (lines.length === 0) return doc.querySelector(REAL.fdPager) ? 'unreadable' : null;
  if (lines.length > 1) return 'unreadable';
  return { from: Number(lines[0][1]), to: Number(lines[0][2]), total: Number(lines[0][3]) };
}

/** How many rows this page of the list should show: its pager's range, or the list's whole count. */
function realFdExpected(doc: Document): number | null {
  const count = realFdCount(doc);
  const pos = realFdPosition(doc);
  if (count === null || pos === 'unreadable') return null;
  if (!pos) return count;
  if (pos.total !== count || pos.from < 1 || pos.to < pos.from || pos.to > pos.total) return null;
  return pos.to - pos.from + 1;
}

function realFdReadable(doc: Document): boolean {
  const rows = realFdRows(doc);
  const expected = realFdExpected(doc);
  if (!rows || expected === null || expected === 0 || rows.length !== expected) return false;
  return rows.every((f) => Number.isFinite(f.principal) && f.principal >= 0 && f.maturityDate !== '');
}

/** The FD page can be read: not loading, and either readable FD cards or the bank's own "no deposits" line. */
function fdReadable(page: ParsedPage): boolean {
  const doc = page.doc;
  if (realApp(doc)) return realFdReadable(doc) || realFdEmpty(page);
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
    // "****1234" (HDFC.py's) or "**** **** **12 34" (the real app: the last four split by a space).
    const m = /^\*{2,}[*\s]*(\d{2})\s?(\d{2})$/.exec(text(span));
    if (m) return m[1] + m[2];
  }
  return '';
}

/**
 * The whole amount the balance's container shows (currency, sign, rupees and paise together), so a
 * minus sign or paise outside .integer are not dropped. Anything else in it makes the balance NaN.
 */
function balanceOf(tile: Element): number {
  const integer = tile.querySelector(SEL.integer);
  if (!integer || !integer.parentElement) return NaN;
  return parseAmount((integer.parentElement.textContent ?? '').replace(/\s+/g, ''));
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
  // Keycloak's required action for a password is the bank's reset prompt (guess: live-check item).
  // Another required action (terms, profile) is a sign-in page the person handles; the app clicks
  // nothing on it.
  const action = (u.searchParams.get('execution') ?? u.searchParams.get('kc_action') ?? '').toUpperCase();
  if (p.startsWith('/auth/realms/retail/') && /PASS|PWD|CREDENTIAL/.test(action)) return 'security_prompt';
  // Only the sign-in pages themselves: Keycloak's account console and the like are not proof of one.
  if (/^\/auth\/realms\/retail\/(protocol\/openid-connect|login-actions)\//.test(p)) return 'pre_login';
  // /retail-app/ itself only hands over to sign-in or, with a session open, to the app: neither yet.
  if (p === '/retail-app' || p === '/retail-app/') return 'unknown';
  // Where sign-in hands over to the app: not logged in yet, so the engine keeps waiting.
  if (/^\/retail-app\/select-context\/?$/.test(p)) return 'unknown';
  // Only the logged-in pages the reads use; a logout, error or other app route is not proof of a login.
  if (/^\/retail-app\/(dashboard|accounts|my-accounts|deposits)(\/|$)/.test(p)) return 'post_login';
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
  // The owner chose to allow all three modes. HDFC flagged a script login with its reset-password
  // modal: the security prompt caps the login back to user_types, and Settings says to use the
  // faster modes only after the HDFC test in the Android app showed no such prompt.
  maxLoginMode: 'auto',
  // One Login tap per login step in auto: a login page that would need a second tap ends the step.
  maxLoginSubmits: 1,
  blockers: BLOCKERS,
  // The OTP-method, Proceed Here and select-context pages have nothing to fill: wait there.
  waitsOnLoginSteps: true,
  // HDFC's FD page names no account; the engine gives the FDs to the one account marked as having them.
  fdsUnlinked: true,
  // The real app's list shows 5 FDs per page.
  fdPages: {
    position(page: ParsedPage): FdPagePosition | null {
      if (!realApp(page.doc)) return null;
      const pos = realFdPosition(page.doc);
      // An unreadable pager reads as a page out of place: the engine stops (layout_changed).
      return pos === 'unreadable' ? { from: 0, to: 0, total: 0 } : pos;
    },
    next(page: ParsedPage): Action | null {
      if (!realApp(page.doc)) return null;
      const sel = REAL.fdNextPage;
      const links = Array.from(page.doc.querySelectorAll(sel));
      return links.length === 1 && isActionable(links[0]) ? { type: 'click', selector: sel, label: 'Next page' } : null;
    },
  },
  // HDFC's own lock count is not known from the synthetic pages. 3, as PNB: the engine keeps the
  // password submits since HDFC last accepted the password at 2 across runs, and a login HDFC
  // refused or locked is not run again until the person clears it (attempts.ts).
  loginAttemptLimit: 3,

  classify(page: ParsedPage): Classification {
    const view = classifyView(page);
    const notice = noticeOf(page.doc, view);
    // HDFC draws a verification step only after its server accepted the password.
    const accepted = view !== 'security_prompt' && mfaStep(page.doc) !== null;
    return { view, layout: layoutOf(page.doc), ...(notice ? { notice } : {}), ...(accepted ? { passwordAccepted: true } : {}) };
  },

  urlState: urlStateOf,

  next(goal: Goal, page: ParsedPage, c: Classification): Action | Stage {
    const doc = page.doc;
    if (c.view === 'security_prompt') return { type: 'blocked', reason: 'security_prompt' };
    if (c.notice === 'locked') return { type: 'blocked', reason: 'locked' };
    switch (c.view) {
      case 'unknown':
        // A logged-in page still drawing itself (a single-page app shell with a spinner): wait, bounded.
        if (urlStateOf(page.url) === 'post_login' && loadingShown(doc)) return waitFor(SEL.mainNav, 'the page');
        // The real app between two pages (its router has the new address, the page is not drawn
        // yet): wait for a page this adapter knows, bounded; the engine reads again after each wait.
        if (urlStateOf(page.url) === 'post_login' && realApp(doc)) {
          // HDFC's two-step-verification popup can come up before the page under it is drawn: its
          // Do It Later is tapped there too (any goal: the address is already a logged-in page).
          const popup = realDoItLater(page);
          if (popup) return popup;
          return waitFor(REAL_PAGES, 'HDFC page');
        }
        return { type: 'blocked', reason: 'unknown_page' };
      case 'otp':
        return { type: 'needs_user', kind: 'otp' };
      case 'login': {
        // The in-between sign-in taps are the app's in autofill and auto; in user_types (or with
        // no mode given) they are the person's.
        if (goal.kind === 'login' && (goal.mode === 'autofill' || goal.mode === 'auto')) {
          // HDFC is answering a submit (its loader over the sign-in form): wait for the answer,
          // bounded, and read again; never fill or tap the form under it. (A refusal message
          // showing there is still read as one, before this: classify's notice.)
          if (hdfcBusy(doc)) return { type: 'waitFor', condition: { kind: 'selector', selector: SEL.loaderDone }, timeoutMs: LOADER_WAIT_MS, label: 'HDFC' };
          const tap = signInTap(doc, goal.tapped ?? []);
          if (tap) return tap;
          // Get OTP was tapped and HDFC has not answered yet (its handler encrypts the request
          // before it hides the step and shows its loader): wait for the answer, bounded, instead
          // of handing the page to the person.
          if (mfaStep(doc) === 'channel' && (goal.tapped ?? []).includes(SEL.mfaGetOtp)) {
            return { type: 'waitFor', condition: { kind: 'selector', selector: SEL.mfaAnswered }, timeoutMs: LOADER_WAIT_MS, label: 'HDFC' };
          }
        }
        return { type: 'needs_user', kind: 'login' };
      }
    }
    if (goal.kind === 'login') return { type: 'ready' };
    // A dialog on a logged-in page is handled before anything is read or clicked under it.
    const dialog = dialogStep(page);
    if (dialog) return dialog;
    if (goal.kind === 'balance') {
      if (c.view === 'accounts') {
        if (hdfcAdapter.extractAccounts(page).length > 0) return { type: 'ready' };
        // Tiles still loading: wait for them, bounded. No tiles and nothing loading: the page changed.
        return loadingShown(doc) ? waitFor(`${SEL.multiTile}, ${SEL.singleTile}`, 'Accounts') : { type: 'blocked', reason: 'unknown_page' };
      }
      return towardAccounts(doc);
    }
    if (c.view === 'fds') {
      if (realApp(doc)) {
        if (realFdReadable(doc) || realFdEmpty(page)) return { type: 'ready' };
        // The tab still asking for its deposits (no list, HDFC's loader showing): wait for the list or
        // the loader's end, bounded. No list, no loader and not the empty state: not a page to read.
        if (!doc.querySelector(REAL.fdList)) {
          if (doc.querySelector(REAL.fdError) || !doc.querySelector(REAL.loaderOverlay)) return { type: 'blocked', reason: 'unknown_page' };
          return waitFor(`${REAL.fdList}, ${REAL.loader}:not(:has(.app-loader))`, 'Fixed Deposits');
        }
        // Still drawing its rows (fewer than its heading counts, or no heading yet): wait, bounded.
        // The round cap ends a list that never matches its count as layout_changed.
        const rows = realFdRows(doc) ?? [];
        const expected = realFdExpected(doc);
        if (expected === null || rows.length < expected) return waitFor(`${REAL.fdList} bb-common-mask-account-number`, 'Fixed Deposits');
        return { type: 'blocked', reason: 'unknown_page' };
      }
      if (fdLoading(doc)) return waitFor(`${SEL.fdOverview}[aria-busy="false"]`, 'Fixed Deposits');
      return fdReadable(page) ? { type: 'ready' } : { type: 'blocked', reason: 'unknown_page' };
    }
    return towardFds(doc);
  },

  // An unrecognized page or dialog might be a security warning this adapter failed to name;
  // navigating away from it would be acting on it, so a read stops there instead.
  recoverUrl(): string | null {
    return null;
  },

  loginForm(page: ParsedPage, c: Classification): LoginForm | null {
    const doc = page.doc;
    // HDFC's OTP step over the form: the fields under it were filled and submitted already.
    // HDFC busy answering a submit: the form under its loader is not one to fill or judge.
    if (c.view !== 'login' || mfaStep(doc) !== null || hdfcBusy(doc)) return null;
    const form: LoginForm = { submit: SEL.loginButton };
    if (doc.querySelector(SEL.username)) form.username = SEL.username;
    if (doc.querySelector(SEL.password)) form.password = SEL.password;
    // The real page's two-step sign-in: the password is typed only once its step is open. The
    // engine's Customer ID fill gives the field the focus that opens it (no Login tap: that stays
    // the person's in autofill, and is the engine's one tap in auto, after the password).
    if (form.password && doc.querySelector(`${SEL.passwordSlide} ${SEL.password}`)) {
      form.passwordStep = { shown: `${SEL.passwordSlide}:not(.slide-collapsed) ${SEL.password}`, settleMs: PASSWORD_STEP_SETTLE_MS };
    }
    return form.username || form.password ? form : null;
  },

  otpForm(page: ParsedPage, c: Classification): CodeForm | null {
    if (c.view !== 'otp') return null;
    // The real page's OTP step in #bb-modal (HDFC's own handler takes a filled value, input event included).
    if (mfaStep(page.doc) === 'otp') return { input: SEL.mfaOtpInput, submit: SEL.mfaOtpSubmit };
    return { input: SEL.otpInput, submit: SEL.otpSubmit };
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
  // shows neither FDs nor the bank's own empty state gives an unreadable FD, never [].
  extractFds(page: ParsedPage, _account: AccountTarget): FdRead[] {
    void _account;
    if (!fdReadable(page)) return [{ principal: NaN, maturityDate: '' }];
    if (realApp(page.doc)) return realFdEmpty(page) ? [] : (realFdRows(page.doc) ?? [{ principal: NaN, maturityDate: '' }]);
    return readFdCards(page.doc);
  },

  // Only from a page this adapter knows: an unrecognized page might be a warning, and leaving it is acting on it.
  logout(page: ParsedPage, c: Classification): Action | null {
    if (c.view !== 'home' && c.view !== 'accounts' && c.view !== 'fds') return null;
    const doc = page.doc;
    const dialogs = visibleDialogs(doc);
    const confirm = shown(doc, SEL.logoutConfirm, /^log ?out$/i);
    // The confirmation is a dialog that is about logging out (its wording is a guess, so any).
    const asksToLogOut = (d: Element) => {
      const body = d.cloneNode(true) as Element;
      for (const b of Array.from(body.querySelectorAll('button, a'))) b.remove();
      return /log ?out|sign ?out/i.test(text(body));
    };
    if (confirm && dialogs.length === 1 && dialogs[0].contains(confirm) && asksToLogOut(dialogs[0])) {
      return { type: 'click', selector: SEL.logoutConfirm, label: 'Confirm logout' };
    }
    if (realApp(doc)) {
      // The header's logout icon (it has no text, only its aria-label), then HDFC's confirmation.
      const yes = shown(doc, REAL.logoutConfirm, /^log ?out$/i);
      if (yes && dialogs.length === 1 && dialogs[0].contains(yes) && asksToLogOut(dialogs[0])) {
        return { type: 'click', selector: REAL.logoutConfirm, label: 'Confirm logout' };
      }
      if (dialogs.length === 0 && shown(doc, REAL.logout)) return { type: 'click', selector: REAL.logout, label: 'Logout' };
      return null;
    }
    // Never under another dialog.
    if (dialogs.length === 0 && shown(doc, SEL.logout, /^log ?out$/i)) return { type: 'click', selector: SEL.logout, label: 'Logout' };
    return null;
  },
};
