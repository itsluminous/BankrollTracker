import type { CapturedImage, FdRead } from './types';

export interface PromptRequest {
  runId: string;
  stepId: string;
  bankLoginId: string;
  kind: 'otp' | 'captcha';
  /** 1-based. */
  attempt: number;
  maxAttempts: number;
  /** ms since epoch; the whole window, shared by every attempt in it. */
  deadline: number;
  /** The bank's CAPTCHA image, cropped from the page. */
  image?: CapturedImage;
}

/**
 * Gets an OTP or CAPTCHA answer from the user. The UI resolves it from the
 * in-app input, and on Android also from the SMS User Consent sheet: both
 * sources feed the same promise, so either can answer at any time. It must
 * reject when `signal` aborts (timeout, page moved on, cancel) and close the
 * prompt.
 */
export interface UserPrompter {
  request(req: PromptRequest, signal: AbortSignal): Promise<string>;
}

export interface AccountSave {
  runId: string;
  bankLoginId: string;
  accountId: string;
  /** Omitted when this run did not read it; the stored value must stay untouched. */
  balance?: number;
  /** Omitted when this run did not read them; replaces that account's FDs when present. */
  fds?: FdRead[];
}

/** Why a sink did not save, as stored on the account's steps (refresh.error.<code>). */
export const SAVE_ERROR_CODES = [
  /** No answer, or an error without a known cause: the save may or may not have landed. */
  'save_failed',
  /** No stored account has this bank and the account's last 4 digits. */
  'save_no_match',
  /** More than one stored account matches, even with the holder name. */
  'save_ambiguous',
  /** A stored account of this bank ends in these digits, but under another holder name. */
  'save_holder_differs',
  /** The database refused the save (or the run or account is not the caller's); nothing was written. */
  'save_refused',
] as const;
export type SaveErrorCode = (typeof SAVE_ERROR_CODES)[number];

/**
 * A sink's refusal with a reason the engine stores on the account's steps.
 * It carries a code only, never the database's message, so no account number
 * or other detail reaches refresh_steps. Any other error is stored as save_failed.
 */
export class SaveError extends Error {
  constructor(readonly code: SaveErrorCode) {
    if (!(SAVE_ERROR_CODES as readonly string[]).includes(code)) throw new TypeError(`not a save error code: ${String(code)}`);
    super(code);
    this.name = 'SaveError';
  }
}

/**
 * Persists one account as soon as its reads finish, so a later failure
 * cannot lose it. In the app it is SupabaseResultSink (upsert_daily_snapshot).
 * Throw SaveError to say why a save failed.
 */
export interface ResultSink {
  saveAccount(save: AccountSave, signal?: AbortSignal): Promise<void>;
}

export class MemoryResultSink implements ResultSink {
  readonly saves: AccountSave[] = [];
  async saveAccount(save: AccountSave): Promise<void> {
    this.saves.push(structuredCloneSafe(save));
  }
}

function structuredCloneSafe(save: AccountSave): AccountSave {
  return { ...save, fds: save.fds?.map((f) => ({ ...f })) };
}
