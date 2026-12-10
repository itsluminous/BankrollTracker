/**
 * Shared types for the in-app bank refresh engine.
 *
 * Nothing in this module holds a secret. Credentials travel only as
 * SecretRef handles (see secrets.ts); an OTP or CAPTCHA answer lives only in
 * the engine's per-step context (to refuse submitting the same value twice)
 * and is dropped when the step ends.
 */

/** Which kind of bank page the host is showing. */
export type View =
  | 'login'
  | 'otp'
  | 'captcha'
  | 'home'
  | 'accounts'
  | 'fds'
  /** One FD's own page, for banks that show its maturity date only there (PNB). Not in VIEWS: opt in per adapter. */
  | 'fd_detail'
  | 'security_prompt'
  | 'unknown';

export const VIEWS: readonly View[] = [
  'login',
  'otp',
  'captcha',
  'home',
  'accounts',
  'fds',
  'security_prompt',
  'unknown',
];

/** The bank serves a different page layout to phones and desktops. */
export type Layout = 'mobile' | 'desktop';

/** Extra signal an adapter can read off a page, such as an error banner. */
/** `code_resent`: the bank sent a new OTP or CAPTCHA at the user's request; it is not a submission. */
export type PageNotice = 'wrong_otp' | 'wrong_captcha' | 'bad_credentials' | 'locked' | 'code_resent';

export interface Classification {
  view: View;
  layout: Layout;
  notice?: PageNotice;
  /**
   * The page proves the bank accepted the password (a bank that draws its next sign-in step only
   * then, such as HDFC's verification step over its sign-in form). The engine then resets the
   * login's refused-submit count, as it does when the OTP page or a logged-in page shows.
   */
  passwordAccepted?: boolean;
}

/** What the host returns for the focused bank window. */
export interface PageSnapshot {
  windowId: string;
  /**
   * Changes every time the window loads a new document. The engine uses it to
   * tell that the user submitted something on the bank page, and passes it back
   * on fill and click so the host refuses to act on a different page.
   */
  loadId: string;
  /** Count of navigations started in this window, so one started after this snapshot is noticed. */
  navSeq: number;
  url: string;
  title: string;
  /** Serialized DOM. Parsed inertly; never stored, logged or sent anywhere. */
  html: string;
}

/** Read natively by the host (no script injected), so it is safe before login. */
export interface WindowInfo {
  id: string;
  url: string;
  title: string;
  /** Same as PageSnapshot.loadId, tracked natively from page-load callbacks. */
  loadId: string;
  navSeq: number;
  focused: boolean;
  /**
   * Set when the host refused a redirect of this window to one of the adapter's maintenance pages
   * (BankAdapter.maintenancePages): the bank's site is down. Absent otherwise. Never the URL itself.
   */
  maintenance?: boolean;
}

export interface CapturedImage {
  mime: 'image/png' | 'image/jpeg';
  base64: string;
  width?: number;
  height?: number;
}

/** A step is one unit of work that can fail and be retried on its own. */
export type StepKind = 'login' | 'balance' | 'fds';

export type StepStatus = 'pending' | 'running' | 'needs_user' | 'done' | 'failed' | 'skipped';

export const ERROR_CODES = [
  'otp_timeout',
  'otp_wrong',
  'captcha_timeout',
  'captcha_wrong',
  'login_timeout',
  'login_rejected',
  'security_prompt',
  'locked',
  'session_lost',
  'layout_changed',
  'unexpected_origin',
  'account_not_found',
  /** The bank's FDs name no account, and more than one account of the login is marked as having FDs. */
  'fd_owner_ambiguous',
  /** The login page showed a logged-in page before anyone logged in: a bank session was still open. */
  'session_open',
  'login_failed',
  /**
   * Not run: the bank refused this login before (or the app used the password tries it allows
   * itself on a bank that locks after a few), so the password is not submitted again until the user clears it.
   */
  'login_blocked',
  'save_failed',
  /** See SAVE_ERROR_CODES (prompter.ts): no stored account matches, more than one does, or the database refused. */
  'save_no_match',
  'save_ambiguous',
  'save_holder_differs',
  'save_refused',
  /** The vault was locked when the login needed its saved username or password; nothing was filled. */
  'vault_locked',
  /** The saved username or password could not be decrypted (damaged or changed row, other key); nothing was filled. */
  'credentials_unreadable',
  'host_error',
  /**
   * The bank page showed a dialog (alert, confirm or prompt) the app does not accept by itself. It
   * was left to the person, and the login's remaining steps are skipped: nothing more is read there.
   */
  'page_dialog',
  /**
   * The bank's page was still loading after the step's bound (EngineOptions.pageLoadMs). Nothing was
   * typed on that page, but the step may have submitted earlier (the attempt ledger counts it as any failure).
   */
  'page_not_loaded',
  /**
   * The bank's server sent its page to the bank's own maintenance page (BankAdapter.maintenancePages),
   * which the app does not load: the bank's site is down. Recorded only before any password went in
   * (the engine records a step that had filled one as layout_changed), so it never counts as a try.
   */
  'bank_maintenance',
  'no_adapter',
  'user_skipped',
  'cancelled',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/**
 * How much of the bank login the app may do.
 * - user_types: the user types and taps everything on the bank page; the app fills and clicks nothing until logged in.
 * - autofill: the app fills fields; the user taps every button until logged in.
 * - auto: the app fills and submits.
 */
export type LoginMode = 'user_types' | 'autofill' | 'auto';

export type RunMode = 'full' | 'retry_failed';

export type RunStatus = 'running' | 'done' | 'partial' | 'cancelled';

export type AccountKind = 'savings' | 'current';

/** One account the user configured in Settings. Only the last 4 digits are known here. */
export interface AccountTarget {
  id: string;
  kind: AccountKind;
  last4: string;
  hasFds: boolean;
}

/** One bank login from Settings. No credential is held here. */
export interface LoginTarget {
  id: string;
  /** Matches BankAdapter.bank. */
  bank: string;
  /** Display label, for example "HDFC - Ravi". Must not contain a username. */
  label: string;
  /** The mode the user chose in Settings; the engine may lower it (policy.ts). */
  loginMode: LoginMode;
  accounts: AccountTarget[];
}

export interface AccountRead {
  last4: string;
  kind: AccountKind | null;
  balance: number;
}

export interface FdRead {
  principal: number;
  /** ISO date, YYYY-MM-DD. */
  maturityDate: string;
  /** Last 4 digits of the account the FD is linked to, when the page shows it. */
  linkedLast4?: string;
}
