import type { AccountRead, AccountTarget, Classification, FdRead, Layout, LoginMode, View } from './types';
import type { WaitCondition } from './host';

/** A snapshot parsed inertly (DOMParser does not run scripts or load resources). */
export interface ParsedPage {
  url: string;
  title: string;
  doc: Document;
}

/** What the current step wants from the bank. */
export type Goal =
  /**
   * `mode` is the login mode the engine is using for this login, so a bank can
   * tap its in-between sign-in buttons ("Proceed Here", "Get OTP") only in
   * autofill. An adapter that does not need it ignores it.
   */
  | {
      kind: 'login';
      mode?: LoginMode;
      /**
       * Selectors the engine already clicked on the document now showing. A click whose effect the
       * snapshot cannot show (a radio's live checked state) is not asked for again.
       */
      tapped?: readonly string[];
    }
  | { kind: 'balance'; account: AccountTarget }
  | { kind: 'fds'; account: AccountTarget };

/**
 * Navigation the adapter may ask for, one per call: the engine performs it,
 * re-reads the page and asks again, so a modal that appears after an action is
 * seen before anything else happens. Adapters never fill fields: the engine
 * does every fill from the adapter's form descriptions, so adapters never see
 * a credential, OTP or CAPTCHA value. `label` is a short, fixed, value-free
 * description shown to the user ("Open Accounts"), never text from the page.
 */
export type Action =
  | {
      type: 'click';
      selector: string;
      label: string;
      /**
       * The blockers for this one click, in place of the adapter's `blockers` (same limits). Only for
       * a click INSIDE a dialog that `blockers` rightly refuse (HDFC's two-step-verification popup):
       * the same blockers with that dialog let through, so every other action stays refused while it
       * shows. An empty list is ignored and the adapter's own blockers apply. Like `blockers`, this is
       * the adapter's own code: the engine does not judge what the list lets through.
       */
      blockers?: readonly string[];
    }
  | { type: 'navigate'; url: string; label: string }
  | { type: 'waitFor'; condition: WaitCondition; timeoutMs: number; label: string };

/** Something other than a navigation, returned by `next`. */
export type Stage =
  /** This page has what the goal needs (for a login goal: we are logged in). */
  | { type: 'ready' }
  /** The page wants input only the user can give. */
  | { type: 'needs_user'; kind: 'login' | 'otp' | 'captcha' }
  /**
   * Stop this step; click nothing. `session_lost`: the bank says the session ended (the step fails
   * as session_lost and the login's remaining steps are skipped).
   */
  | { type: 'blocked'; reason: 'security_prompt' | 'locked' | 'unknown_page' | 'session_lost' };

/**
 * The credential fields on the login page now showing. A bank that spreads
 * its login over pages (PNB: User ID first, then password) returns only the
 * fields of the current page; at least one of username and password must be
 * present. The engine fills each field once per step, so a page whose fields
 * were already filled is taken as the bank refusing them.
 */
export interface LoginForm {
  username?: string;
  password?: string;
  submit: string;
  /**
   * Some banks put the CAPTCHA inside the login form. `length`: how many characters the CAPTCHA
   * always has. With it, when the picture cannot be copied into the app, the engine asks the person
   * to type the CAPTCHA on the bank page and waits until the field holds that many characters before
   * it types anything; without it, such a login stops (layout_changed).
   */
  captcha?: { input: string; image: string; length?: number };
  /**
   * A sign-in that draws the password only once its first step is done, on the same page (HDFC:
   * its page opens the password step when the Customer ID field gets focus, which the fill gives
   * it). `shown` matches on a snapshot only while the password step is open; `settleMs` lets the
   * page's opening animation end. The engine fills the fields before the password, waits
   * (bounded) for `shown`, waits `settleMs`, and only then counts and types the password, and
   * only if `shown` still matches on the page it types into. If the step never opens, the login
   * step ends as layout_changed with no password typed or counted and no submit tapped.
   */
  passwordStep?: { shown: string; settleMs: number };
}

export interface CodeForm {
  input: string;
  submit: string;
}

export interface CaptchaForm extends CodeForm {
  image: string;
}

/** `security_prompt`: the URL alone shows the bank's automation block (user_types reads nothing else). */
export type UrlState = 'pre_login' | 'post_login' | 'security_prompt' | 'unknown';

/**
 * Everything bank-specific lives in one adapter file. A page change at the
 * bank is fixed in that file and its fixtures. Every method is a pure function
 * of the parsed page, so each one is tested on saved pages.
 */
export interface BankAdapter {
  /** Stable id, matches LoginTarget.bank. */
  bank: string;
  displayName: string;
  /** Exact https origins the bank pages may load from. Anything else stops the step. */
  origins: readonly string[];
  loginUrl: string;
  /**
   * The bank's own "down for maintenance" pages, on a site outside `origins`, that its server
   * redirects a bank page to while the site is down (PNB's login URL did on 2026-12-10). Each is
   * an https URL; a page matches on its origin and path, not its query. The app never loads one:
   * the redirect is refused like any other site, and the step stops as bank_maintenance instead of
   * unexpected_origin, so the person is told the bank is down rather than that the app failed.
   */
  maintenancePages?: readonly string[];
  /** Layouts this adapter supports; the harness needs a fixture for every (view, layout). */
  layouts: readonly Layout[];
  /** Views this adapter recognizes; must include 'unknown'. */
  views: readonly View[];
  /** Per-layout override of `views`, for a site that has no such page in one layout. */
  viewsByLayout?: Partial<Record<Layout, readonly View[]>>;
  /** Highest login mode the engine may use for this bank. */
  maxLoginMode: LoginMode;
  /**
   * In auto, the most times the engine taps a login form's submit button in one login
   * step (HDFC: 1). A login page that would need another tap ends the step as
   * layout_changed (not a bank refusal) before anything is filled on it. No limit
   * when unset or not a whole number of at least 1.
   */
  maxLoginSubmits?: number;
  /**
   * CAPTCHA tries in one window, when the bank needs fewer than the engine's
   * default (a bank that may count a wrong CAPTCHA toward locking the login).
   */
  maxCaptchaAttempts?: number;
  /**
   * Refused password tries after which the bank locks the login (PNB warns of 3).
   * When set, the engine keeps the password submits made since the bank last
   * accepted the password below this number, counted across a run and all its
   * retries, and a login the bank refused (login_rejected, captcha_wrong,
   * locked) is not run again automatically until the user clears it (attempts.ts).
   * Assumes the bank shows its OTP page only after it accepted the password:
   * reaching it starts the count again.
   */
  loginAttemptLimit?: number;
  /**
   * Selectors that match the bank's security prompt. Sent with every action so
   * the host refuses to act if the prompt appeared after the engine's read and
   * is rendered (a match the page keeps hidden or without a box does not count).
   */
  blockers: readonly string[];

  classify(page: ParsedPage): Classification;
  /**
   * Reads only the URL, so the engine can tell when a login typed by the user
   * finished without injecting anything into the login page.
   */
  urlState(url: string): UrlState;
  next(goal: Goal, page: ParsedPage, c: Classification): Action | Stage;
  /**
   * A logged-in page to go back to when a read lands on a page the adapter
   * does not recognize (for example after an earlier read failed there).
   * The engine uses it at most once per step. Return null to have no recovery.
   */
  recoverUrl(layout: Layout): string | null;

  loginForm(page: ParsedPage, c: Classification): LoginForm | null;
  otpForm(page: ParsedPage, c: Classification): CodeForm | null;
  captchaForm(page: ParsedPage, c: Classification): CaptchaForm | null;

  extractAccounts(page: ParsedPage): AccountRead[];
  /** FDs on this page that belong to `account` (the adapter applies the bank's linking rules). */
  extractFds(page: ParsedPage, account: AccountTarget): FdRead[];
  /**
   * For a bank whose FD list lacks the maturity date (PNB): the engine lists
   * the FD rows on the page where `next` said ready for the fds goal, opens
   * each row's detail page, reads it, and comes back via `next`. When set,
   * `extractFds` is not used.
   */
  fdDetails?: FdDetailReader;
  /**
   * For a bank whose FD list shows a few FDs per page (HDFC: 5): the engine
   * reads the page where `next` said ready, then clicks `next` and reads again
   * until the pages add up to the list's total. Unused with `fdDetails`.
   */
  fdPages?: FdPager;
  /**
   * The bank's FDs name no account. The engine then gives them to the one
   * account of the login marked as having FDs, and fails the FD step as
   * `fd_owner_ambiguous` when more than one is marked, rather than guess.
   */
  fdsUnlinked?: boolean;
  /**
   * Best effort, after the login's reads: the next click that logs out (the
   * bank's Logout, then its confirmation), or null when there is nothing left
   * to click. The engine makes at most two such clicks, each guarded by
   * `blockers` like any other, never after a security prompt or a failed
   * login, and a logout that goes wrong never fails a read. Only clicks are
   * performed; any other action ends the logout.
   */
  logout?(page: ParsedPage, c: Classification): Action | null;
  /**
   * In autofill and auto, a login page with nothing to fill or tap (a bank's "continue here",
   * OTP-method or hand-over page) waits for the person instead of failing as layout_changed.
   * Off unless set, so a bank whose login page changed is told at once.
   */
  waitsOnLoginSteps?: boolean;
}

/** One FD row on a list page. `ref` is a short, value-free key for the row (an index), never page text. */
export interface FdRow {
  ref: string;
  principal: number;
  /** Last 4 digits of the deposit's own number, when the row shows it: tells equal-amount FDs apart. */
  last4?: string;
}

export interface FdDetail {
  /** ISO YYYY-MM-DD, or '' when unreadable. */
  maturityDate: string;
  /** The amount the detail page shows, to confirm the right row was opened. */
  principal?: number;
  /** Last 4 digits of the deposit's number on the detail page, to confirm the right row was opened. */
  last4?: string;
  /**
   * The deposit's own amount on the detail page, saved as the FD's principal in place of the row's
   * amount (PNB: the row shows a balance that can include credited interest). Never compared with the
   * row: `last4` confirms the row. When the reader returns it, it must be a readable amount.
   */
  depositAmount?: number;
}

/** Which FDs a page of a paged list shows: positions `from`..`to` (from 1) of `total`. */
export interface FdPagePosition {
  from: number;
  to: number;
  total: number;
}

export interface FdPager {
  /** This page's place in the list, or null when the list is not paged (all its FDs are on this page). */
  position(page: ParsedPage): FdPagePosition | null;
  /** The click to the list's next page, or null when there is none on this page. */
  next(page: ParsedPage): Action | null;
}

export interface FdDetailReader {
  list(page: ParsedPage, account: AccountTarget): FdRow[];
  /** The click that opens the row's detail page, or null if the row is not on this page. */
  open(page: ParsedPage, ref: string): Action | null;
  /** Reads a page the adapter classified as `fd_detail`. */
  read(page: ParsedPage): FdDetail;
}
