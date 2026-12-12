import type { LoginBlock } from './attempts';
import type { AccountKind, CapturedImage, ErrorCode, LoginMode, PageNotice, RunMode, RunStatus, StepKind, StepStatus, View } from './types';

/**
 * Event contract for the Refresh dialog (Option 1 with Option 3's stepper,
 * retry choice and end summary). The UI renders from these alone. No event
 * carries a credential, OTP, CAPTCHA answer, page HTML, full URL or full
 * account number; URLs are reduced to their origin and accounts to last 4.
 */

export interface StepView {
  id: string;
  order: number;
  kind: StepKind;
  status: StepStatus;
  errorCode: ErrorCode | null;
  bankLoginId: string;
  /** From Settings, for example "HDFC - Ravi". */
  bankLabel: string;
  accountId: string | null;
  accountLast4: string | null;
  accountKind: AccountKind | null;
  retryOf: string | null;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface AccountResult {
  accountId: string;
  bankLoginId: string;
  bankLabel: string;
  last4: string;
  kind: AccountKind;
  /** Read in this run; null when not read (the stored value is kept). */
  balance: number | null;
  fdCount: number | null;
  fdTotal: number | null;
  saved: boolean;
}

export interface RunSummary {
  runId: string;
  recordDate: string;
  mode: RunMode;
  parentRunId: string | null;
  status: RunStatus;
  startedAt: number;
  finishedAt: number;
  steps: StepView[];
  accounts: AccountResult[];
  counts: { total: number; done: number; failed: number; skipped: number };
  /** Steps a later "Retry failed only" would run again (every step not done). */
  retryableStepIds: string[];
  /**
   * Logins whose password the next run, retry or full, will not submit: the bank refused them, or
   * the app used the tries it allows itself on a bank that locks after a few (attempts.ts).
   */
  blockedLogins: LoginBlock[];
}

export type NeedsUserKind = 'login' | 'otp' | 'captcha';

export type RefreshEvent =
  | { type: 'run_started'; at: number; runId: string; recordDate: string; mode: RunMode; parentRunId: string | null; steps: StepView[] }
  | { type: 'step_changed'; at: number; runId: string; step: StepView }
  /** The bank page shown to the user. The engine shows it at run start and never hides it. */
  | { type: 'bank_page'; at: number; runId: string; visible: boolean; origin: string | null }
  | { type: 'login_mode'; at: number; runId: string; stepId: string; bankLoginId: string; requested: LoginMode; used: LoginMode }
  | {
      type: 'needs_user';
      at: number;
      runId: string;
      stepId: string;
      bankLoginId: string;
      /** login: type and tap on the bank page. otp/captcha: answer in the app or on the bank page. */
      kind: NeedsUserKind;
      /** Whether the app prompt is open (false: act on the bank page only). */
      inApp: boolean;
      attempt: number;
      maxAttempts: number;
      /** ms since epoch; drive the countdown from this. */
      deadline: number;
      image?: CapturedImage;
      /**
       * On the bank page only (inApp false): once this is typed there, the app types the rest of the
       * form and taps the bank's button itself, so the person must not tap it (PNB's CAPTCHA when its
       * picture could not be copied into the app).
       */
      appFinishes?: boolean;
    }
  | { type: 'needs_user_cleared'; at: number; runId: string; stepId: string; outcome: 'answered' | 'page_moved_on' | 'timeout' | 'skipped' | 'cancelled' }
  /**
   * The bank page is locked to the person (true) while the app types a login, CAPTCHA or OTP and
   * waits for the bank to answer its submit, and given back (false) after. Carries no value.
   */
  | { type: 'page_lock'; at: number; runId: string; stepId: string; locked: boolean }
  /** A plain description of what automation just did, for the silent observer view. Never carries a value. */
  | { type: 'action'; at: number; runId: string; stepId: string; description: string }
  | { type: 'login_mode_lowered'; at: number; runId: string; bankLoginId: string; to: LoginMode; raiseBlockedUntil: number }
  | { type: 'account_saved'; at: number; runId: string; accountId: string; last4: string; balance?: number; fdCount?: number }
  | { type: 'run_finished'; at: number; runId: string; summary: RunSummary }
  /**
   * Diagnostics, for the refresh log (src/lib/diagnostics). Value-free: a page is only its origin
   * and path under the path rule (page-path.ts), never the query, title or content.
   * `page` is null while the page is still loading (the host refused to read it).
   */
  | { type: 'diag_page'; at: number; runId: string; stepId: string; page: string | null; view: View | null; notice: PageNotice | null; loading: boolean }
  /**
   * A wait the engine started (phase start) and how it ended (phase end, `met`). `selector` is the
   * adapter's own code constant for selector and filled waits, null for idle and url waits.
   */
  | {
      type: 'diag_wait';
      at: number;
      runId: string;
      stepId: string;
      waitId: number;
      phase: 'start' | 'end';
      kind: 'idle' | 'url' | 'selector' | 'filled';
      selector: string | null;
      timeoutMs: number;
      met?: boolean;
    }
  /** The fixed code of a host rejection that ended a step (for example NOT_FOUND), never its message. */
  | { type: 'diag_native'; at: number; runId: string; stepId: string; code: string };

export type RefreshEventListener = (event: RefreshEvent) => void;
