import type { BankAdapter } from './adapter';
import { STALE_RUN_MS } from './plan';
import { MAX_LEDGER_STEPS, MAX_REFUSED_SUBMITS, type LoginAttempts, type LoginPolicy, type RefreshRun, type RefreshStep, type RefreshStore } from './storage';
import type { ErrorCode, LoginTarget } from './types';

/**
 * Password submits for banks that lock a login after a few refused tries.
 *
 * A bank adapter declares the limit (`loginAttemptLimit`, PNB: 3). For such a
 * bank the engine never lets the password submits made since the bank last
 * accepted the password reach the limit: at most `limit - 1`, counted across
 * the original run and every retry, and kept in the login's policy so a later
 * day's run counts them too. A login the bank refused (`login_rejected`,
 * `captcha_wrong`, `locked`) is not run again automatically at all, by
 * "Retry failed only" or "Full refresh", until the user clears it with
 * `clearLoginBlock` ("I checked, try this login again").
 */

/** Login step outcomes that mean the bank refused the login. */
export const REFUSAL_CODES = ['login_rejected', 'captcha_wrong', 'locked'] as const;
export type RefusalCode = (typeof REFUSAL_CODES)[number];

/** Why a login is not tried again. `attempts_used`: the submits the app allows itself are used up. */
export type BlockCause = RefusalCode | 'attempts_used';

/** Login step outcomes that show the bank accepted the password (the next page was the OTP page). */
const ACCEPTED_CODES: readonly ErrorCode[] = ['otp_timeout', 'otp_wrong'];

/**
 * Login steps from runs stored under a date after the record date (another device's clock or
 * time zone ahead). They are in the history, so a refusal there counts and this device's own
 * settle point is found, but such a step never settles a count by itself (an accepted one in
 * attemptState), and clearLoginBlock never settles at another device's: a clock that is ahead
 * could place it above a later refusal and hide it. Keyed by the step objects loginStepHistory
 * returns: a caller must pass those objects on (a filter is fine; a copy loses its mark).
 */
const laterDate = new WeakSet<RefreshStep>();

/** Runs looked at, per chain, when counting a login's earlier submits. */
export const MAX_HISTORY_RUNS = 20;
/** Days of run history looked at: the record date and the days before it (plus the day after, see loginStepHistory). */
export const HISTORY_DAYS = 7;

/** YYYY-MM-DD `n` days before `date` (n = -1: the day after). */
function daysBefore(date: string, n: number): string | null {
  const t = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(t) ? new Date(t - n * 86_400_000).toISOString().slice(0, 10) : null;
}

export const isRefusal = (code: ErrorCode | null): code is RefusalCode => code !== null && (REFUSAL_CODES as readonly string[]).includes(code);

/** The bank accepted the password in this login step (logged in, or the OTP page followed). */
const isAccepted = (s: RefreshStep): boolean =>
  s.status === 'done' || (s.status === 'failed' && s.errorCode !== null && ACCEPTED_CODES.includes(s.errorCode));

/** The adapter's attempt-lock limit, or null when the bank declares none. */
export function attemptLimitOf(adapter: BankAdapter): number | null {
  const n = adapter.loginAttemptLimit;
  // A limit above the record's maximum is read as the maximum (the stricter reading), never as none.
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_REFUSED_SUBMITS) : null;
}

/** The most password submits one login step can make: one per CAPTCHA try (the engine's cap, lowered by the adapter). */
export function stepSubmitMax(adapter: BankAdapter, engineCaptchaMax: number): number {
  const own = adapter.maxCaptchaAttempts;
  return typeof own === 'number' && Number.isInteger(own) && own >= 1 ? Math.min(own, engineCaptchaMax) : engineCaptchaMax;
}

export const emptyLedger = (): LoginAttempts => ({ refusedSubmits: 0, stepIds: [], settledStepId: null, refusedWith: null });

export const basePolicy = (bankLoginId: string): LoginPolicy => ({
  bankLoginId,
  modeCap: null,
  raiseBlockedUntil: null,
  lastSecurityPromptAt: null,
});

/**
 * Login steps of the runs that matter for counting, newest first: the day's
 * latest run and its parent chain, the chain of `parentRunId`, and every
 * other run of the day (listRuns), for the record date, the day after it
 * (whose steps settle nothing by themselves, see laterDate) and each of the HISTORY_DAYS - 1 days before, sorted once across all
 * of them. The walk stops at the first accepted step, so each step is placed
 * where it is least able to hide a refusal: an accepted step at its start
 * (the earliest the password can have been accepted), any other step at its
 * end (the latest it can have submitted), a step still running on top, and a
 * pending or skipped step (it submitted nothing) at its start or its run's.
 * The times come from each device's clock (recorded residual: clock skew).
 */
export async function loginStepHistory(
  store: Pick<RefreshStore, 'latestRun' | 'getRun' | 'listSteps' | 'listRuns'>,
  recordDate: string,
  parentRunId: string | null = null,
): Promise<RefreshStep[]> {
  const seen = new Set<string>();
  const runs: RefreshRun[] = [];
  const follow = async (start: RefreshRun | null) => {
    let run = start;
    for (let i = 0; run && i < MAX_HISTORY_RUNS && !seen.has(run.id); i++) {
      seen.add(run.id);
      runs.push(run);
      run = run.parentRunId ? await store.getRun(run.parentRunId) : null;
    }
  };
  const day = async (date: string, parent: string | null) => {
    await follow(await store.latestRun(date));
    if (parent) await follow(await store.getRun(parent));
    // Every other run of the day too: the runs on no chain from the latest (full refreshes).
    for (const r of await store.listRuns(date, MAX_HISTORY_RUNS)) await follow(r);
  };
  await day(recordDate, parentRunId);
  // The day after too: another device whose clock or time zone is ahead may already store its runs
  // under the next date. A refusal there must still be seen here. An accepted step of a later date
  // is kept (it may be this device's own settle point) but never settles anything by itself
  // (laterDate): a clock that is ahead could place it above a later refusal.
  const nextDay = daysBefore(recordDate, -1);
  if (nextDay) await day(nextDay, null);
  for (let n = 1; n < HISTORY_DAYS; n++) {
    const d = daysBefore(recordDate, n);
    if (d) await day(d, null);
  }
  const steps: Array<{ s: RefreshStep; at: number }> = [];
  for (const run of runs) {
    for (const s of await store.listSteps(run.id)) {
      if (s.kind !== 'login') continue;
      if (run.recordDate > recordDate) laterDate.add(s);
      const at = isAccepted(s)
        ? (s.startedAt ?? s.finishedAt ?? run.startedAt)
        : (s.finishedAt ?? (s.status === 'pending' || s.status === 'skipped' ? (s.startedAt ?? run.startedAt) : Infinity));
      steps.push({ s, at });
    }
  }
  steps.sort((a, b) => (b.at > a.at ? 1 : b.at < a.at ? -1 : 0));
  return steps.map((x) => x.s);
}

export interface AttemptState {
  limit: number;
  /** Password submits counted since the bank last accepted the password or the user cleared the login. */
  refused: number;
  /** Set when no password may be submitted for this login now. */
  blocked: BlockCause | null;
  /** This device's record, to be written back with each change. */
  ledger: LoginAttempts;
  /** History login steps this device did not run, counted at the step maximum. */
  unknownStepIds: string[];
}

/**
 * The attempt state of one login before a run, from this device's ledger (in
 * the login policy) and the stored run history. A login step in the history
 * that this device did not run (another phone, or a ledger lost with app
 * data) is counted as having made the most submits a step can make, because
 * nothing recorded says how many it made.
 */
export function attemptState(
  adapter: BankAdapter,
  bankLoginId: string,
  policy: LoginPolicy | null,
  history: readonly RefreshStep[],
  engineCaptchaMax: number,
): AttemptState | null {
  const limit = attemptLimitOf(adapter);
  if (limit === null) return null;
  let ledger = policy?.loginAttempts ? copyLedger(policy.loginAttempts) : emptyLedger();
  // A record whose steps all lie behind a newer accepted login (another device logged in since, for
  // example after the user cleared the block there) is settled by that login. The fail-closed
  // record of unreadable storage (MAX_REFUSED_SUBMITS) never is.
  if (ledger.refusedSubmits < MAX_REFUSED_SUBMITS) {
    const ids = new Set(ledger.stepIds);
    for (const s of history) {
      if (s.bankLoginId !== bankLoginId) continue;
      if (s.id === ledger.settledStepId || ids.has(s.id)) break;
      if (isAccepted(s) && !laterDate.has(s)) {
        ledger = { ...emptyLedger(), settledStepId: s.id };
        break;
      }
    }
  }
  const known = new Set(ledger.stepIds);
  let refused = ledger.refusedSubmits;
  let cause: BlockCause | null = ledger.refusedWith;
  let blockedSeen = false;
  const unknownStepIds: string[] = [];
  for (const s of history) {
    if (s.bankLoginId !== bankLoginId) continue;
    if (s.id === ledger.settledStepId) break;
    if (isAccepted(s) && !laterDate.has(s)) break;
    if (isAccepted(s)) continue;
    if (s.status === 'failed' && isRefusal(s.errorCode)) cause ??= s.errorCode;
    if (known.has(s.id)) continue;
    // Another device's marker: it was blocked there (this device's own markers are in its record).
    if (s.errorCode === 'login_blocked') blockedSeen = true;
    // Never started (a run cut off before it), skipped, or no adapter: no password was submitted.
    // Nor session_open or bank_maintenance: the engine ends a step that way only before it filled
    // any password (it records a step that did as layout_changed instead), and a password the
    // person typed is never counted in any mode.
    if (s.status === 'pending' || s.status === 'skipped' || s.errorCode === 'no_adapter' || s.errorCode === 'session_open' || s.errorCode === 'bank_maintenance') continue;
    refused += stepSubmitMax(adapter, engineCaptchaMax);
    unknownStepIds.push(s.id);
  }
  refused = Math.min(refused, MAX_REFUSED_SUBMITS);
  if (cause === null && (blockedSeen || refused >= limit - 1)) cause = 'attempts_used';
  return { limit, refused, blocked: cause, ledger, unknownStepIds };
}

/** A login the Refresh screens must say will not be tried again. */
export interface LoginBlock {
  bankLoginId: string;
  bankLabel: string;
  /** The adapter's display name, for example "PNB". */
  bankName: string;
  cause: BlockCause;
  limit: number;
}

/** Blocked logins for the retry choice, before a run starts. */
export async function loginBlocks(
  store: Pick<RefreshStore, 'latestRun' | 'getRun' | 'listSteps' | 'listRuns' | 'getLoginPolicy'>,
  adapters: readonly BankAdapter[],
  logins: readonly LoginTarget[],
  recordDate: string,
  engineCaptchaMax: number,
): Promise<LoginBlock[]> {
  const byBank = new Map(adapters.map((a) => [a.bank, a]));
  const relevant = logins.filter((l) => {
    const a = byBank.get(l.bank);
    return a && attemptLimitOf(a) !== null;
  });
  if (relevant.length === 0) return [];
  const history = await loginStepHistory(store, recordDate);
  const out: LoginBlock[] = [];
  for (const login of relevant) {
    const adapter = byBank.get(login.bank) as BankAdapter;
    const st = attemptState(adapter, login.id, await store.getLoginPolicy(login.id), history, engineCaptchaMax);
    if (st?.blocked) out.push({ bankLoginId: login.id, bankLabel: login.label, bankName: adapter.displayName, cause: st.blocked, limit: st.limit });
  }
  return out;
}

/**
 * "I checked, try this login again": the user says they logged in to the bank
 * themselves (or fixed the password in Settings), so the bank's own count of
 * refused tries is back to zero. Everything up to the newest stored login step
 * of this login is settled, and the next run may submit the password again,
 * still at most `limit - 1` times before the bank accepts it.
 */
export async function clearLoginBlock(
  store: Pick<RefreshStore, 'latestRun' | 'getRun' | 'listSteps' | 'listRuns' | 'getLoginPolicy' | 'setLoginPolicy'>,
  bankLoginId: string,
  recordDate: string,
  now: number,
): Promise<void> {
  const history = await loginStepHistory(store, recordDate);
  const policy0 = await store.getLoginPolicy(bankLoginId);
  // Steps in this device's record: its own (the Refresh screens clear only while no run is going,
  // so an own step still marked running is one a crashed run left behind) and other devices' steps
  // it counted. The record cannot tell them apart, so none of them is a settle point by itself.
  const recorded = new Set(policy0?.loginAttempts?.stepIds ?? []);
  const prevSettled = policy0?.loginAttempts?.settledStepId ?? null;
  // Settle at the newest step that has ended; a step still running on another device may yet be
  // refused, and a started one whose run ended or was cut off (STALE_RUN_MS, the retry offer's rule)
  // is kept in the record instead (its submits are not counted, a refusal stored later still is). Another
  // device's step under a later date is no settle point (laterDate): its clock may be ahead, so a
  // refusal stored after it could sort below it and be hidden. This device's own accepted login
  // there (its previous settle point) still is.
  const ended: ReadonlyArray<RefreshStep['status']> = ['done', 'failed', 'skipped'];
  let newest: RefreshStep | undefined;
  const above: RefreshStep[] = [];
  const cutOff = new Set<string>();
  for (const s of history) {
    if (s.bankLoginId !== bankLoginId) continue;
    const settles = !laterDate.has(s) || (s.id === prevSettled && isAccepted(s));
    if (settles && ended.includes(s.status)) {
      newest = s;
      break;
    }
    if (settles) {
      const run = await store.getRun(s.runId);
      if (!run || run.status !== 'running' || now - Math.max(run.startedAt, s.startedAt ?? run.startedAt) >= STALE_RUN_MS) {
        // Cut off (or its run ended without it): it submits nothing more, but it may still be stored
        // as refused later. Known to the record rather than the settle point, so that is still read.
        // A pending step submitted nothing and is not counted anyway; a running or waiting
        // (needs_user) one is kept.
        if (s.status !== 'pending') cutOff.add(s.id);
      }
    }
    above.push(s);
  }
  // Recorded and cut-off steps above the settle point stay in the record: their submits are not
  // counted (a crashed run of this device's own clears at once), and one that ends refused still
  // blocks (attemptState reads a refusal before it skips a known step).
  const stepIds = above.filter((s) => recorded.has(s.id) || cutOff.has(s.id)).map((s) => s.id).reverse().slice(-MAX_LEDGER_STEPS);
  const settledStepId = newest?.id ?? prevSettled;
  // Read again right before the write: the reads above awaited, and a policy store that compares a
  // write with its last view (DbPolicyStore) must see this write's caps as the view spread back.
  const policy = (await store.getLoginPolicy(bankLoginId)) ?? basePolicy(bankLoginId);
  await store.setLoginPolicy({ ...policy, loginAttempts: { ...emptyLedger(), stepIds, settledStepId } });
}

export function copyLedger(l: LoginAttempts): LoginAttempts {
  return { refusedSubmits: l.refusedSubmits, stepIds: [...l.stepIds], settledStepId: l.settledStepId, refusedWith: l.refusedWith };
}
