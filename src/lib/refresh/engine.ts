import type { Action, BankAdapter, FdDetailReader, FdPagePosition, FdPager, FdRow, Goal, LoginForm, ParsedPage } from './adapter';
import { abortError, isAbortError, systemClock, type Clock } from './clock';
import type { NeedsUserKind, RefreshEvent, RefreshEventListener, RunSummary, StepView, AccountResult } from './events';
import { isActionable, isTargetActionable } from './dom';
import { BankMaintenanceError, NotOnScreenError, PageChangedError, PageDialogError, PageLockError, TargetRefusedError, type ActGuard, type RefreshHost, type WaitCondition } from './host';
import { pagePath } from './page-path';
import { capAfterSecurityPrompt, effectiveLoginMode, COOL_OFF_MS } from './policy';
import {
  attemptLimitOf,
  attemptState,
  basePolicy,
  copyLedger,
  isRefusal,
  loginStepHistory,
  type AttemptState,
  type BlockCause,
  type LoginBlock,
} from './attempts';
import { materialize, planFull, planRetry } from './plan';
import { SaveError, type PromptRequest, type ResultSink, type UserPrompter } from './prompter';
import { secretRef, SecretUnavailableError, type SecretRef } from './secrets';
import { MAX_LEDGER_STEPS, MAX_REFUSED_SUBMITS, type RefreshRun, type RefreshStep, type RefreshStore } from './storage';
import type {
  AccountTarget,
  Classification,
  ErrorCode,
  FdRead,
  LoginMode,
  LoginTarget,
  PageNotice,
  PageSnapshot,
  RunMode,
  RunStatus,
  StepStatus,
  View,
  WindowInfo,
} from './types';

export interface EngineDeps {
  host: RefreshHost;
  adapters: readonly BankAdapter[];
  store: RefreshStore;
  sink: ResultSink;
  prompter: UserPrompter;
  clock?: Clock;
  newId?: () => string;
  /** Inert HTML parsing; defaults to DOMParser, which runs no script and loads nothing. */
  parseHtml?: (html: string) => Document;
}

export interface EngineOptions {
  /** How long the user has for a login, OTP or CAPTCHA (5 minutes). */
  userWaitMs: number;
  /** How often the engine re-reads the page while waiting. */
  pollMs: number;
  /** How long to wait for a page to finish loading after an action. */
  settleMs: number;
  /** Pause between banks, as run.py did. */
  betweenBanksMs: number;
  /** CAPTCHA tries within one window. */
  maxCaptchaAttempts: number;
  /** Navigation rounds before a step gives up as layout_changed. */
  maxRoundsPerStep: number;
  coolOffMs: number;
  /** Attempts for one store write before the run stops. */
  storeAttempts: number;
  /** After the engine submits, how long a bank that checks by XHR gets to change the page. */
  submitResponseMs: number;
  /**
   * How long a page still loading (the host refuses to read it) may take before the step fails as
   * page_not_loaded. PNB's login page can take a minute or more (one of its scripts took 30 s to over 90 s).
   */
  pageLoadMs: number;
}

export const DEFAULT_ENGINE_OPTIONS: EngineOptions = {
  userWaitMs: 5 * 60 * 1000,
  pollMs: 1000,
  settleMs: 15_000,
  betweenBanksMs: 5000,
  maxCaptchaAttempts: 3,
  maxRoundsPerStep: 25,
  coolOffMs: COOL_OFF_MS,
  storeAttempts: 3,
  submitResponseMs: 30_000,
  pageLoadMs: 180_000,
};

export interface RunInput {
  /** YYYY-MM-DD */
  recordDate: string;
  mode: RunMode;
  logins: readonly LoginTarget[];
  /** Required for retry_failed. */
  parentRunId?: string;
  signal?: AbortSignal;
  onEvent?: RefreshEventListener;
}

/** A step ending with an error code. Carries no page content or value. */
class StepFailure extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
    this.name = 'StepFailure';
  }
}

export { isActionable };

/** The store kept failing; the run cannot record what it does, so it stops. */
export class RefreshStoreError extends Error {
  constructor() {
    super('Refresh status could not be saved');
    this.name = 'RefreshStoreError';
  }
}

const fail = (code: ErrorCode): never => {
  throw new StepFailure(code);
};

interface AccountProgress {
  balance?: number;
  fds?: FdRead[];
  /** Steps of this run whose reads go into the next save. */
  stepIds: string[];
  saved: boolean;
}

/** Per-step state for OTP / CAPTCHA handling. Dropped when the step ends. */
interface CodeState {
  deadline: number | null;
  /** Submissions seen so far: by the app, or by the user on the bank page. */
  attempts: number;
  lastValue: string | null;
}

interface StepCtx {
  run: RunState;
  step: RefreshStep;
  login: LoginTarget;
  adapter: BankAdapter;
  mode: LoginMode;
  /** Credential fields filled in this step; a login over several pages fills each once. */
  credentialsFilled: Set<'username' | 'password'>;
  /** One deadline per step for a login typed on the bank page. */
  loginDeadline: number | null;
  /** How long snapshotLoaded waits for a page still loading (opts.pageLoadMs; 0 in a logout: no wait). */
  pageLoadMs: number;
  /**
   * Set once a page of this step stayed loading for pageLoadMs (snapshotLoaded failed it): a later
   * read of that page still loading fails at once, so a caller that takes the failure for "the page
   * moved on" and reads again does not start the wait over. Cleared by the next successful read.
   */
  pageLoadTimedOut: boolean;
  otp: CodeState;
  captcha: CodeState;
  /** Set once the bank accepted the password in this step (attempts.ts). */
  accepted: boolean;
  /** Set once this step counted a password submit (filled by the app or submitted by the user on the page). */
  passwordCounted: boolean;
  /** Selectors the engine clicked, per document (loadId and navSeq). */
  tapped: Map<string, Set<string>>;
  /** Login-form submits the engine tapped in this step (auto), for the adapter's maxLoginSubmits. */
  loginSubmits: number;
  /** Clicks in a row of one control on one document that left the page's view unchanged. */
  clickCount: Map<string, number>;
  /** The last click made, to tell a repeat from a click after the page moved on. */
  lastClicked: { key: string; view: View } | null;
  /** A login page with a credential form was read in this login (by the app or for the person). */
  sawLoginForm: boolean;
  /** The login window was already extended once for a late in-between page. */
  graceUsed: boolean;
  /** Polls in a row on which the focused URL was a sign-in page; 2 or more: the person had a sign-in page. */
  preLoginPolls: number;
}

/** A login's password-submit count during a run, for a bank with an attempt-lock limit. */
interface LoginAttemptRun extends AttemptState {
  bankLabel: string;
  bankName: string;
  /** Why the login will not be tried again after this run, or null. */
  cause: BlockCause | null;
}

interface RunState {
  run: RefreshRun;
  steps: RefreshStep[];
  logins: Map<string, LoginTarget>;
  emit: (e: RefreshEvent) => void;
  signal: AbortSignal;
  knownWindows: Set<string>;
  /**
   * `${bankLoginId} ${url}` of every navigation an adapter's next() asked for, so no such URL is
   * loaded twice in a login's session (the login page and recoverUrl addresses are not links from a
   * page and are not recorded).
   */
  navigated: Set<string>;
  accounts: Map<string, AccountProgress>;
  /** Set when a bank showed its security prompt: nothing else runs, the page stays as it is. */
  halted: boolean;
  /** Login steps of earlier runs of the day and of the parent chain, newest run first. */
  history: RefreshStep[];
  /** Password-submit counts of the logins in this run whose bank declares an attempt-lock limit. */
  attempts: Map<string, LoginAttemptRun>;
  /** Numbers the run's traced waits (diag_wait), so a wait's end is matched to its start. */
  waitSeq: number;
}

/** What identifies the page the engine last looked at. */
interface PageState {
  loadId: string;
  navSeq: number;
  view: View;
  notice: PageNotice | undefined;
  origin: string;
  /** A short hash of the page markup, so a single-page app changing in place is noticed by the click guard. Never stored. */
  shape: string;
}

interface Read {
  page: ParsedPage;
  c: Classification;
  state: PageState;
}

type WaitOutcome = { outcome: 'answered'; value: string } | { outcome: 'page_moved_on' } | { outcome: 'timeout' } | { outcome: 'skipped' };

const SAME = (a: PageState, b: PageState) =>
  a.loadId === b.loadId && a.navSeq === b.navSeq && a.view === b.view && a.notice === b.notice;

export class RefreshEngine {
  private readonly host: RefreshHost;
  private readonly adapters: Map<string, BankAdapter>;
  private readonly store: RefreshStore;
  private readonly sink: ResultSink;
  private readonly prompter: UserPrompter;
  private readonly clock: Clock;
  private readonly newId: () => string;
  private readonly parseHtml: (html: string) => Document;
  private readonly opts: EngineOptions;

  constructor(deps: EngineDeps, opts: Partial<EngineOptions> = {}) {
    this.host = deps.host;
    this.adapters = new Map(deps.adapters.map((a) => [a.bank, a]));
    this.store = deps.store;
    this.sink = deps.sink;
    this.prompter = deps.prompter;
    this.clock = deps.clock ?? systemClock;
    this.newId = deps.newId ?? defaultId;
    this.parseHtml = deps.parseHtml ?? ((html) => new DOMParser().parseFromString(html, 'text/html'));
    this.opts = { ...DEFAULT_ENGINE_OPTIONS, ...opts };
  }

  async run(input: RunInput): Promise<RunSummary> {
    const signal = input.signal ?? new AbortController().signal;
    const listener = input.onEvent;
    const emit = (e: RefreshEvent) => {
      if (!listener) return;
      try {
        listener(e);
      } catch {
        // A broken UI listener must not stop a refresh.
      }
    };

    let parentRunId: string | null = null;
    let planned;
    if (input.mode === 'retry_failed') {
      if (!input.parentRunId) throw new Error('retry_failed needs parentRunId');
      const parent = await this.store.getRun(input.parentRunId);
      if (!parent) throw new Error('parent run not found');
      if (parent.recordDate !== input.recordDate) throw new Error('parent run is for another day');
      parentRunId = parent.id;
      planned = planRetry(await this.store.listSteps(parent.id), input.logins);
    } else {
      planned = planFull(input.logins);
    }

    // Read before this run is stored, so the history holds only earlier runs.
    const history = await this.persist(() => loginStepHistory(this.store, input.recordDate, parentRunId));

    const runId = this.newId();
    const run: RefreshRun = {
      id: runId,
      recordDate: input.recordDate,
      mode: input.mode,
      parentRunId,
      status: 'running',
      startedAt: this.clock.now(),
      finishedAt: null,
    };
    const steps = materialize(runId, planned, this.newId);

    // Each login of this run whose bank locks after a few refused tries: its count and block,
    // so the summary names every blocked login, also those a stop or a security halt never reached.
    const attempts = new Map<string, LoginAttemptRun>();
    const inRun = new Set(planned.map((p) => p.bankLoginId));
    for (const login of input.logins) {
      const adapter = this.adapters.get(login.bank);
      if (!inRun.has(login.id) || !adapter || attemptLimitOf(adapter) === null) continue;
      const policy = await this.persist(() => this.store.getLoginPolicy(login.id));
      const st = attemptState(adapter, login.id, policy, history, this.opts.maxCaptchaAttempts);
      if (!st) continue;
      const a: LoginAttemptRun = { ...st, bankLabel: login.label, bankName: adapter.displayName, cause: st.blocked };
      // Steps found in the history that this device did not run (another phone) join this device's
      // record, so a block or count seen once is kept on later days too.
      a.ledger.refusedSubmits = Math.min(MAX_REFUSED_SUBMITS, a.blocked ? Math.max(a.refused, a.limit - 1) : a.refused);
      a.refused = a.ledger.refusedSubmits;
      a.ledger.stepIds = [...a.ledger.stepIds, ...a.unknownStepIds].slice(-MAX_LEDGER_STEPS);
      a.unknownStepIds = [];
      if (a.blocked && a.blocked !== 'attempts_used') a.ledger.refusedWith ??= a.blocked;
      attempts.set(login.id, a);
    }
    // A blocked login's steps are stored already skipped, so the block is on record for other
    // devices even if this run is stopped, halted or cut off before it reaches that login.
    const blockedAt = this.clock.now();
    for (const s of steps) {
      const a = attempts.get(s.bankLoginId);
      if (!a?.blocked) continue;
      // This device's own marker: known to its record, so it never reads as another device's block.
      if (s.kind === 'login') a.ledger.stepIds = [...a.ledger.stepIds, s.id].slice(-MAX_LEDGER_STEPS);
      s.status = 'skipped';
      s.errorCode = s.kind === 'login' ? 'login_blocked' : 'login_failed';
      s.finishedAt = blockedAt;
    }

    await this.persist(() => this.store.createRun(run, steps));

    const rs: RunState = {
      run,
      steps,
      logins: new Map(input.logins.map((l) => [l.id, l])),
      emit,
      signal,
      knownWindows: new Set(),
      navigated: new Set(),
      accounts: new Map(),
      halted: false,
      history,
      attempts,
      waitSeq: 0,
    };
    emit({
      type: 'run_started',
      at: this.clock.now(),
      runId,
      recordDate: run.recordDate,
      mode: run.mode,
      parentRunId,
      steps: steps.map((s) => this.view(rs, s)),
    });

    let storeError: unknown = null;
    try {
      // The stores keep a new step's skip reason and finish time (Supabase: error_code and
      // finished_at on insert), so only this device's record of each blocked login is written.
      for (const [bankLoginId, a] of attempts) {
        if (a.blocked) await this.writeAttemptsTo(bankLoginId, a);
      }
      try {
        for (const w of await this.host.windows(signal)) rs.knownWindows.add(w.id);
        // The user watches everything automation does: the bank page is shown now and never hidden.
        await this.host.setVisible(true);
        emit({ type: 'bank_page', at: this.clock.now(), runId, visible: true, origin: null });
      } catch (e) {
        if (e instanceof RefreshStoreError) throw e;
        // Without a visible host nothing can run; every step is skipped below.
        await this.skipRemaining(rs, 'host_error');
      }

      const groups = groupByLogin(steps);
      for (let g = 0; g < groups.length; g++) {
        if (signal.aborted || rs.halted) break;
        const group = groups[g];
        if (group.every((s) => s.status !== 'pending')) continue;
        if (g > 0) {
          try {
            await this.clock.sleep(this.opts.betweenBanksMs, signal);
          } catch {
            break;
          }
        }
        await this.runGroup(rs, group);
      }
      if (signal.aborted) await this.skipRemaining(rs, 'cancelled');
      if (rs.halted) await this.skipRemaining(rs, 'security_prompt');
    } catch (e) {
      if (!(e instanceof RefreshStoreError)) throw e;
      storeError = e;
    }

    const status: RunStatus = signal.aborted
      ? 'cancelled'
      : steps.every((s) => s.status === 'done')
        ? 'done'
        : 'partial';
    const finishedAt = this.clock.now();
    run.status = status;
    run.finishedAt = finishedAt;
    try {
      await this.persist(() => this.store.updateRun(runId, { status, finishedAt }));
    } catch (e) {
      storeError ??= e;
    }
    const summary = this.summary(rs);
    emit({ type: 'run_finished', at: finishedAt, runId, summary });
    if (storeError) throw storeError;
    return summary;
  }

  /** Retries one store write; when it keeps failing the run stops with RefreshStoreError. */
  private async persist<T>(write: () => Promise<T>, attempts = this.opts.storeAttempts): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await write();
      } catch {
        if (attempt >= attempts) throw new RefreshStoreError();
        await this.clock.sleep(200 * attempt);
      }
    }
  }

  // ---- groups and steps -----------------------------------------------------

  private async runGroup(rs: RunState, group: RefreshStep[]): Promise<void> {
    const [loginStep, ...rest] = group;
    const login = rs.logins.get(loginStep.bankLoginId);
    const adapter = login ? this.adapters.get(login.bank) : undefined;
    if (!login || !adapter || loginStep.kind !== 'login') {
      await this.finishStep(rs, loginStep, 'failed', 'no_adapter');
      for (const s of rest) await this.finishStep(rs, s, 'skipped', 'login_failed');
      return;
    }

    const policy = await this.persist(() => this.store.getLoginPolicy(login.id));
    const attempts = rs.attempts.get(login.id) ?? null;
    if (attempts && !attempts.blocked) await this.refreshAttempts(rs, login, adapter, attempts);
    if (attempts?.blocked) {
      // Stored skipped at run start; kept here as a second guard. The bank refused this login before,
      // or the tries the app allows itself are used: the password is not submitted again, whatever
      // the run mode, until the user clears the login.
      await this.finishStep(rs, loginStep, 'skipped', 'login_blocked');
      for (const s of rest) await this.finishStep(rs, s, 'skipped', 'login_failed');
      return;
    }
    if (attempts) {
      // This step joins the record before it runs.
      attempts.ledger.stepIds = [...attempts.ledger.stepIds, loginStep.id].slice(-MAX_LEDGER_STEPS);
      await this.writeAttempts(rs, login.id);
    }
    const mode = effectiveLoginMode(login.loginMode, adapter.maxLoginMode, policy);
    const loginCtx = this.newCtx(rs, loginStep, login, adapter, mode);
    rs.emit({
      type: 'login_mode',
      at: this.clock.now(),
      runId: rs.run.id,
      stepId: loginStep.id,
      bankLoginId: login.id,
      requested: login.loginMode,
      used: mode,
    });

    const loginCode = await this.runStep(loginCtx, () => this.doLogin(loginCtx));
    if (attempts && loginCode !== null) {
      if (isRefusal(loginCode)) {
        attempts.ledger.refusedWith = loginCode;
        attempts.cause = loginCode;
        await this.writeAttempts(rs, login.id);
      } else if (loginCode === 'login_blocked') {
        attempts.cause = 'attempts_used';
      }
    }
    if (loginCode !== null) {
      const skipCode: ErrorCode =
        loginCode === 'cancelled' ? 'cancelled' : loginCode === 'security_prompt' ? 'security_prompt' : loginCode === 'page_dialog' ? 'page_dialog' : 'login_failed';
      for (const s of rest) await this.finishStep(rs, s, 'skipped', skipCode);
      return;
    }

    for (let i = 0; i < rest.length; i++) {
      const step = rest[i];
      if (rs.signal.aborted) return;
      const account = login.accounts.find((a) => a.id === step.accountId);
      if (!account) {
        await this.finishStep(rs, step, 'failed', 'account_not_found');
        continue;
      }
      const ctx = this.newCtx(rs, step, login, adapter, 'auto');
      const isLastForAccount = !rest.slice(i + 1).some((s) => s.accountId === account.id);
      const code = await this.runStep(ctx, async () => {
        await this.doRead(ctx, account);
        if (isLastForAccount) await this.saveAccount(ctx, account);
      });
      if (code === 'session_lost' || code === 'security_prompt' || code === 'locked' || code === 'cancelled' || code === 'page_dialog') {
        const skipCode: ErrorCode =
          code === 'cancelled' ? 'cancelled' : code === 'security_prompt' ? 'security_prompt' : code === 'page_dialog' ? 'page_dialog' : 'login_failed';
        for (const s of rest.slice(i + 1)) await this.finishStep(rs, s, 'skipped', skipCode);
        // Keep what this login already read: an account whose later step was cut off still saves its balance.
        for (const acc of login.accounts) await this.saveAccountQuietly(ctx, acc);
        return;
      }
      // A failed balance read still lets the FD step run; the FD step saves what was read.
      if (code !== null && isLastForAccount) await this.saveAccountQuietly(ctx, account);
    }
    await this.logout(rs, login, adapter, rest[rest.length - 1] ?? loginStep);
  }

  /**
   * Best effort: the adapter's logout clicks, after the login's reads are saved. At most
   * MAX_LOGOUT_CLICKS, each on a page read just before it and guarded like any click. A logout
   * that goes wrong changes no step and no run outcome. A security prompt seen here is handled
   * as anywhere else: nothing on it is clicked, the run halts and the login is capped.
   * A page still loading once the settle is over is left alone, unread: the run does not wait
   * pageLoadMs (meant for a slow login page) for a page the bank shows after a logout click
   * (PNB's logged-out page kept the v0.1.7 run waiting for minutes after its last step).
   */
  private async logout(rs: RunState, login: LoginTarget, adapter: BankAdapter, step: RefreshStep): Promise<void> {
    if (!adapter.logout || rs.halted || rs.signal.aborted) return;
    const ctx = this.newCtx(rs, step, login, adapter, 'auto');
    // A read here never waits for a loading page: the host's refusal ends the logout at once.
    ctx.pageLoadMs = 0;
    let last: { selector: string; state: PageState } | null = null;
    for (let round = 0; round < MAX_LOGOUT_CLICKS; round++) {
      try {
        // perform() settled after the previous click: later rounds do not wait a second time.
        if (round === 0) await this.settle(ctx);
        // Only a page whose URL is a logged-in one is read (PNB's logged-out page has one; its hook
        // clicks nothing there). The URL (native, no script) is checked even on a page still loading,
        // so a security prompt the bank sends the window to is still seen.
        const url = await this.focusedUrl(ctx);
        const st = url && this.isAllowedUrl(adapter, url) ? adapter.urlState(url) : 'unknown';
        if (st === 'security_prompt') fail('security_prompt');
        // A page still loading (in the window focusedUrl left focused) is never read.
        const idle = await this.host.waitFor({ kind: 'idle' }, 0, ctx.run.signal);
        if (!idle || st !== 'post_login') return;
        const r = await this.read(ctx);
        if (r.c.view === 'security_prompt') fail('security_prompt');
        const action = adapter.logout(r.page, r.c);
        if (!action || action.type !== 'click' || typeof action.selector !== 'string') return;
        // The same click on the same page did nothing: never click it again.
        if (last && last.selector === action.selector && SAME(last.state, r.state)) return;
        const el = r.page.doc.querySelector(action.selector);
        if (!el || !isTargetActionable(el)) return;
        last = { selector: action.selector, state: r.state };
        await this.perform(ctx, action, r.state);
      } catch (e) {
        if (e instanceof RefreshStoreError) throw e;
        if (e instanceof StepFailure && e.code === 'security_prompt' && !rs.signal.aborted) {
          rs.halted = true;
          await this.onSecurityPrompt(ctx);
        }
        return;
      }
    }
  }

  private newCtx(run: RunState, step: RefreshStep, login: LoginTarget, adapter: BankAdapter, mode: LoginMode): StepCtx {
    return {
      run,
      step,
      login,
      adapter,
      mode,
      credentialsFilled: new Set(),
      loginDeadline: null,
      pageLoadMs: this.opts.pageLoadMs,
      pageLoadTimedOut: false,
      otp: { deadline: null, attempts: 0, lastValue: null },
      captcha: { deadline: null, attempts: 0, lastValue: null },
      accepted: false,
      passwordCounted: false,
      tapped: new Map(),
      loginSubmits: 0,
      clickCount: new Map(),
      lastClicked: null,
      sawLoginForm: false,
      graceUsed: false,
      preLoginPolls: 0,
    };
  }

  // ---- password submits on banks that lock after a few refused tries (attempts.ts) ----

  private attemptsOf(ctx: StepCtx): LoginAttemptRun | null {
    return ctx.step.kind === 'login' ? (ctx.run.attempts.get(ctx.login.id) ?? null) : null;
  }

  /** Password submits this step may still make. Infinity for a bank with no limit. */
  private submitsLeft(ctx: StepCtx): number {
    const a = this.attemptsOf(ctx);
    return a ? Math.max(0, a.limit - 1 - a.ledger.refusedSubmits) : Infinity;
  }

  /** Records a password submit before it can happen, so a failed write submits nothing. */
  private async countPasswordSubmit(ctx: StepCtx): Promise<void> {
    const a = this.attemptsOf(ctx);
    if (!a) return;
    a.ledger.refusedSubmits += 1;
    a.refused = a.ledger.refusedSubmits;
    ctx.passwordCounted = true;
    await this.writeAttempts(ctx.run, ctx.login.id);
  }

  /** Takes back a count whose password was never typed (the vault refused it before the host typed). */
  private async uncountPasswordSubmit(ctx: StepCtx, wasCounted: boolean): Promise<void> {
    const a = this.attemptsOf(ctx);
    if (!a) return;
    a.ledger.refusedSubmits = Math.max(0, a.ledger.refusedSubmits - 1);
    a.refused = a.ledger.refusedSubmits;
    ctx.passwordCounted = wasCounted;
    await this.writeAttempts(ctx.run, ctx.login.id);
  }

  /** The bank took the password this step filled (the next page was the OTP page, or logged in): the count starts again. */
  private async markAccepted(ctx: StepCtx): Promise<void> {
    const a = this.attemptsOf(ctx);
    // Only a step that put a password in front of the bank proves acceptance (a session reused from
    // an earlier login reaches the logged-in page with no submit at all).
    if (!a || ctx.accepted || !(ctx.passwordCounted || ctx.credentialsFilled.has('password'))) return;
    ctx.accepted = true;
    a.ledger = { refusedSubmits: 0, stepIds: [], settledStepId: ctx.step.id, refusedWith: null };
    a.refused = 0;
    a.cause = null;
    await this.writeAttempts(ctx.run, ctx.login.id);
  }

  /**
   * Reads the history again right before the login: another device may have run (and been refused
   * by) this bank since this run started. Only ever makes the state stricter.
   */
  private async refreshAttempts(rs: RunState, login: LoginTarget, adapter: BankAdapter, a: LoginAttemptRun): Promise<void> {
    const history = await this.persist(() => loginStepHistory(this.store, rs.run.recordDate, rs.run.parentRunId));
    const policy = await this.persist(() => this.store.getLoginPolicy(login.id));
    const own = new Set(rs.steps.map((s) => s.id));
    const fresh = attemptState(adapter, login.id, policy, history.filter((s) => !own.has(s.id)), this.opts.maxCaptchaAttempts);
    if (!fresh || (!fresh.blocked && fresh.refused <= a.refused)) return;
    a.ledger.stepIds = [...new Set([...a.ledger.stepIds, ...fresh.unknownStepIds])].slice(-MAX_LEDGER_STEPS);
    a.refused = Math.min(MAX_REFUSED_SUBMITS, Math.max(a.refused, fresh.refused, fresh.blocked ? a.limit - 1 : 0));
    a.ledger.refusedSubmits = a.refused;
    if (fresh.blocked) {
      a.blocked = fresh.blocked;
      a.cause = fresh.blocked;
      if (fresh.blocked !== 'attempts_used') a.ledger.refusedWith ??= fresh.blocked;
    }
    await this.writeAttemptsTo(login.id, a);
  }

  private async writeAttempts(rs: RunState, bankLoginId: string): Promise<void> {
    const a = rs.attempts.get(bankLoginId);
    if (a) await this.writeAttemptsTo(bankLoginId, a);
  }

  private async writeAttemptsTo(bankLoginId: string, a: LoginAttemptRun): Promise<void> {
    const loginAttempts = copyLedger(a.ledger);
    await this.persist(async () => {
      const cur = await this.store.getLoginPolicy(bankLoginId);
      await this.store.setLoginPolicy({ ...(cur ?? basePolicy(bankLoginId)), loginAttempts });
    });
  }

  /** Runs one step and records its outcome. Returns null on success, else the error code. */
  private async runStep(ctx: StepCtx, body: () => Promise<void>): Promise<ErrorCode | null> {
    const { run: rs, step } = ctx;
    if (rs.signal.aborted) {
      await this.finishStep(rs, step, 'skipped', 'cancelled');
      return 'cancelled';
    }
    await this.setStatus(rs, step, { status: 'running', startedAt: this.clock.now() });
    let code: ErrorCode | null = null;
    try {
      await body();
    } catch (e) {
      if (e instanceof RefreshStoreError) throw e;
      if (rs.signal.aborted || (isAbortError(e) && rs.signal.aborted)) code = 'cancelled';
      else if (e instanceof StepFailure) code = e.code;
      // The resolver refused before any value reached the page (vault locked, or a row that does not decrypt).
      else if (e instanceof SecretUnavailableError) code = e.code;
      // The host refused the control itself before acting (missing, or not drawn on the real
      // layout): the page is not the one the adapter expects.
      else if (e instanceof TargetRefusedError) code = 'layout_changed';
      // The bank showed a dialog the app left to the person: the login stops (see the stop lists).
      else if (e instanceof PageDialogError) code = 'page_dialog';
      // The bank's server sent the window to its maintenance page (refused): the bank is down.
      else if (e instanceof BankMaintenanceError) code = 'bank_maintenance';
      else code = 'host_error';
      // Invariant kept here, not only by the fail sites: session_open and bank_maintenance mean no
      // password went in, and attempts.ts does not count them, so a step that filled one is recorded
      // as layout_changed, which is counted.
      if ((code === 'session_open' || code === 'bank_maintenance') && (ctx.passwordCounted || ctx.credentialsFilled.has('password'))) code = 'layout_changed';
      // The host's own fixed code for the refusal, for the refresh log (host_error alone hides it).
      const native = nativeCodeOf(e);
      if (native) rs.emit({ type: 'diag_native', at: this.clock.now(), runId: rs.run.id, stepId: step.id, code: native });
    } finally {
      // The step's OTP / CAPTCHA values go now, whatever happened.
      ctx.otp.lastValue = null;
      ctx.captcha.lastValue = null;
    }
    if (code === 'security_prompt') rs.halted = true;
    if (code === null) await this.finishStep(rs, step, 'done', null);
    else await this.finishStep(rs, step, 'failed', code);
    // The step is recorded as failed(security_prompt) before the cap is written, so the
    // stop is on record even if the cap write then fails.
    if (code === 'security_prompt') await this.onSecurityPrompt(ctx);
    return code;
  }

  /**
   * The bank showed its security prompt (HDFC: "Please reset your password").
   * Nothing on it is clicked. The run stops here so the page stays exactly as
   * the bank left it for the user, the same bank session is not used again, and
   * the login is capped at user_types for the cool-off.
   */
  private async onSecurityPrompt(ctx: StepCtx): Promise<void> {
    const policy = capAfterSecurityPrompt(ctx.login.id, this.clock.now(), this.opts.coolOffMs);
    // Told to the UI first, so it can keep the cap in its local cache even if the store is down.
    ctx.run.emit({
      type: 'login_mode_lowered',
      at: this.clock.now(),
      runId: ctx.run.run.id,
      bankLoginId: ctx.login.id,
      to: 'user_types',
      raiseBlockedUntil: policy.raiseBlockedUntil as number,
    });
    const ledger = ctx.run.attempts.get(ctx.login.id)?.ledger;
    await this.persist(async () => {
      // Keep the login's password-submit record: the cap replaces only the mode fields.
      const loginAttempts = ledger ? copyLedger(ledger) : (await this.store.getLoginPolicy(ctx.login.id))?.loginAttempts;
      await this.store.setLoginPolicy(loginAttempts ? { ...policy, loginAttempts } : policy);
    }, this.opts.storeAttempts + 2);
  }

  // ---- login ----------------------------------------------------------------

  private async doLogin(ctx: StepCtx): Promise<void> {
    const { adapter } = ctx;
    this.assertAllowedUrl(adapter, adapter.loginUrl);
    this.act(ctx, `Open ${adapter.displayName} login page`);
    // A fresh login replaces whatever the window showed, so this one navigation is unguarded.
    await this.host.navigate(adapter.loginUrl, null, ctx.run.signal);
    // Each login opens in a new native session, so the window it just used is new; it is not a tab the
    // bank opened. Only that window: a popup the login page opens while loading must still be followed.
    try {
      const own = (await this.host.windows(ctx.run.signal)).find((w) => w.focused);
      if (own) ctx.run.knownWindows.add(own.id);
    } catch (e) {
      // The page opened; without the list the usual new-tab check still runs. Aborts still stop the step.
      if (isAbortError(e)) throw e;
    }
    await this.settle(ctx);
    // A logged-in page before anyone logged in is a session left open (another login's, perhaps):
    // reading it could save that person's data under this login. Native URL only; nothing is read.
    const startUrl = await this.focusedUrl(ctx);
    if (startUrl && this.isAllowedUrl(adapter, startUrl) && adapter.urlState(startUrl) === 'post_login') fail('session_open');
    if (ctx.mode === 'user_types') {
      // Nothing is injected into the login page: wait on the native URL alone until the bank shows a logged-in page.
      await this.waitForPostLoginUrl(ctx);
    }
    await this.drive(ctx, { kind: 'login', mode: ctx.mode });
    // No login form was ever on the page: a login that still ended logged in was a session left
    // open (it can arrive late, by the bank's own client-side redirect). Never read on in it.
    if (ctx.mode !== 'user_types' && !ctx.sawLoginForm) fail('session_open');
  }

  /** user_types: the user types and taps on the bank page. Only host.windows() (native) is used. */
  private async waitForPostLoginUrl(ctx: StepCtx): Promise<void> {
    const deadline = this.loginDeadline(ctx);
    await this.needsUser(ctx, 'login', false, 1, 1, deadline);
    for (;;) {
      const url = await this.focusedUrl(ctx);
      if (url && this.isAllowedUrl(ctx.adapter, url) && ctx.adapter.urlState(url) === 'security_prompt') {
        this.cleared(ctx, 'page_moved_on');
        fail('security_prompt');
      }
      // A sign-in page seen on two polls in a row was a page to sign in on, not a redirect the bank
      // passed through with a session already open.
      if (url && this.isAllowedUrl(ctx.adapter, url) && ctx.adapter.urlState(url) === 'pre_login') ctx.preLoginPolls += 1;
      else if (ctx.preLoginPolls < 2) ctx.preLoginPolls = 0;
      if (url && this.isAllowedUrl(ctx.adapter, url) && ctx.adapter.urlState(url) === 'post_login') {
        // Logged in without ever showing a sign-in page: a session was still open (perhaps
        // another login's, reached by a late client-side redirect). Nothing is read.
        if (ctx.preLoginPolls < 2) {
          this.cleared(ctx, 'page_moved_on');
          fail('session_open');
        }
        this.cleared(ctx, 'answered');
        await this.setStatus(ctx.run, ctx.step, { status: 'running' });
        await this.settle(ctx);
        return;
      }
      const left = deadline - this.clock.now();
      if (left <= 0) {
        this.cleared(ctx, 'timeout');
        fail('login_timeout');
      }
      await this.clock.sleep(Math.min(this.opts.pollMs, left), ctx.run.signal);
    }
  }

  // ---- the navigation loop --------------------------------------------------

  /** Classify, act once, re-read, until the goal's page is reached. Returns that page. */
  private async drive(ctx: StepCtx, goal: Goal): Promise<ParsedPage> {
    return (await this.driveRead(ctx, goal)).page;
  }

  /** As drive, returning the whole read (page, classification and state). */
  private async driveRead(ctx: StepCtx, goal: Goal): Promise<Read> {
    let recovered = false;
    // The last click and the page it was made on, so a click that changes nothing is not repeated.
    let lastClick: { selector: string; state: PageState; waited: boolean } | null = null;
    // Navigations the adapter asked for in this search for the goal's page (capped per search;
    // each URL is also loaded at most once per login, claimUrl); recoverUrl's one is counted apart,
    // by `recovered`.
    let navigates = 0;
    for (let round = 0; round < this.opts.maxRoundsPerStep; round++) {
      // Let a navigation in flight (the user pressed Enter on the page) finish before judging the page.
      await this.settle(ctx);
      const r = await this.read(ctx);
      const { page, c } = r;

      // Defence in depth: the engine itself stops on a security prompt, whatever the adapter returns.
      if (c.view === 'security_prompt') fail('security_prompt');
      if (c.notice === 'locked') fail('locked');
      if (c.notice === 'bad_credentials') fail('login_rejected');
      if (goal.kind === 'login' && c.passwordAccepted === true) await this.markAccepted(ctx);

      const tappedHere = ctx.tapped.get(docKey(r.state));
      const asked: Goal = goal.kind === 'login' ? { ...goal, tapped: tappedHere ? [...tappedHere] : [] } : goal;
      const next = ctx.adapter.next(asked, page, c);
      switch (next.type) {
        case 'click':
          if (lastClick && lastClick.selector === next.selector && SAME(lastClick.state, r.state) && lastClick.state.shape === r.state.shape) {
            // The same click on the same page did nothing (a blocked new tab, a refused or hover-only
            // target). Give a slow page the bounded response time once, then stop instead of clicking again.
            if (lastClick.waited) fail('layout_changed');
            lastClick.waited = true;
            await this.awaitResponse(ctx, r.state);
            continue;
          }
          {
            // However the page changes in between (a clock, a carousel, a toggle), one control is
            // clicked at most a few times on one document.
            const key = `${docKey(r.state)}|${next.selector}`;
            const repeat = ctx.lastClicked?.key === key && ctx.lastClicked.view === r.state.view;
            const count = repeat ? (ctx.clickCount.get(key) ?? 0) + 1 : 1;
            if (count > MAX_CLICKS_PER_DOC) fail('layout_changed');
            ctx.clickCount.set(key, count);
            ctx.lastClicked = { key, view: r.state.view };
          }
          lastClick = { selector: next.selector, state: r.state, waited: false };
          if (await this.perform(ctx, next, r.state)) {
            // Told to the adapter only once the host really clicked (a refused click is not a tap).
            if (!ctx.tapped.has(docKey(r.state))) ctx.tapped.set(docKey(r.state), new Set());
            (ctx.tapped.get(docKey(r.state)) as Set<string>).add(next.selector);
          }
          continue;
        case 'navigate':
          // A bank that keeps answering an adapter's navigation with a page that asks for it again
          // is stopped after a few loads, not maxRoundsPerStep rounds. The same URL is never loaded
          // twice in a login's session: a bank whose links are single-use (PNB) ends the session on
          // the second request. A navigation the host refused still counts (fails closed: a refusal
          // after the page script ran cannot prove nothing was requested).
          if (++navigates > MAX_NAVIGATES_PER_STEP) fail('layout_changed');
          this.claimUrl(ctx, next.url);
          await this.perform(ctx, next, r.state);
          continue;
        case 'waitFor':
          await this.perform(ctx, next, r.state);
          continue;
        case 'ready':
          if (goal.kind === 'login') await this.markAccepted(ctx);
          return r;
        case 'blocked': {
          if (next.reason === 'security_prompt') fail('security_prompt');
          if (next.reason === 'locked') fail('locked');
          if (next.reason === 'session_lost') fail('session_lost');
          // An unrecognized page during a read: go back to a known logged-in page once, then retry.
          const back = goal.kind !== 'login' && !recovered ? ctx.adapter.recoverUrl(c.layout) : null;
          if (!back) fail('layout_changed');
          // recoverUrl is a fixed address the adapter names (a bank home), not a link from a page, so it
          // is not claimed: each step may recover once.
          recovered = true;
          await this.perform(ctx, { type: 'navigate', url: back as string, label: `${ctx.adapter.displayName} home` }, r.state);
          continue;
        }
        case 'needs_user':
          if (next.kind === 'login') {
            if (goal.kind !== 'login') fail('session_lost');
            await this.handleLoginPage(ctx, r);
          } else {
            if (next.kind === 'otp' && goal.kind === 'login') await this.markAccepted(ctx);
            await this.handleCode(ctx, next.kind, r);
          }
          continue;
      }
    }
    return fail('layout_changed');
  }

  private async handleLoginPage(ctx: StepCtx, r: Read): Promise<void> {
    const { page, c } = r;
    const wrongCaptcha = c.notice === 'wrong_captcha';
    if (ctx.mode === 'user_types') {
      await this.waitOnPage(ctx, 'login', r.state, this.loginDeadline(ctx));
      return;
    }
    const form = ctx.adapter.loginForm(page, c);
    const present = form ? (['username', 'password'] as const).filter((k) => typeof form[k] === 'string' && form[k] !== '') : [];
    if (form && present.length > 0) ctx.sawLoginForm = true;
    if (!form || present.length === 0) {
      // Autofill or auto: a login page with nothing to fill or tap (a bank's "continue here"
      // or OTP-method page the adapter left to the person) waits for the person, in the same
      // login window, as user_types does.
      // Before any fill it is waited on too: a bank's hand-over page that then shows the app (a
      // session still open) ends as session_open below, never as a login.
      if (ctx.adapter.waitsOnLoginSteps === true) {
        // A page reached late in the login window (after a slow OTP) still gets a short grace.
        if (!ctx.graceUsed && this.clock.now() + LOGIN_STEP_GRACE_MS > this.loginDeadline(ctx)) {
          ctx.graceUsed = true;
          ctx.loginDeadline = this.clock.now() + LOGIN_STEP_GRACE_MS;
        }
        // Also ends when the bank draws the credential fields into this page after it loaded.
        const hasFields = (x: Read) => {
          const f = ctx.adapter.loginForm(x.page, x.c);
          return !!f && (!!f.username || !!f.password);
        };
        await this.waitOnPage(ctx, 'login', r.state, this.loginDeadline(ctx), hasFields);
        return;
      }
      return fail('layout_changed');
    }

    // Each credential field is filled once per step. A login page whose fields were all filled already
    // means the bank refused them, unless it says the CAPTCHA in the form was wrong. Never
    // re-submitting refused credentials avoids lockouts. A page with a field not yet filled is the
    // next page of a login spread over pages (PNB: User ID, then password).
    if (present.every((k) => ctx.credentialsFilled.has(k))) {
      // The bank accepted this step's password already (its OTP or verification step showed) and
      // then showed its sign-in form again (the person cancelled, the OTP expired): not a refusal,
      // and the password is not filled again either.
      if (ctx.accepted) fail('otp_timeout');
      if (!wrongCaptcha || !form.captcha) fail('login_rejected');
      if (ctx.mode === 'autofill') {
        // The user typed that CAPTCHA on the page; count it.
        ctx.captcha.attempts += 1;
        if (ctx.captcha.attempts >= this.captchaCap(ctx)) fail('captcha_wrong');
      }
    } else if (wrongCaptcha && !form.captcha) {
      fail('login_rejected');
    }

    // A bank that locks after a few refused tries: never submit the password once the tries the
    // app allows itself (limit - 1, counted across runs) are used. A CAPTCHA refused on the last
    // allowed try is the bank's refusal; otherwise the app stopped on its own.
    const withPassword = present.includes('password');
    const left = withPassword ? this.submitsLeft(ctx) : Infinity;
    if (left <= 0) fail(wrongCaptcha ? 'captcha_wrong' : 'login_blocked');
    // A bank that allows one Login tap per login (HDFC): a login page that would need another
    // tap ends the step before anything is filled on it, so no password waits there unsent.
    // layout_changed, not login_rejected: the bank did not refuse the login, the page needs
    // more taps than the adapter allows, so the login is not blocked as refused.
    const maxSubmits = ctx.adapter.maxLoginSubmits;
    if (ctx.mode === 'auto' && typeof maxSubmits === 'number' && Number.isInteger(maxSubmits) && maxSubmits >= 1 && ctx.loginSubmits >= maxSubmits) {
      fail('layout_changed');
    }

    let captchaValue: string | null = null;
    let onPageCaptcha = false;
    let state = r.state;
    if (form.captcha && ctx.mode === 'auto') {
      // Each CAPTCHA try in the login form submits the password again, so it is bounded by the submits left too.
      const cap = Number.isFinite(left) ? Math.min(this.captchaCap(ctx), ctx.captcha.attempts + left) : undefined;
      const length = form.captcha.length;
      const onPage = typeof length === 'number' && Number.isInteger(length) && length >= 1 && length <= 64 ? { input: form.captcha.input, length } : undefined;
      const got = await this.askCode(ctx, 'captcha', r, form.captcha.image, wrongCaptcha, cap, onPage);
      if (got === null) {
        // The user submitted the login page themselves: count it as a password submit.
        if (withPassword) await this.countPasswordSubmit(ctx);
        return;
      }
      // null: the person typed the CAPTCHA on the bank page, so the app types only the password.
      captchaValue = got.value;
      onPageCaptcha = got.value === null;
      state = got.state;
    }

    const fields: Array<[string, string | SecretRef, string, 'username' | 'password' | 'captcha']> = present.map((k) => [
      form[k] as string,
      secretRef(ctx.login.id, k),
      k === 'username' ? 'Fill username' : 'Fill password',
      k,
    ]);
    if (form.captcha && captchaValue !== null) fields.push([form.captcha.input, captchaValue, 'Fill CAPTCHA', 'captcha']);
    // A bank that answers Login in the same document (HDFC draws its OTP step over the sign-in
    // form): the view stays 'login', so the wait also ends once the adapter no longer reads the
    // page as a form to fill. Only for an adapter that waits on such a page (waitsOnLoginSteps):
    // for any other a login page with nothing to fill is layout_changed, so its wait stays as it was.
    const formGone = ctx.adapter.waitsOnLoginSteps === true ? (x: Read) => ctx.adapter.loginForm(x.page, x.c) === null : undefined;
    // Locked from the first value the app types until the bank answered the submit (autofill: until
    // the last field is in, since the person taps the bank's button there).
    const filled = await this.withPageLock(ctx, async () => {
      for (const [selector, value, label, key] of fields) {
        // A password the page draws only after the first step of its sign-in: wait for that step.
        if (key === 'password' && form.passwordStep && !(await this.awaitPasswordStep(ctx, form.passwordStep, state))) return false;
        const opts = key === 'password' ? { countPassword: true, shown: form.passwordStep?.shown } : {};
        const countedBefore = this.attemptsOf(ctx)?.ledger.refusedSubmits;
        const ok = await this.fillOnSamePage(ctx, state, selector, value, label, opts);
        if (!ok) {
          // The page changed under us; the next round looks at it again. With the CAPTCHA typed on the
          // bank page, the page was the person's to use, so the change may be their own submit with a
          // password they typed there: count it, as askCode's caller does when the page moves on.
          // (Not when fillOnSamePage already counted this try before the host refused it.)
          if (key === 'password' && onPageCaptcha && this.attemptsOf(ctx)?.ledger.refusedSubmits === countedBefore) await this.countPasswordSubmit(ctx);
          return false;
        }
      }
      // Marked only once every field of this page is in, as before: a page that changed mid-fill is filled again.
      for (const k of present) ctx.credentialsFilled.add(k);
      if (ctx.mode === 'autofill') return true;
      await this.submitOnce(
        ctx,
        state,
        form.submit,
        'Submit login',
        () => {
          ctx.loginSubmits += 1;
        },
        formGone,
      );
      return true;
    });
    if (filled && ctx.mode === 'autofill') await this.waitOnPage(ctx, 'login', state, this.loginDeadline(ctx), formGone);
  }

  /**
   * A sign-in whose password shows only after its first step (LoginForm.passwordStep): waits,
   * bounded, until the step shows on the page, then for its opening animation. Returns false when
   * the page moved on meanwhile (the next round looks at it). A step that never opens on the
   * unchanged page ends the login step as layout_changed before the password is counted or typed.
   */
  private async awaitPasswordStep(ctx: StepCtx, step: NonNullable<LoginForm['passwordStep']>, expect: PageState): Promise<boolean> {
    if (typeof step.shown !== 'string' || step.shown === '') fail('layout_changed');
    this.act(ctx, 'Wait for the password field');
    const open = await this.waitTraced(ctx, { kind: 'selector', selector: step.shown }, Math.min(PASSWORD_STEP_WAIT_MS, this.opts.userWaitMs), ctx.run.signal);
    if (!open) {
      await this.settle(ctx);
      if (!SAME((await this.read(ctx)).state, expect)) return false;
      fail('layout_changed');
    }
    const settle = typeof step.settleMs === 'number' && Number.isFinite(step.settleMs) ? Math.min(Math.max(0, step.settleMs), MAX_PASSWORD_STEP_SETTLE_MS) : 0;
    if (settle > 0) await this.clock.sleep(settle, ctx.run.signal);
    return true;
  }

  /** CAPTCHA tries per window: the engine's cap, lowered by the adapter when its bank needs fewer. */
  private captchaCap(ctx: StepCtx): number {
    const own = ctx.adapter.maxCaptchaAttempts;
    return typeof own === 'number' && Number.isInteger(own) && own >= 1 ? Math.min(own, this.opts.maxCaptchaAttempts) : this.opts.maxCaptchaAttempts;
  }

  private loginDeadline(ctx: StepCtx): number {
    return (ctx.loginDeadline ??= this.clock.now() + this.opts.userWaitMs);
  }

  /** OTP or CAPTCHA on its own page. */
  private async handleCode(ctx: StepCtx, kind: 'otp' | 'captcha', r: Read): Promise<void> {
    const { page, c } = r;
    const state = kind === 'otp' ? ctx.otp : ctx.captcha;
    if (ctx.mode === 'user_types') {
      const deadline = (state.deadline ??= this.clock.now() + this.opts.userWaitMs);
      await this.waitOnPage(ctx, kind, r.state, deadline);
      return;
    }
    const captcha = kind === 'captcha' ? ctx.adapter.captchaForm(page, c) : null;
    const form = kind === 'otp' ? ctx.adapter.otpForm(page, c) : captcha;
    if (!form) return fail('layout_changed');
    const wrong = kind === 'otp' ? c.notice === 'wrong_otp' : c.notice === 'wrong_captcha';
    const got = await this.askCode(ctx, kind, r, captcha?.image, wrong);
    // A code on its own page is always asked in the app (no on-page fallback is offered here).
    if (got === null || got.value === null) return;

    const value = got.value;
    const ok = await this.withPageLock(ctx, async () => {
      if (!(await this.fillOnSamePage(ctx, got.state, form.input, value, kind === 'otp' ? 'Fill OTP' : 'Fill CAPTCHA'))) return false;
      if (ctx.mode !== 'autofill') await this.submitOnce(ctx, got.state, form.submit, kind === 'otp' ? 'Submit OTP' : 'Submit CAPTCHA');
      return true;
    });
    if (ok && ctx.mode === 'autofill') await this.waitOnPage(ctx, kind, got.state, state.deadline ?? this.clock.now() + this.opts.userWaitMs);
  }

  /**
   * Gets an OTP or CAPTCHA value from the user, with the page state it applies
   * to, or null when the user submitted on the bank page instead (that counts as
   * a submission). OTP: one submission; seeing the OTP page again after any
   * submission, or a wrong-OTP notice, fails at once (otp_wrong). CAPTCHA: up
   * to maxCaptchaAttempts submissions in one 5-minute window, which opens at
   * the first prompt and is shared by every try.
   */
  private async askCode(
    ctx: StepCtx,
    kind: 'otp' | 'captcha',
    r: Read,
    imageSelector: string | undefined,
    wrongNotice: boolean,
    /** A lower CAPTCHA cap for this ask (a login form whose every try submits the password). */
    captchaMax?: number,
    /**
     * A CAPTCHA in a login form whose length is known: when its picture cannot be copied into the
     * app, the person types it on the bank page instead (value null in the result).
     */
    onPage?: { input: string; length: number },
  ): Promise<{ value: string | null; state: PageState } | null> {
    const state = kind === 'otp' ? ctx.otp : ctx.captcha;
    const max = kind === 'otp' ? 1 : Math.min(this.captchaCap(ctx), captchaMax ?? Infinity);
    if (kind === 'otp' && (wrongNotice || state.attempts > 0)) fail('otp_wrong');
    if (kind === 'captcha' && state.attempts >= max) fail('captcha_wrong');
    const deadline = (state.deadline ??= this.clock.now() + this.opts.userWaitMs);
    const timeoutCode: ErrorCode = kind === 'otp' ? 'otp_timeout' : 'captcha_timeout';

    for (let ask = 0; ; ask++) {
      if (this.clock.now() >= deadline) fail(timeoutCode);
      if (ask > 0) {
        // A blank or repeated answer: pause before asking again so a stuck autofill source cannot spin.
        await this.clock.sleep(Math.min(this.opts.pollMs, Math.max(0, deadline - this.clock.now())), ctx.run.signal);
        if (this.clock.now() >= deadline) fail(timeoutCode);
      }
      let image: PromptRequest['image'];
      if (imageSelector) {
        try {
          image = await this.host.captureRect(imageSelector, ctx.run.signal);
        } catch (e) {
          if (isAbortError(e) || ctx.run.signal.aborted) throw e;
          // The picture could not be copied (missing, not drawn, not a PNG, the copy failed). Nothing
          // was typed. With a known length the person types the CAPTCHA on the bank page; else stop.
          if (kind !== 'captcha' || !onPage) return fail('layout_changed');
          return this.captchaOnPage(ctx, r, onPage, state, max, deadline);
        }
      }
      const req: PromptRequest = {
        runId: ctx.run.run.id,
        stepId: ctx.step.id,
        bankLoginId: ctx.login.id,
        kind,
        attempt: state.attempts + 1,
        maxAttempts: max,
        deadline,
        image,
      };
      await this.needsUser(ctx, kind, true, req.attempt, max, deadline, image);
      let result: WaitOutcome;
      try {
        result = await this.raceUser(ctx, req, r.state);
      } catch (e) {
        this.cleared(ctx, 'cancelled'); // close the prompt in the UI whatever went wrong
        throw e;
      }
      switch (result.outcome) {
        case 'timeout':
          this.cleared(ctx, 'timeout');
          return fail(timeoutCode);
        case 'skipped':
          this.cleared(ctx, 'skipped');
          return fail('user_skipped');
        case 'page_moved_on': {
          this.cleared(ctx, 'page_moved_on');
          await this.setStatus(ctx.run, ctx.step, { status: 'running' });
          await this.settle(ctx);
          const now = await this.read(ctx);
          // The user asked the bank for a new code on the page: not a submission, ask again in the same window.
          if (now.c.view === r.c.view && now.c.notice === 'code_resent') {
            r = now;
            imageSelector = kind === 'captcha' ? (ctx.adapter.captchaForm(now.page, now.c)?.image ?? imageSelector) : undefined;
            continue;
          }
          state.attempts += 1; // The user submitted on the bank page
          return null;
        }
        case 'answered': {
          const value = result.value.trim();
          // The same value as the last submit, an empty one, or one with a line break is never submitted.
          if (!value || value === state.lastValue || /[\r\n]/.test(value)) continue;
          this.cleared(ctx, 'answered');
          await this.setStatus(ctx.run, ctx.step, { status: 'running' });
          // Let any navigation the user started on the page finish, then make sure it is still the same page.
          await this.settle(ctx);
          const now = await this.read(ctx);
          if (!SAME(now.state, r.state)) {
            state.attempts += 1;
            return null;
          }
          state.attempts += 1;
          state.lastValue = value;
          return { value, state: now.state };
        }
      }
    }
  }

  /**
   * The CAPTCHA in a login form, typed by the person on the bank page because its picture could
   * not be copied into the app. The UI shows "The CAPTCHA goes on the bank page" and hands the page
   * to the person. Nothing is typed by the app until the field holds `length` characters (the host
   * reads only whether it does, never the value); then the same page is returned and the caller
   * types the password and taps Log In. The page changing first (the person submitted, or asked
   * for a new CAPTCHA) counts as a submission (null), as in askCode. Shares askCode's window.
   */
  private async captchaOnPage(
    ctx: StepCtx,
    r: Read,
    onPage: { input: string; length: number },
    state: CodeState,
    max: number,
    deadline: number,
  ): Promise<{ value: null; state: PageState } | null> {
    // The person must not tap Log In here: the password is not in yet, and each submit counts.
    await this.needsUser(ctx, 'captcha', false, state.attempts + 1, max, deadline, undefined, true);
    // A field already full when asked (a CAPTCHA the page kept from the last try) is not taken:
    // it is accepted only after it was seen not full, so a new CAPTCHA was typed after this ask.
    let seenNotFull = false;
    for (;;) {
      const left = deadline - this.clock.now();
      if (left <= 0) {
        this.cleared(ctx, 'timeout');
        fail('captcha_timeout');
      }
      // null: the wait could not run, so the field was not observed either way.
      let filled: boolean | null;
      try {
        filled = await this.host.waitFor({ kind: 'filled', selector: onPage.input, minLength: onPage.length }, Math.min(this.opts.pollMs, left), ctx.run.signal);
      } catch (e) {
        if (isAbortError(e) || ctx.run.signal.aborted) {
          this.cleared(ctx, 'cancelled');
          throw e;
        }
        // A wait that could not run (the field selector refused, the window closed): look at the page.
        filled = null;
        if (e instanceof TargetRefusedError) {
          this.cleared(ctx, 'cancelled');
          fail('layout_changed');
        }
        await this.clock.sleep(Math.min(this.opts.pollMs, Math.max(0, deadline - this.clock.now())), ctx.run.signal);
      }
      let now: Read;
      try {
        now = await this.read(ctx, ctx.run.signal, false);
      } catch (e) {
        if (isAbortError(e) || ctx.run.signal.aborted) {
          this.cleared(ctx, 'cancelled');
          throw e;
        }
        if (e instanceof StepFailure) {
          // A page the engine cannot use: the main loop reads it again and decides.
          this.cleared(ctx, 'page_moved_on');
          state.attempts += 1;
          return null;
        }
        // Transient host error: pause, then keep waiting.
        await this.clock.sleep(Math.min(this.opts.pollMs, Math.max(0, deadline - this.clock.now())), ctx.run.signal);
        continue;
      }
      if (!SAME(now.state, r.state)) {
        this.cleared(ctx, 'page_moved_on');
        await this.setStatus(ctx.run, ctx.step, { status: 'running' });
        state.attempts += 1; // The person submitted on the bank page
        return null;
      }
      if (filled === false) seenNotFull = true;
      else if (filled === true && seenNotFull) {
        this.cleared(ctx, 'answered');
        await this.setStatus(ctx.run, ctx.step, { status: 'running' });
        state.attempts += 1;
        return { value: null, state: now.state };
      } else if (filled === true) {
        // Full, but not yet seen empty: the wait answers at once, so pause before looking again.
        await this.clock.sleep(Math.min(this.opts.pollMs, Math.max(0, deadline - this.clock.now())), ctx.run.signal);
      }
    }
  }

  /**
   * Races the in-app prompt (typed or SMS autofill), the page changing (the user
   * answered on the bank page), the deadline, and a run cancel.
   */
  private async raceUser(ctx: StepCtx, req: PromptRequest, start: PageState): Promise<WaitOutcome> {
    const ac = new AbortController();
    const runSignal = ctx.run.signal;
    const onRunAbort = () => ac.abort();
    let onCancel: (() => void) | null = null;
    if (runSignal.aborted) throw abortError();
    runSignal.addEventListener('abort', onRunAbort, { once: true });
    const quiet = <T>(p: Promise<T>): Promise<T> =>
      p.catch((e) => {
        if (ac.signal.aborted) return new Promise<T>(() => undefined);
        throw e;
      });
    try {
      const answer = quiet(
        this.prompter.request(req, ac.signal).then(
          (value): WaitOutcome => ({ outcome: 'answered', value: String(value) }),
          (e): WaitOutcome => {
            if (ac.signal.aborted) throw e;
            return { outcome: 'skipped' };
          },
        ),
      );
      const moved = quiet(this.pollUntilPageChanges(ctx, start, ac.signal).then((): WaitOutcome => ({ outcome: 'page_moved_on' })));
      const timeout = quiet(
        this.clock.sleep(Math.max(0, req.deadline - this.clock.now()), ac.signal).then((): WaitOutcome => ({ outcome: 'timeout' })),
      );
      const cancelled = new Promise<never>((_, reject) => {
        onCancel = () => reject(abortError());
        runSignal.addEventListener('abort', onCancel, { once: true });
      });
      cancelled.catch(() => undefined);
      return await Promise.race([answer, moved, timeout, cancelled]);
    } finally {
      runSignal.removeEventListener('abort', onRunAbort);
      if (onCancel) runSignal.removeEventListener('abort', onCancel);
      ac.abort();
    }
  }

  /** Resolves once the page is no longer `start`: a new document, another view, or a new notice. */
  private async pollUntilPageChanges(ctx: StepCtx, start: PageState, signal: AbortSignal): Promise<void> {
    for (;;) {
      await this.clock.sleep(this.opts.pollMs, signal);
      try {
        const now = await this.read(ctx, signal, false);
        if (!SAME(now.state, start)) return;
      } catch (e) {
        if (signal.aborted) throw e;
        if (e instanceof StepFailure) return; // let the main loop see the new page and decide
        // transient host error: keep polling
      }
    }
  }

  /**
   * Waits for the user to act on the bank page (user_types and autofill). It
   * ends when the page is no longer `start`. Before login in user_types only
   * the native URL and load id are read, so nothing is injected.
   */
  private async waitOnPage(ctx: StepCtx, kind: NeedsUserKind, start: PageState, deadline: number, until?: (r: Read) => boolean): Promise<void> {
    await this.needsUser(ctx, kind, false, 1, 1, deadline);
    const startUrl = await this.focusedUrl(ctx);
    const urlOnly = ctx.mode === 'user_types' && (!startUrl || ctx.adapter.urlState(startUrl) !== 'post_login');
    for (;;) {
      const left = deadline - this.clock.now();
      if (left <= 0) {
        this.cleared(ctx, 'timeout');
        fail(kind === 'otp' ? 'otp_timeout' : kind === 'captcha' ? 'captcha_timeout' : 'login_timeout');
      }
      await this.clock.sleep(Math.min(this.opts.pollMs, left), ctx.run.signal);
      if (urlOnly) {
        const url = await this.focusedUrl(ctx);
        const st = url && this.isAllowedUrl(ctx.adapter, url) ? ctx.adapter.urlState(url) : 'unknown';
        if (st === 'security_prompt') {
          this.cleared(ctx, 'page_moved_on');
          fail('security_prompt');
        }
        if (st === 'post_login') break;
      } else {
        try {
          const now = await this.read(ctx, ctx.run.signal, false);
          if (!SAME(now.state, start) || until?.(now)) break;
        } catch (e) {
          if (e instanceof StepFailure) break;
          if (ctx.run.signal.aborted) throw e;
        }
      }
    }
    this.cleared(ctx, 'page_moved_on');
    await this.setStatus(ctx.run, ctx.step, { status: 'running' });
  }

  /**
   * Types into one field, but only on the page the engine decided on: it lets
   * any navigation settle, re-reads, requires the same document, view and
   * notice, and passes a guard so the host refuses if the page changes before
   * it types (a redirect cannot receive a credential). Returns false, without
   * typing, when the page changed (the accidental-Enter case).
   *
   * `countPassword`: the field is the password of a bank with an attempt-lock limit. The submit
   * is counted after the page passed every check here and before the host is asked, and taken
   * back when the host refused before typing. `shown`: the password step's selector
   * (LoginForm.passwordStep), which must match on the page it types into.
   */
  private async fillOnSamePage(
    ctx: StepCtx,
    expect: PageState,
    selector: string,
    value: string | SecretRef,
    label: string,
    opts: { countPassword?: boolean; shown?: string } = {},
  ): Promise<boolean> {
    await this.settle(ctx);
    const now = await this.read(ctx);
    if (!SAME(now.state, expect)) return false;
    const el = now.page.doc.querySelector(selector);
    if (!el || !isTargetActionable(el)) fail('layout_changed');
    if (opts.shown !== undefined && !now.page.doc.querySelector(opts.shown)) fail('layout_changed');
    // Counted before the password is typed: once it is in the page any tap or Enter submits it.
    const wasCounted = ctx.passwordCounted;
    if (opts.countPassword) await this.countPasswordSubmit(ctx);
    this.act(ctx, label);
    try {
      await this.host.fill(selector, value, this.guard(ctx, now.state), ctx.run.signal);
    } catch (e) {
      // Refused before anything was typed: the vault could not give the password (locked, or the
      // row unreadable), the bank page was not on screen, or the field is missing or not drawn. No
      // password reached the page, so the count is taken back. Any other failure keeps it: a lost
      // bridge or an abort while the host typed, and PageChangedError too, since native also
      // reports a script result lost to a navigation that way, which can come after the typing.
      if (opts.countPassword && (e instanceof SecretUnavailableError || e instanceof NotOnScreenError || e instanceof TargetRefusedError || e instanceof PageLockError)) {
        await this.uncountPasswordSubmit(ctx, wasCounted);
      }
      if (!(e instanceof PageChangedError)) throw e;
      // The host refused on a page that did not change: a blocker showed. Stop rather than
      // resolve and offer the secret again and again. Presence is enough here, on purpose: the
      // host already judged on the real layout that a blocker shows (SAME covers the document and
      // any navigation, so nothing else refuses on an unchanged page), and the markup cannot
      // overrule it without retrying, and counting a password submit, under a showing prompt.
      const after = await this.read(ctx);
      if (SAME(after.state, now.state) && ctx.adapter.blockers.some((b) => after.page.doc.querySelector(b))) fail('layout_changed');
      return false;
    }
    return true;
  }

  /**
   * Clicks submit only if the same page is still showing and the button is showing and enabled.
   * `beforeClick` runs right before the host is asked to click (a click the host then refuses is
   * still counted: counting errs toward fewer taps).
   */
  private async submitOnce(
    ctx: StepCtx,
    expect: PageState,
    submit: string,
    label: string,
    beforeClick?: () => void,
    answered?: (r: Read) => boolean,
  ): Promise<void> {
    await this.settle(ctx);
    const now = await this.read(ctx);
    if (!SAME(now.state, expect)) return; // The user already submitted on the page
    const btn = now.page.doc.querySelector(submit);
    if (!btn || !isTargetActionable(btn)) fail('layout_changed');
    this.act(ctx, label);
    beforeClick?.();
    try {
      await this.host.click(submit, this.guard(ctx, now.state), ctx.run.signal);
    } catch (e) {
      if (e instanceof PageChangedError) return;
      throw e;
    }
    await this.settle(ctx);
    await this.awaitResponse(ctx, now.state, answered);
  }

  /**
   * A bank that checks a submit by XHR keeps the same page for a while. Wait
   * (bounded) for the page to change before judging the submit, so a slow
   * check is not taken for a refusal. `answered`: the page shows the bank's
   * answer although the document and view are the same.
   */
  private async awaitResponse(ctx: StepCtx, before: PageState, answered?: (r: Read) => boolean): Promise<void> {
    const end = this.clock.now() + this.opts.submitResponseMs;
    for (;;) {
      try {
        const now = await this.read(ctx, ctx.run.signal, false);
        if (!SAME(now.state, before) || answered?.(now)) return;
      } catch (e) {
        if (e instanceof StepFailure) return;
        throw e;
      }
      const left = end - this.clock.now();
      if (left <= 0) return;
      await this.clock.sleep(Math.min(this.opts.pollMs, left), ctx.run.signal);
    }
  }

  /** Records that the engine will load `url` in this login's session; a second time fails the step. */
  private claimUrl(ctx: StepCtx, url: string): void {
    const key = `${ctx.login.id} ${url}`;
    if (ctx.run.navigated.has(key)) fail('layout_changed');
    ctx.run.navigated.add(key);
  }

  /**
   * Waits, on the host's window state alone (no script), until the focused window has left the
   * document `at` (a new request or a new document). False after submitResponseMs without that.
   */
  private async awaitLeft(ctx: StepCtx, at: PageState): Promise<boolean> {
    const end = this.clock.now() + this.opts.submitResponseMs;
    for (;;) {
      const focused = (await this.host.windows(ctx.run.signal)).find((w) => w.focused);
      if (!focused || focused.loadId !== at.loadId || focused.navSeq !== at.navSeq) return true;
      const left = end - this.clock.now();
      if (left <= 0) return false;
      await this.clock.sleep(Math.min(NAV_POLL_MS, left), ctx.run.signal);
    }
  }

  /** Returns whether the host acted (false: it refused because the page changed or a blocker showed). */
  private async perform(ctx: StepCtx, action: Action, at: PageState): Promise<boolean> {
    switch (action.type) {
      case 'click': {
        this.act(ctx, `Click "${safeLabel(action.label)}"`);
        let acted = true;
        try {
          // A click's own blockers (a tap inside the one dialog the adapter's blockers refuse), never none.
          const own = Array.isArray(action.blockers) && action.blockers.length > 0 ? action.blockers : undefined;
          await this.host.click(action.selector, this.guard(ctx, at, own), ctx.run.signal);
        } catch (e) {
          if (!(e instanceof PageChangedError)) throw e;
          acted = false;
        }
        await this.settle(ctx);
        return acted;
      }
      case 'navigate':
        this.assertAllowedUrl(ctx.adapter, action.url);
        this.act(ctx, `Open ${safeLabel(action.label)}`);
        try {
          await this.host.navigate(action.url, this.guard(ctx, at), ctx.run.signal);
        } catch (e) {
          if (!(e instanceof PageChangedError)) throw e;
          await this.settle(ctx);
          return false;
        }
        // The host may report idle before the bank's request is even under way: never read (and act
        // on) the document the navigation was asked on again. A page that never leaves fails the step.
        if (!(await this.awaitLeft(ctx, at))) fail('layout_changed');
        await this.settle(ctx);
        return true;
      case 'waitFor':
        this.act(ctx, `Wait for ${safeLabel(action.label)}`);
        await this.waitTraced(ctx, action.condition, Math.min(action.timeoutMs, this.opts.userWaitMs), ctx.run.signal);
        return true;
    }
  }

  // ---- reads ----------------------------------------------------------------

  private async doRead(ctx: StepCtx, account: AccountTarget): Promise<void> {
    const kind = ctx.step.kind;
    const goal: Goal = kind === 'fds' ? { kind: 'fds', account } : { kind: 'balance', account };
    // FDs that name no account go to the one account marked as having FDs; with two marked, never guess.
    if (kind === 'fds' && ctx.adapter.fdsUnlinked && ctx.login.accounts.filter((a) => a.hasFds).length > 1) {
      fail('fd_owner_ambiguous');
    }
    // FDs that name no account are trusted to be this login's only if the page showed one of its
    // accounts: when every balance read of the login found none, the bank is showing someone else.
    if (kind === 'fds' && ctx.adapter.fdsUnlinked) {
      const balances = ctx.run.steps.filter((s) => s.bankLoginId === ctx.login.id && s.kind === 'balance' && (s.status === 'done' || s.status === 'failed'));
      if (balances.length > 0 && balances.every((s) => s.errorCode === 'account_not_found')) fail('account_not_found');
    }
    const r = await this.driveRead(ctx, goal);
    const page = r.page;
    const progress = this.progress(ctx.run, account.id);
    if (kind === 'balance') {
      const reads = ctx.adapter.extractAccounts(page);
      const match = reads.find((r) => r.last4 === account.last4 && (r.kind === null || r.kind === account.kind));
      if (!match) return fail('account_not_found');
      if (typeof match.balance !== 'number' || !Number.isFinite(match.balance)) fail('layout_changed');
      progress.balance = match.balance;
    } else if (ctx.adapter.fdDetails) {
      progress.fds = await this.readFdDetails(ctx, goal, account, r);
    } else {
      // Rebuilt from known keys only, so nothing else an adapter returns (such as page text) reaches the sink.
      progress.fds = ctx.adapter.fdPages ? await this.readFdPages(ctx, goal, account, r) : ctx.adapter.extractFds(page, account).map(cleanFd);
    }
    progress.stepIds.push(ctx.step.id);
  }

  /**
   * A paged FD list: read each page in turn, from the first, until the pages add up to the list's
   * total. Every page must start right after the last one and show exactly its own rows; anything
   * else is layout_changed: a part of the FDs is never saved as all of them.
   */
  private async readFdPages(ctx: StepCtx, goal: Goal, account: AccountTarget, first: Read): Promise<FdRead[]> {
    const pager = ctx.adapter.fdPages as FdPager;
    const valid = (p: FdPagePosition | null, total?: number): p is FdPagePosition =>
      !!p && [p.from, p.to, p.total].every((n) => Number.isInteger(n)) && p.from >= 1 && p.to >= p.from && p.to <= p.total &&
      (total === undefined || p.total === total);
    let at = first;
    let pos = pager.position(at.page);
    const fds = ctx.adapter.extractFds(at.page, account).map(cleanFd);
    if (pos === null) return fds;
    if (!valid(pos) || pos.from !== 1 || pos.total > MAX_FD_DETAILS || fds.length !== pos.to - pos.from + 1) fail('layout_changed');
    const total = pos.total;
    while (pos.to < total) {
      const want = pos.to + 1;
      const click = pager.next(at.page);
      if (!click || click.type !== 'click') return fail('layout_changed');
      const el = at.page.doc.querySelector(click.selector);
      if (!el || !isTargetActionable(el)) fail('layout_changed');
      await this.perform(ctx, click, at.state);
      // The next page is drawn in place (same document and view): wait, bounded, for its rows.
      await this.awaitResponse(ctx, at.state, (x) => pager.position(x.page)?.from === want);
      at = await this.driveRead(ctx, goal);
      const p = pager.position(at.page);
      if (!valid(p, total) || p.from !== want) return fail('layout_changed');
      const more = ctx.adapter.extractFds(at.page, account).map(cleanFd);
      if (more.length !== p.to - p.from + 1) fail('layout_changed');
      fds.push(...more);
      pos = p;
    }
    if (fds.length !== total) fail('layout_changed');
    return fds;
  }

  /**
   * One detail page per FD: list the rows on the FD list page, then for each
   * row come back to that page, check the row is still the same, open it,
   * require an FD detail page, and read its maturity date. Any surprise is
   * layout_changed: a half-read FD list is never saved.
   */
  private async readFdDetails(ctx: StepCtx, goal: Goal, account: AccountTarget, first: Read): Promise<FdRead[]> {
    const reader = ctx.adapter.fdDetails as FdDetailReader;
    const rows = reader.list(first.page, account);
    if (!Array.isArray(rows) || rows.length > MAX_FD_DETAILS) fail('layout_changed');
    for (const row of rows) {
      if (typeof row.ref !== 'string' || !FD_REF.test(row.ref) || !validAmount(row.principal)) fail('layout_changed');
      if (row.last4 !== undefined && (typeof row.last4 !== 'string' || !LAST4.test(row.last4))) fail('layout_changed');
    }
    // Two rows with one key would open the same detail page twice.
    if (new Set(rows.map((x) => x.ref)).size !== rows.length) fail('layout_changed');
    const sameRow = (x: FdRow | undefined, row: FdRow) =>
      !!x && sameAmount(x.principal, row.principal) && (x.last4 ?? null) === (row.last4 ?? null);
    const out: FdRead[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const at = i === 0 ? first : await this.driveRead(ctx, goal);
      // The list must still show this row unchanged under its key (rows can move between visits).
      const now = reader.list(at.page, account);
      if (!Array.isArray(now) || !sameRow(now.find((x) => x.ref === row.ref), row)) fail('layout_changed');
      const open = reader.open(at.page, row.ref);
      if (!open || open.type !== 'click') return fail('layout_changed');
      const el = at.page.doc.querySelector(open.selector);
      if (!el || !isTargetActionable(el)) fail('layout_changed');
      await this.perform(ctx, open, at.state);
      let d = await this.read(ctx);
      if (SAME(d.state, at.state)) {
        // A detail view loaded by XHR: give it the bounded response time before judging.
        await this.awaitResponse(ctx, at.state);
        d = await this.read(ctx);
      }
      if (d.c.view === 'security_prompt') fail('security_prompt');
      if (d.c.notice === 'locked') fail('locked');
      if (d.c.view === 'login') fail('session_lost');
      // A dialog or prompt on the detail page stops the read before anything is taken from it; on
      // any other page only the bank saying the session ended changes the code.
      const verdict = ctx.adapter.next(goal, d.page, d.c);
      if (d.c.view !== 'fd_detail') fail(verdict.type === 'blocked' && verdict.reason === 'session_lost' ? 'session_lost' : 'layout_changed');
      if (verdict.type === 'blocked') {
        const reasons = { security_prompt: 'security_prompt', locked: 'locked', session_lost: 'session_lost', unknown_page: 'layout_changed' } as const;
        fail(reasons[verdict.reason]);
      }
      const detail = reader.read(d.page);
      if (detail.principal !== undefined && !sameAmount(detail.principal, row.principal)) fail('layout_changed');
      if (row.last4 !== undefined && detail.last4 !== undefined && detail.last4 !== row.last4) fail('layout_changed');
      // The detail page's own deposit amount, when the adapter reads one, is the principal saved.
      out.push(cleanFd({ principal: ('depositAmount' in detail ? detail.depositAmount : row.principal) as number, maturityDate: detail.maturityDate }));
    }
    return out;
  }

  private progress(rs: RunState, accountId: string): AccountProgress {
    let p = rs.accounts.get(accountId);
    if (!p) {
      p = { stepIds: [], saved: false };
      rs.accounts.set(accountId, p);
    }
    return p;
  }

  private async saveAccount(ctx: StepCtx, account: AccountTarget): Promise<void> {
    const p = this.progress(ctx.run, account.id);
    if (p.balance === undefined && p.fds === undefined) return;
    try {
      await this.sink.saveAccount(
        { runId: ctx.run.run.id, bankLoginId: ctx.login.id, accountId: account.id, balance: p.balance, fds: p.fds },
        ctx.run.signal,
      );
    } catch (e) {
      // Only the sink's own reason is stored; any other error says nothing safe to keep.
      const code: ErrorCode = e instanceof SaveError ? e.code : 'save_failed';
      // Earlier steps of this account read fine but nothing was stored: mark them failed so a retry reads them again.
      for (const id of p.stepIds) {
        const s = ctx.run.steps.find((x) => x.id === id);
        if (s && s.id !== ctx.step.id && s.status === 'done') await this.finishStep(ctx.run, s, 'failed', code);
      }
      fail(code);
    }
    p.saved = true;
    ctx.run.emit({
      type: 'account_saved',
      at: this.clock.now(),
      runId: ctx.run.run.id,
      accountId: account.id,
      last4: account.last4,
      ...(p.balance !== undefined ? { balance: p.balance } : {}),
      ...(p.fds !== undefined ? { fdCount: p.fds.length } : {}),
    });
  }

  /** Saves what an account read before a later step of it failed. Errors were already recorded. */
  private async saveAccountQuietly(ctx: StepCtx, account: AccountTarget): Promise<void> {
    const p = this.progress(ctx.run, account.id);
    if (p.saved || (p.balance === undefined && p.fds === undefined)) return;
    try {
      await this.saveAccount(ctx, account);
    } catch (e) {
      if (e instanceof RefreshStoreError) throw e;
      // saveAccount already marked the reading steps failed.
    }
  }

  // ---- host helpers -----------------------------------------------------------

  /**
   * Snapshots the focused window and classifies it. A new tab the bank opened
   * is followed first. A tab still on about:blank is given time to load.
   */
  private async read(ctx: StepCtx, signal: AbortSignal = ctx.run.signal, follow = true): Promise<Read> {
    if (follow) await this.followNewWindows(ctx, signal);
    let snap = await this.snapshotLoaded(ctx, signal);
    for (let i = 0; i < 3 && snap.url === 'about:blank'; i++) {
      await this.waitTraced(ctx, { kind: 'idle' }, this.opts.settleMs, signal);
      snap = await this.snapshotLoaded(ctx, signal);
    }
    // The bank's own maintenance page (a redirect the host let through): the bank is down.
    if (isMaintenancePage(ctx.adapter, snap.url)) {
      this.tracePage(ctx, snap.url, null, null);
      fail('bank_maintenance');
    }
    if (!this.isAllowedUrl(ctx.adapter, snap.url)) {
      this.tracePage(ctx, snap.url, null, null);
      fail('unexpected_origin');
    }
    const page: ParsedPage = { url: snap.url, title: snap.title, doc: this.parseHtml(snap.html) };
    const c = ctx.adapter.classify(page);
    this.tracePage(ctx, snap.url, c.view, c.notice ?? null);
    return {
      page,
      c,
      state: { loadId: snap.loadId, navSeq: snap.navSeq, view: c.view, notice: c.notice, origin: originOf(snap.url) as string, shape: shapeOf(page.doc) },
    };
  }

  /**
   * Snapshots the focused window once its page is there. The host refuses to read a window that is
   * still loading (PageChangedError, after its own short wait); a bank page that is slow to arrive
   * (PNB's login page can take a minute or more) is waited for,
   * bounded by pageLoadMs, with the bar saying so, instead of failing the step as host_error. A page
   * that never arrives fails the step as page_not_loaded. Nothing is typed or tapped meanwhile.
   */
  private async snapshotLoaded(ctx: StepCtx, signal: AbortSignal): Promise<PageSnapshot> {
    // Timed from the host's first refusal (its own short wait before refusing is not counted).
    let since: number | null = null;
    for (;;) {
      try {
        const snap = await this.host.snapshot(signal);
        // The page came after all: a later slow page of this step gets its own wait.
        ctx.pageLoadTimedOut = false;
        return snap;
      } catch (e) {
        if (!(e instanceof PageChangedError) || signal.aborted) throw e;
      }
      if (ctx.pageLoadTimedOut || ctx.pageLoadMs <= 0) fail('page_not_loaded');
      if (since === null) {
        since = this.clock.now();
        this.act(ctx, `Wait for ${ctx.adapter.displayName}'s page to load`);
        ctx.run.emit({ type: 'diag_page', at: since, runId: ctx.run.run.id, stepId: ctx.step.id, page: null, view: null, notice: null, loading: true });
      }
      const left = ctx.pageLoadMs - (this.clock.now() - since);
      if (left <= 0) {
        ctx.pageLoadTimedOut = true;
        fail('page_not_loaded');
      }
      await this.waitTraced(ctx, { kind: 'idle' }, Math.min(left, this.opts.settleMs), signal);
    }
  }

  /**
   * The bank opened a new tab (PNB does after login): switch to the newest one
   * on the bank's origins. A tab on any other site is left alone. A window is
   * remembered as seen only once handled, so a failed switch is tried again.
   */
  private async followNewWindows(ctx: StepCtx, signal: AbortSignal, checkOld = true): Promise<string | null> {
    const wins = await this.host.windows(signal);
    const fresh = wins.filter((w) => !ctx.run.knownWindows.has(w.id));
    const bankTabs = fresh.filter((w) => w.url === 'about:blank' || this.isAllowedUrl(ctx.adapter, w.url));
    for (const w of fresh) if (!bankTabs.includes(w)) ctx.run.knownWindows.add(w.id);
    const target = bankTabs[bankTabs.length - 1];
    if (target && checkOld) {
      // Before leaving the current tab, make sure the bank did not put its security prompt there.
      const current = wins.find((w) => w.focused);
      if (current && this.isAllowedUrl(ctx.adapter, current.url)) {
        const snap = await this.snapshotLoaded(ctx, signal);
        const c = ctx.adapter.classify({ url: snap.url, title: snap.title, doc: this.parseHtml(snap.html) });
        if (c.view === 'security_prompt') fail('security_prompt');
      }
    }
    if (!target && !wins.some((w) => w.focused)) {
      const back = await this.refocus(ctx, wins, signal);
      if (back) return back;
    }
    if (target) {
      this.act(ctx, 'Switch to the new bank tab');
      await this.host.focusWindow(target.id, signal);
      for (const w of bankTabs) ctx.run.knownWindows.add(w.id);
      await this.waitTraced(ctx, { kind: 'idle' }, this.opts.settleMs, signal);
      return target.url;
    }
    return wins.find((w) => w.focused)?.url ?? null;
  }

  /** The focused window's URL, read natively (no script). Follows a new bank tab first. */
  private async focusedUrl(ctx: StepCtx): Promise<string | null> {
    // Native only: the old tab is not read here (user_types before login).
    await this.followNewWindows(ctx, ctx.run.signal, false);
    const wins = await this.host.windows(ctx.run.signal);
    const focused = wins.find((w) => w.focused);
    // The host refused a redirect to the bank's maintenance page there (or let one through).
    if (focused && (focused.maintenance === true || isMaintenancePage(ctx.adapter, focused.url))) fail('bank_maintenance');
    return focused?.url ?? null;
  }

  /** The focused tab closed itself (a popup): go back to the newest bank tab. Native calls only. */
  private async refocus(ctx: StepCtx, wins: WindowInfo[], signal: AbortSignal): Promise<string | null> {
    const back = [...wins].reverse().find((w) => this.isAllowedUrl(ctx.adapter, w.url));
    if (!back) return null;
    this.act(ctx, 'Return to the bank tab');
    await this.host.focusWindow(back.id, signal);
    return back.url;
  }

  /** Native wait until no navigation is in flight (see the host contract). */
  private async settle(ctx: StepCtx): Promise<void> {
    const wins = await this.host.windows(ctx.run.signal);
    if (wins.length && !wins.some((w) => w.focused)) await this.refocus(ctx, wins, ctx.run.signal);
    await this.waitTraced(ctx, { kind: 'idle' }, this.opts.settleMs, ctx.run.signal);
  }

  /**
   * host.waitFor, with its start and its outcome told as diag_wait for the refresh log. The event
   * carries the condition's kind, the adapter's selector (a code constant), the limit and whether it
   * was met: never a page value. A wait that throws (an abort) ends with no `met`.
   */
  private async waitTraced(ctx: StepCtx, condition: WaitCondition, timeoutMs: number, signal: AbortSignal): Promise<boolean> {
    const rs = ctx.run;
    const waitId = ++rs.waitSeq;
    const selector = condition.kind === 'selector' || condition.kind === 'filled' ? condition.selector : null;
    const base = { runId: rs.run.id, stepId: ctx.step.id, waitId, kind: condition.kind, selector, timeoutMs } as const;
    rs.emit({ type: 'diag_wait', at: this.clock.now(), phase: 'start', ...base });
    let met: boolean | undefined;
    try {
      met = await this.host.waitFor(condition, timeoutMs, signal);
      return met;
    } finally {
      rs.emit({ type: 'diag_wait', at: this.clock.now(), phase: 'end', ...base, ...(met === undefined ? {} : { met }) });
    }
  }

  /** The page the engine read, as its origin and path under the path rule (page-path.ts), for the refresh log. */
  private tracePage(ctx: StepCtx, url: string, view: View | null, notice: PageNotice | null): void {
    ctx.run.emit({
      type: 'diag_page',
      at: this.clock.now(),
      runId: ctx.run.run.id,
      stepId: ctx.step.id,
      page: pagePath(url, ctx.adapter.origins),
      view,
      notice,
      loading: false,
    });
  }

  private isAllowedUrl(adapter: BankAdapter, url: string): boolean {
    const origin = originOf(url);
    return origin !== null && origin.startsWith('https://') && adapter.origins.includes(origin);
  }

  private assertAllowedUrl(adapter: BankAdapter, url: string): void {
    if (!this.isAllowedUrl(adapter, url)) fail('unexpected_origin');
  }

  private guard(ctx: StepCtx, s: PageState, blockers: readonly string[] = ctx.adapter.blockers): ActGuard {
    return { origin: s.origin, loadId: s.loadId, navSeq: s.navSeq, blockers };
  }

  // ---- status, events, summary ----------------------------------------------

  private async setStatus(rs: RunState, step: RefreshStep, patch: { status: StepStatus; startedAt?: number }): Promise<void> {
    if (step.status === patch.status && patch.startedAt === undefined) return;
    Object.assign(step, patch);
    await this.persist(() => this.store.updateStep(step.id, patch));
    rs.emit({ type: 'step_changed', at: this.clock.now(), runId: rs.run.id, step: this.view(rs, step) });
  }

  private async finishStep(rs: RunState, step: RefreshStep, status: StepStatus, errorCode: ErrorCode | null): Promise<void> {
    const patch = { status, errorCode, finishedAt: this.clock.now() };
    Object.assign(step, patch);
    await this.persist(() => this.store.updateStep(step.id, patch));
    rs.emit({ type: 'step_changed', at: this.clock.now(), runId: rs.run.id, step: this.view(rs, step) });
  }

  private async skipRemaining(rs: RunState, code: ErrorCode): Promise<void> {
    for (const s of rs.steps) {
      if (s.status === 'pending') await this.finishStep(rs, s, 'skipped', code);
    }
  }

  private async needsUser(
    ctx: StepCtx,
    kind: NeedsUserKind,
    inApp: boolean,
    attempt: number,
    maxAttempts: number,
    deadline: number,
    image?: PromptRequest['image'],
    /** On-page only: the app types the rest of the form and taps the bank's button itself once this is in. */
    appFinishes?: boolean,
  ): Promise<void> {
    const rs = ctx.run;
    await this.setStatus(rs, ctx.step, { status: 'needs_user' });
    rs.emit({
      type: 'needs_user',
      at: this.clock.now(),
      runId: rs.run.id,
      stepId: ctx.step.id,
      bankLoginId: ctx.login.id,
      kind,
      inApp,
      attempt,
      maxAttempts,
      deadline,
      ...(image ? { image } : {}),
      ...(appFinishes ? { appFinishes: true } : {}),
    });
  }

  private cleared(ctx: StepCtx, outcome: 'answered' | 'page_moved_on' | 'timeout' | 'skipped' | 'cancelled'): void {
    ctx.run.emit({ type: 'needs_user_cleared', at: this.clock.now(), runId: ctx.run.run.id, stepId: ctx.step.id, outcome });
  }

  /**
   * Runs `body` with the bank page locked to the person (host.setPageLock): no touch or key of
   * theirs reaches the page while the app types a credential, CAPTCHA or OTP and taps Log In or
   * Submit, so nothing they do mixes into a submitted value. Taken before `body` and released
   * after it, also when it fails or is aborted. A lock the host refuses fails the step before
   * anything is typed.
   */
  private async withPageLock<T>(ctx: StepCtx, body: () => Promise<T>): Promise<T> {
    const lock = this.host.setPageLock?.bind(this.host);
    if (!lock) return body();
    await lock(true, ctx.run.signal);
    const emit = (locked: boolean) => ctx.run.emit({ type: 'page_lock', at: this.clock.now(), runId: ctx.run.run.id, stepId: ctx.step.id, locked });
    emit(true);
    try {
      return await body();
    } finally {
      // A release the host refused leaves the page locked, which errs toward the person's safety,
      // and the screen keeps saying so: it is told only of a release that happened.
      const released = await lock(false).then(
        () => true,
        () => false,
      );
      if (released) emit(false);
    }
  }

  private act(ctx: StepCtx, description: string): void {
    ctx.run.emit({ type: 'action', at: this.clock.now(), runId: ctx.run.run.id, stepId: ctx.step.id, description });
  }

  private view(rs: RunState, s: RefreshStep): StepView {
    const login = rs.logins.get(s.bankLoginId);
    const account = s.accountId ? login?.accounts.find((a) => a.id === s.accountId) : undefined;
    return {
      id: s.id,
      order: s.order,
      kind: s.kind,
      status: s.status,
      errorCode: s.errorCode,
      bankLoginId: s.bankLoginId,
      bankLabel: login?.label ?? '',
      accountId: s.accountId,
      accountLast4: account?.last4 ?? null,
      accountKind: account?.kind ?? null,
      retryOf: s.retryOf,
      startedAt: s.startedAt,
      finishedAt: s.finishedAt,
    };
  }

  private summary(rs: RunState): RunSummary {
    const steps = rs.steps.map((s) => this.view(rs, s));
    const accounts: AccountResult[] = [];
    const seen = new Set<string>();
    for (const s of rs.steps) {
      if (!s.accountId || seen.has(s.accountId)) continue;
      seen.add(s.accountId);
      const login = rs.logins.get(s.bankLoginId);
      const acc = login?.accounts.find((a) => a.id === s.accountId);
      if (!login || !acc) continue;
      const p = rs.accounts.get(acc.id);
      accounts.push({
        accountId: acc.id,
        bankLoginId: login.id,
        bankLabel: login.label,
        last4: acc.last4,
        kind: acc.kind,
        balance: p?.balance ?? null,
        fdCount: p?.fds ? p.fds.length : null,
        fdTotal: p?.fds ? p.fds.reduce((t, f) => t + f.principal, 0) : null,
        saved: p?.saved ?? false,
      });
    }
    return {
      runId: rs.run.id,
      recordDate: rs.run.recordDate,
      mode: rs.run.mode,
      parentRunId: rs.run.parentRunId,
      status: rs.run.status,
      startedAt: rs.run.startedAt,
      finishedAt: rs.run.finishedAt ?? this.clock.now(),
      steps,
      accounts,
      counts: {
        total: steps.length,
        done: steps.filter((s) => s.status === 'done').length,
        failed: steps.filter((s) => s.status === 'failed').length,
        skipped: steps.filter((s) => s.status === 'skipped').length,
      },
      retryableStepIds: steps.filter((s) => s.status !== 'done').map((s) => s.id),
      blockedLogins: this.blockedLogins(rs),
    };
  }

  /** Logins this run leaves blocked: the next run, retry or full, will not submit their password. */
  private blockedLogins(rs: RunState): LoginBlock[] {
    const out: LoginBlock[] = [];
    for (const [bankLoginId, a] of rs.attempts) {
      const cause = a.cause ?? (a.ledger.refusedSubmits >= a.limit - 1 ? 'attempts_used' : null);
      if (cause) out.push({ bankLoginId, bankLabel: a.bankLabel, bankName: a.bankName, cause, limit: a.limit });
    }
    return out;
  }
}

function groupByLogin(steps: RefreshStep[]): RefreshStep[][] {
  const groups: RefreshStep[][] = [];
  for (const s of steps) {
    const last = groups[groups.length - 1];
    if (last && last[0].bankLoginId === s.bankLoginId) last.push(s);
    else groups.push([s]);
  }
  return groups;
}

/**
 * The fixed code a host rejection carries (NOT_FOUND, NOT_LOCKED, a native BankWebView code), for
 * the refresh log. Only an upper-case code of 2 to 40 letters and _ is taken; never the message.
 */
function nativeCodeOf(e: unknown): string | null {
  if (e instanceof BankMaintenanceError) return 'BANK_MAINTENANCE';
  if (e instanceof PageDialogError) return 'PAGE_DIALOG';
  if (e instanceof PageChangedError) return 'PAGE_CHANGED';
  const c = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
  return typeof c === 'string' && /^[A-Z_]{2,40}$/.test(c) ? c : null;
}

/** Adapter labels are shown to the user; anything that does not look like a short fixed label is replaced. */
function safeLabel(label: string): string {
  return /^[A-Za-z0-9 .,'()&/-]{1,40}$/.test(label) ? label : 'page control';
}

const LAST4 = /^\d{4}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Logout is a bank's Logout button and its confirmation. */
const MAX_LOGOUT_CLICKS = 2;
/** How long the engine waits for a sign-in's password step to open (LoginForm.passwordStep). */
const PASSWORD_STEP_WAIT_MS = 10_000;
/** The most an adapter's passwordStep.settleMs is honoured. */
const MAX_PASSWORD_STEP_SETTLE_MS = 3_000;
/** In autofill, a login page with nothing to fill gets at least this long, even late in the login window. */
const LOGIN_STEP_GRACE_MS = 60_000;
/** One control on one document: enough for popups the page shows one after another in place. */
const MAX_CLICKS_PER_DOC = 5;
/** Navigations an adapter may ask for in one driveRead (one goal-page search) before the step fails as layout_changed. */
const MAX_NAVIGATES_PER_STEP = 3;
/** How often awaitLeft looks at the window state after a navigation. */
const NAV_POLL_MS = 100;

const docKey = (s: PageState) => `${s.loadId}|${s.navSeq}`;

/** djb2 over the page markup: tells two versions of a document apart, holds no page content. */
function shapeOf(doc: Document): string {
  const html = doc.documentElement?.outerHTML ?? '';
  let h = 5381;
  for (let i = 0; i < html.length; i++) h = ((h << 5) + h + html.charCodeAt(i)) | 0;
  return `${html.length}:${(h >>> 0).toString(16)}`;
}
/** More FD rows than this on one list page is taken as a page the adapter misread. */
const MAX_FD_DETAILS = 50;
/** FD row keys are short and value-free (an index), so they can never carry page text. */
const FD_REF = /^[A-Za-z0-9_-]{1,16}$/;

function validAmount(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

/** Amounts in rupees with paise: equal to the paisa. */
function sameAmount(a: unknown, b: number): boolean {
  return typeof a === 'number' && Number.isFinite(a) && Math.round(a * 100) === Math.round(b * 100);
}

function cleanFd(fd: FdRead): FdRead {
  if (typeof fd.principal !== 'number' || !Number.isFinite(fd.principal) || fd.principal < 0) fail('layout_changed');
  if (typeof fd.maturityDate !== 'string' || !ISO_DATE.test(fd.maturityDate)) fail('layout_changed');
  const out: FdRead = { principal: fd.principal, maturityDate: fd.maturityDate };
  if (typeof fd.linkedLast4 === 'string' && LAST4.test(fd.linkedLast4)) out.linkedLast4 = fd.linkedLast4;
  return out;
}

/** The page's origin and path, the parts a maintenance page is matched on; null for a non-https URL. */
function originAndPath(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? `${u.origin}${u.pathname}` : null;
  } catch {
    return null;
  }
}

/** True when `url` is one of the adapter's maintenance pages (same https origin and path; the query is ignored). */
export function isMaintenancePage(adapter: BankAdapter, url: string): boolean {
  const at = originAndPath(url);
  return at !== null && (adapter.maintenancePages ?? []).some((p) => originAndPath(p) === at);
}

export function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function defaultId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  c.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
