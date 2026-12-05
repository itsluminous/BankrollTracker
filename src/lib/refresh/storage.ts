import { ERROR_CODES, type ErrorCode, type LoginMode, type RunMode, type RunStatus, type StepKind, type StepStatus } from './types';
import { isSecretRef } from './secrets';

/** One refresh attempt for a day. Mirrors the planned `refresh_runs` table; holds no secret. */
export interface RefreshRun {
  id: string;
  /** YYYY-MM-DD */
  recordDate: string;
  mode: RunMode;
  parentRunId: string | null;
  status: RunStatus;
  startedAt: number;
  finishedAt: number | null;
}

/** One step of a run. Mirrors the planned `refresh_steps` table; holds no secret. */
export interface RefreshStep {
  id: string;
  runId: string;
  /** Position in the run, 0-based; steps execute in this order. */
  order: number;
  bankLoginId: string;
  /** null for a login step. */
  accountId: string | null;
  kind: StepKind;
  status: StepStatus;
  errorCode: ErrorCode | null;
  /** The step of the parent run this one retries, for retry_failed runs. */
  retryOf: string | null;
  startedAt: number | null;
  finishedAt: number | null;
}

/** Per-login automation policy that survives runs (section 7 of the design). */
export interface LoginPolicy {
  bankLoginId: string;
  /** Highest mode the engine may use for this login, or null for no cap. */
  modeCap: LoginMode | null;
  /** Until this time (ms) the cap must not be raised. */
  raiseBlockedUntil: number | null;
  lastSecurityPromptAt: number | null;
  /** Password submits for a bank that locks after a few refused tries (attempts.ts). Absent: none recorded. */
  loginAttempts?: LoginAttempts;
}

/**
 * This device's record of password submits for one login, for banks that
 * declare an attempt-lock limit. Holds counts and step ids only, never a value.
 */
export interface LoginAttempts {
  /** Password submits since the bank last accepted the password or the user cleared the login. */
  refusedSubmits: number;
  /** Login steps this device ran since then; their submits are in refusedSubmits. Newest last. */
  stepIds: string[];
  /** Login step at which the count was last settled (the bank accepted the password, or the user cleared it). */
  settledStepId: string | null;
  /** The bank refused the login: no automatic password submit until the user clears it. */
  refusedWith: 'login_rejected' | 'captcha_wrong' | 'locked' | null;
}

export type StepPatch = Partial<Pick<RefreshStep, 'status' | 'errorCode' | 'startedAt' | 'finishedAt'>>;
export type RunPatch = Partial<Pick<RefreshRun, 'status' | 'finishedAt'>>;

/**
 * Persistence for run and step status. An in-memory implementation lives
 * below; a Supabase-backed one follows once the schema lands.
 */
export interface RefreshStore {
  createRun(run: RefreshRun, steps: RefreshStep[]): Promise<void>;
  updateRun(runId: string, patch: RunPatch): Promise<void>;
  updateStep(stepId: string, patch: StepPatch): Promise<void>;
  getRun(runId: string): Promise<RefreshRun | null>;
  listSteps(runId: string): Promise<RefreshStep[]>;
  /** The most recently started run for a date, or null. */
  latestRun(recordDate: string): Promise<RefreshRun | null>;
  /**
   * Every run of a date, newest first, at most `limit`. Optional: without it the engine sees only
   * the latest run's parent chain of each day, so an earlier full refresh (it has no parent run)
   * that counted a password submit is visible to other devices only through a later run's marker.
   */
  listRuns?(recordDate: string, limit: number): Promise<RefreshRun[]>;
  getLoginPolicy(bankLoginId: string): Promise<LoginPolicy | null>;
  setLoginPolicy(policy: LoginPolicy): Promise<void>;
}

// ---- validation -------------------------------------------------------------
// Every record is checked against a closed list of keys and value shapes, so a
// later change cannot slip a credential, OTP, CAPTCHA answer or page HTML into
// storage by adding a field. Implementations of RefreshStore must call these.

export class StoreValidationError extends Error {
  constructor(what: string) {
    super(`Refresh store rejected ${what}`);
    this.name = 'StoreValidationError';
  }
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STEP_KINDS: readonly StepKind[] = ['login', 'balance', 'fds'];
const STEP_STATUSES: readonly StepStatus[] = ['pending', 'running', 'needs_user', 'done', 'failed', 'skipped'];
const RUN_MODES: readonly RunMode[] = ['full', 'retry_failed'];
const RUN_STATUSES: readonly RunStatus[] = ['running', 'done', 'partial', 'cancelled'];
const LOGIN_MODES: readonly LoginMode[] = ['user_types', 'autofill', 'auto'];

type Check = (v: unknown) => boolean;
const isId: Check = (v) => typeof v === 'string' && ID_RE.test(v);
const isNullableId: Check = (v) => v === null || isId(v);
const isTime: Check = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isNullableTime: Check = (v) => v === null || isTime(v);
const oneOf =
  <T>(values: readonly T[], nullable = false): Check =>
  (v) =>
    (nullable && v === null) || values.includes(v as T);

function checkShape(what: string, value: unknown, shape: Record<string, Check>, partial: boolean): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || isSecretRef(value)) {
    throw new StoreValidationError(what);
  }
  const rec = value as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    const check = shape[key];
    if (!check || !check(rec[key]) || isSecretRef(rec[key])) throw new StoreValidationError(`${what}.${key}`);
  }
  if (!partial) {
    for (const key of Object.keys(shape)) {
      if (!(key in rec)) throw new StoreValidationError(`${what}.${key}`);
    }
  }
}

const RUN_SHAPE: Record<keyof RefreshRun, Check> = {
  id: isId,
  recordDate: (v) => typeof v === 'string' && DATE_RE.test(v),
  mode: oneOf(RUN_MODES),
  parentRunId: isNullableId,
  status: oneOf(RUN_STATUSES),
  startedAt: isTime,
  finishedAt: isNullableTime,
};

const STEP_SHAPE: Record<keyof RefreshStep, Check> = {
  id: isId,
  runId: isId,
  order: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0,
  bankLoginId: isId,
  accountId: isNullableId,
  kind: oneOf(STEP_KINDS),
  status: oneOf(STEP_STATUSES),
  errorCode: oneOf(ERROR_CODES, true),
  retryOf: isNullableId,
  startedAt: isNullableTime,
  finishedAt: isNullableTime,
};

const POLICY_SHAPE: Record<Exclude<keyof LoginPolicy, 'loginAttempts'>, Check> = {
  bankLoginId: isId,
  modeCap: oneOf(LOGIN_MODES, true),
  raiseBlockedUntil: isNullableTime,
  lastSecurityPromptAt: isNullableTime,
};

/** Login step ids a LoginAttempts record keeps. */
export const MAX_LEDGER_STEPS = 20;
/** Highest refusedSubmits a record holds (any count at or above a bank's limit blocks alike). */
export const MAX_REFUSED_SUBMITS = 1000;
const ATTEMPTS_SHAPE: Record<keyof LoginAttempts, Check> = {
  refusedSubmits: (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_REFUSED_SUBMITS,
  stepIds: (v) => Array.isArray(v) && v.length <= MAX_LEDGER_STEPS && v.every((x) => isId(x)),
  settledStepId: isNullableId,
  refusedWith: oneOf(['login_rejected', 'captcha_wrong', 'locked'] as const, true),
};

const STEP_PATCH_KEYS: ReadonlyArray<keyof StepPatch> = ['status', 'errorCode', 'startedAt', 'finishedAt'];
const RUN_PATCH_KEYS: ReadonlyArray<keyof RunPatch> = ['status', 'finishedAt'];

function pick(shape: Record<string, Check>, keys: readonly string[]): Record<string, Check> {
  const out: Record<string, Check> = {};
  for (const k of keys) out[k] = shape[k];
  return out;
}

export function validateRun(run: unknown): asserts run is RefreshRun {
  checkShape('run', run, RUN_SHAPE, false);
}
export function validateStep(step: unknown): asserts step is RefreshStep {
  checkShape('step', step, STEP_SHAPE, false);
  const s = step as RefreshStep;
  if ((s.kind === 'login') !== (s.accountId === null)) throw new StoreValidationError('step.accountId');
}
export function validateStepPatch(patch: unknown): asserts patch is StepPatch {
  checkShape('step patch', patch, pick(STEP_SHAPE, STEP_PATCH_KEYS), true);
}
export function validateRunPatch(patch: unknown): asserts patch is RunPatch {
  checkShape('run patch', patch, pick(RUN_SHAPE, RUN_PATCH_KEYS), true);
}
export function validatePolicy(policy: unknown): asserts policy is LoginPolicy {
  if (typeof policy !== 'object' || policy === null || Array.isArray(policy)) throw new StoreValidationError('login policy');
  const { loginAttempts, ...rest } = policy as Record<string, unknown>;
  checkShape('login policy', rest, POLICY_SHAPE, false);
  if ('loginAttempts' in (policy as object)) checkShape('login policy.loginAttempts', loginAttempts, ATTEMPTS_SHAPE, false);
}

// ---- in-memory implementation ----------------------------------------------

/** A copy that shares no nested object with the original. */
function copyPolicy(p: LoginPolicy): LoginPolicy {
  const out: LoginPolicy = { ...p };
  if (p.loginAttempts) out.loginAttempts = { ...p.loginAttempts, stepIds: [...p.loginAttempts.stepIds] };
  return out;
}

export class MemoryRefreshStore implements RefreshStore {
  private runs = new Map<string, RefreshRun>();
  private steps = new Map<string, RefreshStep>();
  private policies = new Map<string, LoginPolicy>();

  async createRun(run: RefreshRun, steps: RefreshStep[]): Promise<void> {
    validateRun(run);
    steps.forEach((s) => validateStep(s));
    if (this.runs.has(run.id)) throw new StoreValidationError('run.id (duplicate)');
    for (const s of steps) {
      if (s.runId !== run.id || this.steps.has(s.id)) throw new StoreValidationError('step.id');
    }
    this.runs.set(run.id, { ...run });
    for (const s of steps) this.steps.set(s.id, { ...s });
  }

  async updateRun(runId: string, patch: RunPatch): Promise<void> {
    validateRunPatch(patch);
    const run = this.runs.get(runId);
    if (!run) throw new StoreValidationError('run (unknown id)');
    this.runs.set(runId, { ...run, ...patch });
  }

  async updateStep(stepId: string, patch: StepPatch): Promise<void> {
    validateStepPatch(patch);
    const step = this.steps.get(stepId);
    if (!step) throw new StoreValidationError('step (unknown id)');
    this.steps.set(stepId, { ...step, ...patch });
  }

  async getRun(runId: string): Promise<RefreshRun | null> {
    const run = this.runs.get(runId);
    return run ? { ...run } : null;
  }

  async listSteps(runId: string): Promise<RefreshStep[]> {
    return [...this.steps.values()]
      .filter((s) => s.runId === runId)
      .sort((a, b) => a.order - b.order)
      .map((s) => ({ ...s }));
  }

  async listRuns(recordDate: string, limit: number): Promise<RefreshRun[]> {
    return [...this.runs.values()]
      .filter((r) => r.recordDate === recordDate)
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit)
      .map((r) => ({ ...r }));
  }

  async latestRun(recordDate: string): Promise<RefreshRun | null> {
    let best: RefreshRun | null = null;
    for (const r of this.runs.values()) {
      if (r.recordDate === recordDate && (!best || r.startedAt >= best.startedAt)) best = r;
    }
    return best ? { ...best } : null;
  }

  async getLoginPolicy(bankLoginId: string): Promise<LoginPolicy | null> {
    const p = this.policies.get(bankLoginId);
    return p ? copyPolicy(p) : null;
  }

  async setLoginPolicy(policy: LoginPolicy): Promise<void> {
    validatePolicy(policy);
    this.policies.set(policy.bankLoginId, copyPolicy(policy));
  }

  /** Test helper: a JSON dump of everything stored, for leak checks. */
  dump(): string {
    return JSON.stringify({
      runs: [...this.runs.values()],
      steps: [...this.steps.values()],
      policies: [...this.policies.values()],
    });
  }
}
