import type { Action, BankAdapter, CodeForm, Goal, ParsedPage, Stage } from './adapter';
import { abortError, isAbortError, systemClock, type Clock } from './clock';
import type { NeedsUserKind, RefreshEvent, RefreshEventListener, RunSummary, StepView, AccountResult } from './events';
import type { RefreshHost } from './host';
import { capAfterSecurityPrompt, effectiveLoginMode, COOL_OFF_MS } from './policy';
import { materialize, planFull, planRetry } from './plan';
import type { PromptRequest, ResultSink, UserPrompter } from './prompter';
import { secretRef } from './secrets';
import type { RefreshRun, RefreshStep, RefreshStore } from './storage';
import type {
  AccountTarget,
  Classification,
  ErrorCode,
  FdRead,
  LoginMode,
  LoginTarget,
  RunMode,
  RunStatus,
  StepStatus,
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
  /** How long kupraki has for a login, OTP or CAPTCHA (5 minutes). */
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
}

export const DEFAULT_ENGINE_OPTIONS: EngineOptions = {
  userWaitMs: 5 * 60 * 1000,
  pollMs: 1000,
  settleMs: 15_000,
  betweenBanksMs: 5000,
  maxCaptchaAttempts: 3,
  maxRoundsPerStep: 25,
  coolOffMs: COOL_OFF_MS,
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

/** Per-step state for OTP / CAPTCHA handling. Lives only for one step. */
interface CodeState {
  deadline: number | null;
  attempts: number;
  lastValue: string | null;
}

interface StepCtx {
  run: RunState;
  step: RefreshStep;
  login: LoginTarget;
  adapter: BankAdapter;
  mode: LoginMode;
  credentialsFilled: boolean;
  /** One deadline per step for a login typed on the bank page. */
  loginDeadline: number | null;
  otp: CodeState;
  captcha: CodeState;
}

interface RunState {
  run: RefreshRun;
  steps: RefreshStep[];
  logins: Map<string, LoginTarget>;
  emit: (e: RefreshEvent) => void;
  signal: AbortSignal;
  knownWindows: Set<string>;
  accounts: Map<string, AccountProgress>;
}

type WaitOutcome = { outcome: 'answered'; value: string } | { outcome: 'page_moved_on' } | { outcome: 'timeout' } | { outcome: 'skipped' };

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
      parentRunId = parent.id;
      planned = planRetry(await this.store.listSteps(parent.id), input.logins);
    } else {
      planned = planFull(input.logins);
    }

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
    await this.store.createRun(run, steps);

    const rs: RunState = {
      run,
      steps,
      logins: new Map(input.logins.map((l) => [l.id, l])),
      emit,
      signal,
      knownWindows: new Set(),
      accounts: new Map(),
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

    try {
      for (const w of await this.host.windows(signal)) rs.knownWindows.add(w.id);
      // kupraki watches everything automation does: the bank page is shown now and never hidden.
      await this.host.setVisible(true);
      emit({ type: 'bank_page', at: this.clock.now(), runId, visible: true, origin: null });
    } catch {
      // Without a visible host nothing can run; every step is skipped below.
      await this.skipRemaining(rs, 0, 'host_error');
    }

    const groups = groupByLogin(steps);
    for (let g = 0; g < groups.length; g++) {
      if (signal.aborted) break;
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
    if (signal.aborted) await this.skipRemaining(rs, 0, 'cancelled');

    const status: RunStatus = signal.aborted
      ? 'cancelled'
      : steps.every((s) => s.status === 'done')
        ? 'done'
        : 'partial';
    const finishedAt = this.clock.now();
    run.status = status;
    run.finishedAt = finishedAt;
    await this.store.updateRun(runId, { status, finishedAt });
    const summary = this.summary(rs);
    emit({ type: 'run_finished', at: finishedAt, runId, summary });
    return summary;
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

    const policy = await this.store.getLoginPolicy(login.id);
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
    if (loginCode !== null) {
      const skipCode: ErrorCode = loginCode === 'cancelled' ? 'cancelled' : 'login_failed';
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
      if (code === 'session_lost' || code === 'security_prompt' || code === 'locked' || code === 'cancelled') {
        const skipCode: ErrorCode = code === 'cancelled' ? 'cancelled' : 'login_failed';
        for (const s of rest.slice(i + 1)) await this.finishStep(rs, s, 'skipped', skipCode);
        // Keep what this login already read: an account whose later step was cut off still saves its balance.
        for (const acc of login.accounts) await this.saveAccountQuietly(ctx, acc);
        return;
      }
      // A failed balance read still lets the FD step run; the FD step saves what was read.
      if (code !== null && isLastForAccount) await this.saveAccountQuietly(ctx, account);
    }
  }

  private newCtx(run: RunState, step: RefreshStep, login: LoginTarget, adapter: BankAdapter, mode: LoginMode): StepCtx {
    return {
      run,
      step,
      login,
      adapter,
      mode,
      credentialsFilled: false,
      loginDeadline: null,
      otp: { deadline: null, attempts: 0, lastValue: null },
      captcha: { deadline: null, attempts: 0, lastValue: null },
    };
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
      if (rs.signal.aborted || (isAbortError(e) && rs.signal.aborted)) code = 'cancelled';
      else if (e instanceof StepFailure) code = e.code;
      else code = 'host_error';
    }
    if (code === 'security_prompt') await this.onSecurityPrompt(ctx);
    if (code === null) await this.finishStep(rs, step, 'done', null);
    else await this.finishStep(rs, step, 'failed', code);
    return code;
  }

  private async onSecurityPrompt(ctx: StepCtx): Promise<void> {
    const policy = capAfterSecurityPrompt(ctx.login.id, this.clock.now(), this.opts.coolOffMs);
    await this.store.setLoginPolicy(policy);
    ctx.run.emit({
      type: 'login_mode_lowered',
      at: this.clock.now(),
      runId: ctx.run.run.id,
      bankLoginId: ctx.login.id,
      to: 'user_types',
      raiseBlockedUntil: policy.raiseBlockedUntil as number,
    });
  }

  // ---- login ----------------------------------------------------------------

  private async doLogin(ctx: StepCtx): Promise<void> {
    const { adapter } = ctx;
    this.assertAllowedUrl(adapter, adapter.loginUrl);
    this.act(ctx, `Open ${adapter.displayName} login page`);
    await this.host.navigate(adapter.loginUrl, ctx.run.signal);
    await this.settle(ctx);
    if (ctx.mode === 'user_types') {
      // Nothing is injected into the login page: wait on the URL alone until the bank shows a logged-in page.
      await this.waitForPostLoginUrl(ctx);
    }
    await this.drive(ctx, { kind: 'login' });
  }

  /** user_types: kupraki types and taps on the bank page. Only host.windows() is used, which injects nothing. */
  private async waitForPostLoginUrl(ctx: StepCtx): Promise<void> {
    const deadline = (ctx.loginDeadline ??= this.clock.now() + this.opts.userWaitMs);
    await this.needsUser(ctx, 'login', false, 1, 1, deadline);
    for (;;) {
      const url = await this.focusedUrl(ctx);
      if (url && this.isAllowedUrl(ctx.adapter, url) && ctx.adapter.urlState(url) === 'post_login') {
        this.cleared(ctx, 'answered');
        await this.setStatus(ctx.run, ctx.step, { status: 'running' });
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

  /** Classify, act, re-read, until the goal's page is reached. Returns that page. */
  private async drive(ctx: StepCtx, goal: Goal): Promise<ParsedPage> {
    let recovered = false;
    for (let round = 0; round < this.opts.maxRoundsPerStep; round++) {
      const { page, c } = await this.read(ctx);

      // Defence in depth: the engine itself stops on a security prompt, whatever the adapter returns.
      if (c.view === 'security_prompt') fail('security_prompt');
      if (c.notice === 'locked') fail('locked');
      if (c.notice === 'bad_credentials') fail('login_rejected');

      const next: Action[] | Stage = ctx.adapter.next(goal, page, c);
      if (Array.isArray(next)) {
        if (next.length === 0) fail('layout_changed');
        for (const action of next) await this.perform(ctx, action);
        continue;
      }
      switch (next.type) {
        case 'ready':
          return page;
        case 'blocked': {
          if (next.reason === 'security_prompt') fail('security_prompt');
          if (next.reason === 'locked') fail('locked');
          // An unrecognized page during a read: go back to a known logged-in page once, then retry.
          const back = goal.kind !== 'login' && !recovered ? ctx.adapter.recoverUrl(c.layout) : null;
          if (!back) fail('layout_changed');
          recovered = true;
          await this.perform(ctx, { type: 'navigate', url: back as string, label: `${ctx.adapter.displayName} home` });
          continue;
        }
        case 'needs_user':
          if (next.kind === 'login') {
            if (goal.kind !== 'login') fail('session_lost');
            await this.handleLoginPage(ctx, page, c);
          } else {
            await this.handleCode(ctx, next.kind, page, c);
          }
          continue;
      }
    }
    return fail('layout_changed');
  }

  private async handleLoginPage(ctx: StepCtx, page: ParsedPage, c: Classification): Promise<void> {
    const wrongCaptcha = c.notice === 'wrong_captcha';
    if (ctx.mode === 'user_types') {
      await this.waitOnPage(ctx, 'login', c.view, this.loginDeadline(ctx));
      return;
    }
    // Credentials are filled once per step. Seeing the login page again means the bank refused them,
    // unless it says the CAPTCHA was wrong. Never re-submitting credentials avoids account lockouts.
    if (ctx.credentialsFilled && !wrongCaptcha) fail('login_rejected');
    const form = ctx.adapter.loginForm(page, c);
    if (!form) return fail('layout_changed');

    let captchaValue: string | null = null;
    if (form.captcha) {
      if (ctx.mode !== 'auto') {
        // autofill: kupraki types the CAPTCHA and taps Login on the bank page.
      } else {
        const got = await this.askCode(ctx, 'captcha', c.view, form.captcha.image, wrongCaptcha);
        if (got === null) return; // page moved on without us
        captchaValue = got;
      }
    } else if (wrongCaptcha) {
      fail('login_rejected');
    }

    const fresh = await this.guardSameView(ctx, c.view, [form.username, form.password, ...(form.captcha ? [form.captcha.input] : [])]);
    if (!fresh) return;
    this.act(ctx, 'Fill username');
    await this.host.fill(form.username, secretRef(ctx.login.id, 'username'), ctx.run.signal);
    this.act(ctx, 'Fill password');
    await this.host.fill(form.password, secretRef(ctx.login.id, 'password'), ctx.run.signal);
    ctx.credentialsFilled = true;
    if (form.captcha && captchaValue !== null) {
      this.act(ctx, 'Fill CAPTCHA');
      await this.host.fill(form.captcha.input, captchaValue, ctx.run.signal);
    }
    if (ctx.mode === 'autofill') {
      await this.waitOnPage(ctx, 'login', c.view, this.loginDeadline(ctx));
      return;
    }
    await this.submitOnce(ctx, c.view, form.submit, 'Submit login');
  }

  private loginDeadline(ctx: StepCtx): number {
    return (ctx.loginDeadline ??= this.clock.now() + this.opts.userWaitMs);
  }

  /** OTP or CAPTCHA on its own page. */
  private async handleCode(ctx: StepCtx, kind: 'otp' | 'captcha', page: ParsedPage, c: Classification): Promise<void> {
    if (ctx.mode === 'user_types') {
      const state = kind === 'otp' ? ctx.otp : ctx.captcha;
      const deadline = (state.deadline ??= this.clock.now() + this.opts.userWaitMs);
      await this.waitOnPage(ctx, kind, c.view, deadline);
      return;
    }
    const form: CodeForm | null =
      kind === 'otp' ? ctx.adapter.otpForm(page, c) : ctx.adapter.captchaForm(page, c);
    if (!form) return fail('layout_changed');
    const image = kind === 'captcha' ? ctx.adapter.captchaForm(page, c)?.image : undefined;
    const wrong = kind === 'otp' ? c.notice === 'wrong_otp' : c.notice === 'wrong_captcha';
    const value = await this.askCode(ctx, kind, c.view, image, wrong);
    if (value === null) return;

    const fresh = await this.guardSameView(ctx, c.view, [form.input]);
    if (!fresh) return;
    this.act(ctx, kind === 'otp' ? 'Fill OTP' : 'Fill CAPTCHA');
    await this.host.fill(form.input, value, ctx.run.signal);
    if (ctx.mode === 'autofill') {
      const state = kind === 'otp' ? ctx.otp : ctx.captcha;
      await this.waitOnPage(ctx, kind, c.view, state.deadline ?? this.clock.now() + this.opts.userWaitMs);
      return;
    }
    await this.submitOnce(ctx, c.view, form.submit, kind === 'otp' ? 'Submit OTP' : 'Submit CAPTCHA');
  }

  /**
   * Gets an OTP or CAPTCHA value from kupraki, or learns that the page moved
   * on because kupraki entered it on the bank page (then returns null).
   * OTP: one try; seeing the OTP page again after a submit, or a wrong-OTP
   * notice, fails at once (otp_wrong). CAPTCHA: up to maxCaptchaAttempts in one
   * 5-minute window. The window opens at the first prompt and is shared.
   */
  private async askCode(
    ctx: StepCtx,
    kind: 'otp' | 'captcha',
    view: Classification['view'],
    imageSelector: string | undefined,
    wrongNotice: boolean,
  ): Promise<string | null> {
    const state = kind === 'otp' ? ctx.otp : ctx.captcha;
    const max = kind === 'otp' ? 1 : this.opts.maxCaptchaAttempts;
    if (kind === 'otp' && (wrongNotice || state.attempts > 0)) fail('otp_wrong');
    if (kind === 'captcha' && state.attempts >= max) fail('captcha_wrong');
    const deadline = (state.deadline ??= this.clock.now() + this.opts.userWaitMs);

    for (;;) {
      if (this.clock.now() >= deadline) fail(kind === 'otp' ? 'otp_timeout' : 'captcha_timeout');
      const image = imageSelector ? await this.host.captureRect(imageSelector, ctx.run.signal) : undefined;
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
      const result = await this.raceUser(ctx, req, view);
      switch (result.outcome) {
        case 'timeout':
          this.cleared(ctx, 'timeout');
          return fail(kind === 'otp' ? 'otp_timeout' : 'captcha_timeout');
        case 'skipped':
          this.cleared(ctx, 'skipped');
          return fail('user_skipped');
        case 'page_moved_on':
          this.cleared(ctx, 'page_moved_on');
          await this.setStatus(ctx.run, ctx.step, { status: 'running' });
          return null;
        case 'answered': {
          const value = result.value.trim();
          // The same value as the last submit, or an empty one, is never submitted again: ask again.
          if (!value || value === state.lastValue || /[\r\n]/.test(value)) continue;
          this.cleared(ctx, 'answered');
          await this.setStatus(ctx.run, ctx.step, { status: 'running' });
          state.attempts += 1;
          state.lastValue = value;
          return value;
        }
      }
    }
  }

  /**
   * Races the in-app prompt (typed or SMS autofill), the page leaving `view`
   * (kupraki answered on the bank page), the deadline, and a run cancel.
   */
  private async raceUser(ctx: StepCtx, req: PromptRequest, view: Classification['view']): Promise<WaitOutcome> {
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
      const moved = quiet(this.pollUntilViewChanges(ctx, view, ac.signal).then((): WaitOutcome => ({ outcome: 'page_moved_on' })));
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

  private async pollUntilViewChanges(ctx: StepCtx, view: Classification['view'], signal: AbortSignal): Promise<void> {
    for (;;) {
      await this.clock.sleep(this.opts.pollMs, signal);
      try {
        const { c } = await this.read(ctx, signal);
        if (c.view !== view) return;
      } catch (e) {
        if (signal.aborted) throw e;
        if (e instanceof StepFailure) return; // let the main loop see the new page and decide
        // transient host error: keep polling
      }
    }
  }

  /**
   * Waits for kupraki to act on the bank page (user_types and autofill modes).
   * Before login only the URL is read, so nothing is injected into the page.
   */
  private async waitOnPage(ctx: StepCtx, kind: NeedsUserKind, view: Classification['view'], deadline: number): Promise<void> {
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
        if (url && url !== startUrl && this.isAllowedUrl(ctx.adapter, url) && ctx.adapter.urlState(url) === 'post_login') break;
      } else {
        try {
          const { c } = await this.read(ctx);
          if (c.view !== view || c.notice) break;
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
   * Re-reads the page right before typing: if kupraki already submitted on the
   * bank page (the accidental-Enter case from run.py), the view has changed and
   * nothing is filled. Returns false in that case.
   */
  private async guardSameView(ctx: StepCtx, view: Classification['view'], selectors: string[]): Promise<boolean> {
    const { page, c } = await this.read(ctx);
    if (c.view !== view) return false;
    for (const sel of selectors) if (!page.doc.querySelector(sel)) fail('layout_changed');
    return true;
  }

  /** Clicks submit only if the same view is still showing and the button is present and enabled. */
  private async submitOnce(ctx: StepCtx, view: Classification['view'], submit: string, label: string): Promise<void> {
    const { page, c } = await this.read(ctx);
    if (c.view !== view) return; // kupraki already submitted on the page
    const btn = page.doc.querySelector(submit);
    if (!btn) fail('layout_changed');
    if (isDisabled(btn as Element)) fail('layout_changed');
    this.act(ctx, label);
    await this.host.click(submit, ctx.run.signal);
    await this.settle(ctx);
  }

  private async perform(ctx: StepCtx, action: Action): Promise<void> {
    switch (action.type) {
      case 'click':
        this.act(ctx, `Click "${action.label}"`);
        await this.host.click(action.selector, ctx.run.signal);
        await this.settle(ctx);
        return;
      case 'navigate':
        this.assertAllowedUrl(ctx.adapter, action.url);
        this.act(ctx, `Open ${action.label}`);
        await this.host.navigate(action.url, ctx.run.signal);
        await this.settle(ctx);
        return;
      case 'waitFor':
        this.act(ctx, `Wait for ${action.label}`);
        await this.host.waitFor(action.condition, Math.min(action.timeoutMs, this.opts.userWaitMs), ctx.run.signal);
        return;
    }
  }

  // ---- reads ----------------------------------------------------------------

  private async doRead(ctx: StepCtx, account: AccountTarget): Promise<void> {
    const kind = ctx.step.kind;
    const goal: Goal = kind === 'fds' ? { kind: 'fds', account } : { kind: 'balance', account };
    const page = await this.drive(ctx, goal);
    const progress = this.progress(ctx.run, account.id);
    if (kind === 'balance') {
      const reads = ctx.adapter.extractAccounts(page);
      const match = reads.find((r) => r.last4 === account.last4 && (r.kind === null || r.kind === account.kind));
      if (!match) fail('account_not_found');
      if (!Number.isFinite(match!.balance)) fail('layout_changed');
      progress.balance = match!.balance;
    } else {
      const fds = ctx.adapter.extractFds(page, account);
      for (const fd of fds) {
        if (!Number.isFinite(fd.principal) || fd.principal < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(fd.maturityDate)) fail('layout_changed');
      }
      progress.fds = fds.map((f) => ({ ...f }));
    }
    progress.stepIds.push(ctx.step.id);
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
    } catch {
      // Earlier steps of this account read fine but nothing was stored: mark them failed so a retry reads them again.
      for (const id of p.stepIds) {
        const s = ctx.run.steps.find((x) => x.id === id);
        if (s && s.id !== ctx.step.id && s.status === 'done') await this.finishStep(ctx.run, s, 'failed', 'save_failed');
      }
      fail('save_failed');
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
    } catch {
      // saveAccount already marked the reading steps failed.
    }
  }

  // ---- host helpers -----------------------------------------------------------

  private async read(ctx: StepCtx, signal: AbortSignal = ctx.run.signal): Promise<{ page: ParsedPage; c: Classification }> {
    await this.followNewWindows(ctx, signal);
    const snap = await this.host.snapshot(signal);
    if (!this.isAllowedUrl(ctx.adapter, snap.url)) fail('unexpected_origin');
    const page: ParsedPage = { url: snap.url, title: snap.title, doc: this.parseHtml(snap.html) };
    return { page, c: ctx.adapter.classify(page) };
  }

  /** The bank opened a new tab (PNB does after login): switch to the newest one. */
  private async followNewWindows(ctx: StepCtx, signal: AbortSignal): Promise<void> {
    const wins = await this.host.windows(signal);
    const fresh = wins.filter((w) => !ctx.run.knownWindows.has(w.id));
    for (const w of wins) ctx.run.knownWindows.add(w.id);
    const target = fresh.length ? fresh[fresh.length - 1] : wins.some((w) => w.focused) ? null : wins[wins.length - 1];
    if (target) {
      this.act(ctx, 'Switch to the new bank tab');
      await this.host.focusWindow(target.id, signal);
    }
  }

  private async focusedUrl(ctx: StepCtx): Promise<string | null> {
    const wins = await this.host.windows(ctx.run.signal);
    const fresh = wins.filter((w) => !ctx.run.knownWindows.has(w.id));
    for (const w of wins) ctx.run.knownWindows.add(w.id);
    if (fresh.length) {
      const target = fresh[fresh.length - 1];
      this.act(ctx, 'Switch to the new bank tab');
      await this.host.focusWindow(target.id, ctx.run.signal);
      return target.url;
    }
    return wins.find((w) => w.focused)?.url ?? null;
  }

  private async settle(ctx: StepCtx): Promise<void> {
    await this.host.waitFor({ kind: 'idle' }, this.opts.settleMs, ctx.run.signal);
  }

  private isAllowedUrl(adapter: BankAdapter, url: string): boolean {
    const origin = originOf(url);
    return origin !== null && origin.startsWith('https://') && adapter.origins.includes(origin);
  }

  private assertAllowedUrl(adapter: BankAdapter, url: string): void {
    if (!this.isAllowedUrl(adapter, url)) fail('unexpected_origin');
  }

  // ---- status, events, summary ----------------------------------------------

  private async setStatus(rs: RunState, step: RefreshStep, patch: { status: StepStatus; startedAt?: number }): Promise<void> {
    if (step.status === patch.status && patch.startedAt === undefined) return;
    Object.assign(step, patch);
    await this.store.updateStep(step.id, patch);
    rs.emit({ type: 'step_changed', at: this.clock.now(), runId: rs.run.id, step: this.view(rs, step) });
  }

  private async finishStep(rs: RunState, step: RefreshStep, status: StepStatus, errorCode: ErrorCode | null): Promise<void> {
    const patch = { status, errorCode, finishedAt: this.clock.now() };
    Object.assign(step, patch);
    await this.store.updateStep(step.id, patch);
    rs.emit({ type: 'step_changed', at: this.clock.now(), runId: rs.run.id, step: this.view(rs, step) });
  }

  private async skipRemaining(rs: RunState, from: number, code: ErrorCode): Promise<void> {
    for (const s of rs.steps.slice(from)) {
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
    });
  }

  private cleared(ctx: StepCtx, outcome: 'answered' | 'page_moved_on' | 'timeout' | 'skipped' | 'cancelled'): void {
    ctx.run.emit({ type: 'needs_user_cleared', at: this.clock.now(), runId: ctx.run.run.id, stepId: ctx.step.id, outcome });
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
    };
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

function isDisabled(el: Element): boolean {
  return el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true';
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
