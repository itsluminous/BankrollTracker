import type {
  CapturedImage,
  ErrorCode,
  NeedsUserKind,
  RefreshEvent,
  RunMode,
  RunSummary,
  StepView,
} from '@/lib/refresh';

/** What the open prompt shows. Holds no answer: the typed value lives only in the input. */
export interface PromptView {
  stepId: string;
  bankLoginId: string;
  kind: NeedsUserKind;
  /** false: the user answers on the bank page (for example HDFC's login). */
  inApp: boolean;
  attempt: number;
  maxAttempts: number;
  deadline: number;
  image?: CapturedImage;
  /** On-page only: the app finishes the form and taps the bank's button; the person must not. */
  appFinishes?: boolean;
}

/** stopped: halted by a security prompt. cancelled: the user pressed Stop; nothing failed. */
export type RowStatus = 'waiting' | 'running' | 'needs_user' | 'done' | 'failed' | 'stopped' | 'cancelled';

export interface LoginRow {
  bankLoginId: string;
  label: string;
  steps: StepView[];
  status: RowStatus;
  /** The latest plain description of what automation did for this login. */
  lastAction: string | null;
  /** The first failure of this login, shown as the row's reason. */
  failure: ErrorCode | null;
  /** A prompt of this login ran out of time in this run. */
  timedOut: boolean;
}

export interface RunView {
  runId: string;
  mode: RunMode;
  parentRunId: string | null;
  rows: LoginRow[];
  prompt: PromptView | null;
  bankPage: { visible: boolean; origin: string | null };
  /** The login whose bank showed its security prompt; the engine halted and clicked nothing. */
  securityStop: { bankLoginId: string; label: string } | null;
  /** Logins whose automation was lowered to "you type the login" after a security prompt. */
  lowered: string[];
  savedAccounts: number;
  summary: RunSummary | null;
  /** The app is typing a login, CAPTCHA or OTP and waiting for its submit: the bank page ignores the person. */
  pageLocked: boolean;
}

export const emptyRunView = (): RunView | null => null;

function rowStatus(steps: readonly StepView[]): RowStatus {
  if (steps.some((s) => s.errorCode === 'security_prompt' && s.status === 'failed')) return 'stopped';
  // The engine halts the whole run on a security prompt and skips every later
  // login with the same code; those logins never ran, so they are stopped too.
  if (steps.length > 0 && steps.every((s) => s.status === 'skipped' && s.errorCode === 'security_prompt')) return 'stopped';
  // Stop pressed: steps that did not get to finish carry 'cancelled'. Nothing failed, so it is not red.
  const byStop = (s: StepView) => (s.status === 'skipped' || s.status === 'failed') && s.errorCode === 'cancelled';
  if (steps.some(byStop) && steps.every((s) => s.status === 'done' || byStop(s))) return 'cancelled';
  if (steps.some((s) => s.status === 'needs_user')) return 'needs_user';
  if (steps.some((s) => s.status === 'running')) return 'running';
  if (steps.every((s) => s.status === 'done')) return 'done';
  if (steps.some((s) => s.status === 'failed' || s.status === 'skipped')) {
    return steps.every((s) => s.status !== 'pending') ? 'failed' : 'running';
  }
  return 'waiting';
}

function failureOf(steps: readonly StepView[]): ErrorCode | null {
  const failed = steps.find((s) => s.status === 'failed' && s.errorCode) ?? steps.find((s) => s.status === 'skipped' && s.errorCode);
  return failed?.errorCode ?? null;
}

function buildRows(steps: readonly StepView[], previous: readonly LoginRow[] = []): LoginRow[] {
  const order: string[] = [];
  const byLogin = new Map<string, StepView[]>();
  for (const s of [...steps].sort((a, b) => a.order - b.order)) {
    if (!byLogin.has(s.bankLoginId)) {
      byLogin.set(s.bankLoginId, []);
      order.push(s.bankLoginId);
    }
    byLogin.get(s.bankLoginId)!.push(s);
  }
  return order.map((id) => {
    const group = byLogin.get(id)!;
    const prev = previous.find((r) => r.bankLoginId === id);
    return {
      bankLoginId: id,
      label: group[0].bankLabel,
      steps: group,
      status: rowStatus(group),
      lastAction: prev?.lastAction ?? null,
      failure: failureOf(group),
      timedOut: prev?.timedOut ?? false,
    };
  });
}

function allSteps(view: RunView): StepView[] {
  return view.rows.flatMap((r) => r.steps);
}

/**
 * Folds one engine event into the dialog's view. Pure: the same events always
 * give the same view, so it is tested by replaying a real engine run.
 * Events for another run than the one shown are ignored.
 */
export function reduceRunView(view: RunView | null, e: RefreshEvent): RunView | null {
  if (e.type === 'run_started') {
    return {
      runId: e.runId,
      mode: e.mode,
      parentRunId: e.parentRunId,
      rows: buildRows(e.steps),
      prompt: null,
      bankPage: { visible: false, origin: null },
      securityStop: null,
      lowered: [],
      savedAccounts: 0,
      summary: null,
      pageLocked: false,
    };
  }
  if (!view || e.runId !== view.runId) return view;
  switch (e.type) {
    case 'step_changed': {
      const steps = allSteps(view).map((s) => (s.id === e.step.id ? e.step : s));
      const rows = buildRows(steps, view.rows);
      let securityStop = view.securityStop;
      if (!securityStop && e.step.status === 'failed' && e.step.errorCode === 'security_prompt') {
        securityStop = { bankLoginId: e.step.bankLoginId, label: e.step.bankLabel };
      }
      // A prompt belongs to a step that is waiting; once that step ends the prompt is gone.
      const prompt = view.prompt && view.prompt.stepId === e.step.id && e.step.status !== 'needs_user' && e.step.status !== 'running' ? null : view.prompt;
      return { ...view, rows, securityStop, prompt };
    }
    case 'bank_page':
      return { ...view, bankPage: { visible: e.visible, origin: e.origin } };
    case 'needs_user':
      return {
        ...view,
        prompt: {
          stepId: e.stepId,
          bankLoginId: e.bankLoginId,
          kind: e.kind,
          inApp: e.inApp,
          attempt: e.attempt,
          maxAttempts: e.maxAttempts,
          deadline: e.deadline,
          ...(e.image ? { image: e.image } : {}),
          ...(e.appFinishes ? { appFinishes: true } : {}),
        },
      };
    case 'needs_user_cleared': {
      const prompt = view.prompt?.stepId === e.stepId ? null : view.prompt;
      if (e.outcome !== 'timeout') return { ...view, prompt };
      const step = allSteps(view).find((s) => s.id === e.stepId);
      const rows = view.rows.map((r) => (step && r.bankLoginId === step.bankLoginId ? { ...r, timedOut: true } : r));
      return { ...view, prompt, rows };
    }
    case 'action': {
      const step = allSteps(view).find((s) => s.id === e.stepId);
      if (!step) return view;
      const rows = view.rows.map((r) => (r.bankLoginId === step.bankLoginId ? { ...r, lastAction: e.description } : r));
      return { ...view, rows };
    }
    case 'page_lock':
      return view.pageLocked === e.locked ? view : { ...view, pageLocked: e.locked };
    case 'login_mode_lowered':
      return view.lowered.includes(e.bankLoginId) ? view : { ...view, lowered: [...view.lowered, e.bankLoginId] };
    case 'account_saved':
      return { ...view, savedAccounts: view.savedAccounts + 1 };
    case 'run_finished':
      return { ...view, rows: buildRows(e.summary.steps, view.rows), prompt: null, summary: e.summary, pageLocked: false };
    case 'login_mode':
      return view;
    default:
      return view;
  }
}

/**
 * The login the Refresh screen's top bar is about: the one whose bank showed a security prompt,
 * else the one a prompt waits on, else the one
 * running or waiting for the person, else the last one that started, else the first. Null with
 * no logins.
 */
export function currentRow(view: RunView): LoginRow | null {
  if (view.rows.length === 0) return null;
  // After a security stop the bar is about the login whose bank showed it.
  const halted = view.securityStop ? view.rows.find((r) => r.bankLoginId === view.securityStop?.bankLoginId) : undefined;
  if (halted) return halted;
  const byPrompt = view.prompt ? view.rows.find((r) => r.bankLoginId === view.prompt?.bankLoginId) : undefined;
  if (byPrompt) return byPrompt;
  const active = view.rows.find((r) => r.status === 'running' || r.status === 'needs_user');
  if (active) return active;
  const started = [...view.rows].reverse().find((r) => r.status !== 'waiting');
  return started ?? view.rows[0];
}

/**
 * What the top bar's step line says, most urgent first: a security stop, a prompt for the person,
 * the login being typed under the lock, else the last thing automation did for the current login.
 */
export type BarStep =
  | { kind: 'security' }
  | { kind: 'needs'; what: 'captcha' | 'otp' | 'login' }
  | { kind: 'locked' }
  | { kind: 'action'; text: string }
  | { kind: 'step'; step: StepView }
  | { kind: 'starting' };

export function barStep(view: RunView): BarStep {
  if (view.securityStop) return { kind: 'security' };
  if (view.prompt && !view.summary) return { kind: 'needs', what: view.prompt.kind };
  if (view.pageLocked) return { kind: 'locked' };
  const row = currentRow(view);
  if (row?.lastAction && row.status !== 'waiting') return { kind: 'action', text: row.lastAction };
  const running = row?.steps.find((s) => s.status === 'running' || s.status === 'needs_user');
  if (running) return { kind: 'step', step: running };
  return { kind: 'starting' };
}

/** Steps finished, for the progress bar. */
export function progress(view: RunView): { finished: number; total: number } {
  const steps = allSteps(view);
  return { finished: steps.filter((s) => s.status === 'done' || s.status === 'failed' || s.status === 'skipped').length, total: steps.length };
}

/**
 * The login whose bank showed a security prompt, from stored or live steps:
 * the one step that failed with security_prompt. Null when there is not
 * exactly one, so a reason is never pinned on a guess.
 */
export function securityHalter(steps: ReadonlyArray<{ bankLoginId: string; status: string; errorCode: ErrorCode | null }>): RunView['securityStop'] {
  const halted = steps.filter((s) => s.status === 'failed' && s.errorCode === 'security_prompt');
  return halted.length === 1 ? { bankLoginId: halted[0].bankLoginId, label: '' } : null;
}

/**
 * i18n key for a step's reason in a run view. A step skipped by the security
 * halt on a login other than the one whose bank showed the prompt never ran,
 * so it gets its own reason instead of "the bank showed its security block".
 */
export function stepReasonKey(code: ErrorCode, bankLoginId: string, securityStop: RunView['securityStop']): string {
  if (code === 'security_prompt' && securityStop && securityStop.bankLoginId !== bankLoginId) return 'refresh.error.security_halted_other';
  return errorTextKey(code);
}

/**
 * i18n key for an error code's plain-language reason. Derived from the code,
 * not a fixed map, so an engine that adds a code needs only its locale string;
 * the locale test over ERROR_CODES fails when that string is missing.
 */
export const errorTextKey = (code: ErrorCode): string => `refresh.error.${code}`;
