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

/**
 * Persists one account as soon as its reads finish, so a later failure
 * cannot lose it. Backed later by the upsert_daily_snapshot RPC.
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
