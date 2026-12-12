/**
 * What the refresh log keeps of one run, on the phone (localStorage, store.ts). Every field is
 * already reduced by the allowlist (allowlist.ts) when it is recorded, and checked again by
 * sanitizeRecord when it is read back, so a record edited outside the app cannot put anything else
 * in a shared log. Logins and accounts are only positions ("Login 1", "account 1"); no id, name,
 * account digit, balance or page text is ever held.
 */
import type { ErrorCode, LoginMode, RunMode, RunStatus, StepKind, StepStatus } from '@/lib/refresh/types';
import {
  ACCOUNT_KINDS,
  actionText,
  BANKS,
  EFFECTIVE_TYPES,
  epochMs,
  errorCode,
  intIn,
  isoDate,
  LAYOUTS,
  LOGIN_MODES,
  NATIVE_CODES,
  NET_ERRORS,
  NOTICES,
  oneOf,
  ORIENTATIONS,
  pageText,
  PERSON_KINDS,
  PERSON_OUTCOMES,
  PLATFORMS,
  RUN_MODES,
  RUN_STATUSES,
  STEP_KINDS,
  STEP_STATUSES,
  uuid,
  version,
  VIEWS,
  WAIT_KINDS,
} from './allowlist';

export const LOG_FORMAT = 1;

export interface LogEnv {
  platform: (typeof PLATFORMS)[number];
  version?: string;
  build?: number;
  android?: string;
  sdk?: number;
  webview?: string;
  layout?: (typeof LAYOUTS)[number];
  width?: number;
  height?: number;
  orientation?: (typeof ORIENTATIONS)[number];
  online?: boolean;
  effectiveType?: (typeof EFFECTIVE_TYPES)[number];
}

export interface LogRun {
  id: string;
  recordDate: string;
  mode: RunMode;
  parentRunId: string | null;
  status: RunStatus;
  startedAt: number;
  finishedAt: number | null;
}

export interface LogLogin {
  /** One of the adapters' banks, or null for a bank this build does not know. */
  bank: string | null;
  modeUsed: LoginMode | null;
  modeSet: LoginMode | null;
}

export interface LogStep {
  order: number;
  kind: StepKind;
  status: StepStatus;
  errorCode: ErrorCode | null;
  /** 1-based position of its login in the run. */
  login: number;
  /** 1-based position of its account in the run, null for a login step. */
  account: number | null;
  accountKind: (typeof ACCOUNT_KINDS)[number] | null;
  startedAt: number | null;
  finishedAt: number | null;
}

/** One trace line, under the step (by order) it happened in. */
export type LogEntry =
  | { t: 'page'; at: number; step: number; page: string | null; view: (typeof VIEWS)[number] | null; notice: (typeof NOTICES)[number] | null; loading: boolean }
  | { t: 'action'; at: number; step: number; text: string }
  | { t: 'wait'; at: number; step: number; id: number; kind: (typeof WAIT_KINDS)[number]; limitS: number; met: boolean | null; endAt: number | null }
  | { t: 'native'; at: number; step: number; code: (typeof NATIVE_CODES)[number] }
  | { t: 'net'; at: number; step: number; code: number }
  | { t: 'blocked'; at: number; step: number; maintenance: boolean }
  | { t: 'renderer'; at: number; step: number }
  | { t: 'person'; at: number; step: number; kind: (typeof PERSON_KINDS)[number]; outcome: (typeof PERSON_OUTCOMES)[number] };

export interface LogRecord {
  v: typeof LOG_FORMAT;
  run: LogRun;
  env: LogEnv;
  logins: LogLogin[];
  steps: LogStep[];
  entries: LogEntry[];
  /** Entries dropped to keep the record within its limits (oldest first). */
  dropped: number;
  /** True for a record built from the database only (the web): it has steps and no trace. */
  stepsOnly?: boolean;
}

const MAX_STEPS = 400;
const MAX_LOGINS = 50;
export const MAX_ENTRIES = 400;
/** Largest wait limit kept, in seconds; with the 999 step cap no logged number other than an id, date, time or version reaches 4 digits. */
export const MAX_LIMIT_S = 999;
const MAX_ORDER = 999;

const obj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);

/** The device facts, each through its validator; any other field is dropped. */
export function sanitizeEnv(v: unknown): LogEnv | null {
  const o = obj(v);
  const platform = o ? oneOf(o.platform, PLATFORMS) : null;
  if (!o || !platform) return null;
  const env: LogEnv = { platform };
  const put = <K extends keyof LogEnv>(k: K, x: LogEnv[K] | null) => {
    if (x !== null && x !== undefined) env[k] = x;
  };
  put('version', version(o.version));
  put('build', intIn(o.build, 1, 2_100_000_000));
  put('android', version(o.android));
  put('sdk', intIn(o.sdk, 21, 99));
  put('webview', version(o.webview));
  put('layout', oneOf(o.layout, LAYOUTS));
  put('width', intIn(o.width, 1, 9999));
  put('height', intIn(o.height, 1, 9999));
  put('orientation', oneOf(o.orientation, ORIENTATIONS));
  put('online', bool(o.online));
  put('effectiveType', oneOf(o.effectiveType, EFFECTIVE_TYPES));
  return env;
}

function sanitizeRun(v: unknown): LogRun | null {
  const o = obj(v);
  if (!o) return null;
  const id = uuid(o.id);
  const recordDate = isoDate(o.recordDate);
  const mode = oneOf(o.mode, RUN_MODES);
  const status = oneOf(o.status, RUN_STATUSES);
  const startedAt = epochMs(o.startedAt);
  if (!id || !recordDate || !mode || !status || startedAt === null) return null;
  return { id, recordDate, mode, parentRunId: uuid(o.parentRunId), status, startedAt, finishedAt: epochMs(o.finishedAt) };
}

function sanitizeLogin(v: unknown): LogLogin | null {
  const o = obj(v);
  if (!o) return null;
  return { bank: oneOf(o.bank, BANKS), modeUsed: oneOf(o.modeUsed, LOGIN_MODES), modeSet: oneOf(o.modeSet, LOGIN_MODES) };
}

function sanitizeStep(v: unknown, logins: number): LogStep | null {
  const o = obj(v);
  if (!o) return null;
  const order = intIn(o.order, 0, MAX_ORDER);
  const kind = oneOf(o.kind, STEP_KINDS);
  const status = oneOf(o.status, STEP_STATUSES);
  const login = intIn(o.login, 1, logins);
  if (order === null || !kind || !status || login === null) return null;
  return {
    order,
    kind,
    status,
    errorCode: errorCode(o.errorCode),
    login,
    account: kind === 'login' ? null : intIn(o.account, 1, MAX_STEPS),
    accountKind: kind === 'login' ? null : oneOf(o.accountKind, ACCOUNT_KINDS),
    startedAt: epochMs(o.startedAt),
    finishedAt: epochMs(o.finishedAt),
  };
}

/** One entry checked field by field; null when it is not one the log knows. */
export function sanitizeEntry(v: unknown): LogEntry | null {
  const o = obj(v);
  if (!o) return null;
  const at = epochMs(o.at);
  const step = intIn(o.step, 0, MAX_ORDER);
  if (at === null || step === null) return null;
  switch (o.t) {
    case 'page':
      return { t: 'page', at, step, page: o.page === null ? null : pageText(o.page) ?? '?', view: oneOf(o.view, VIEWS), notice: oneOf(o.notice, NOTICES), loading: o.loading === true };
    case 'action':
      return { t: 'action', at, step, text: actionText(o.text) };
    case 'wait': {
      const kind = oneOf(o.kind, WAIT_KINDS);
      const id = intIn(o.id, 1, 1_000_000);
      const limitS = intIn(o.limitS, 0, MAX_LIMIT_S);
      if (!kind || id === null || limitS === null) return null;
      return { t: 'wait', at, step, id, kind, limitS, met: bool(o.met), endAt: epochMs(o.endAt) };
    }
    case 'native': {
      const code = oneOf(o.code, NATIVE_CODES);
      return code ? { t: 'native', at, step, code } : null;
    }
    case 'net': {
      const code = intIn(o.code, -16, -1);
      return code !== null && NET_ERRORS[code] ? { t: 'net', at, step, code } : null;
    }
    case 'blocked':
      return { t: 'blocked', at, step, maintenance: o.maintenance === true };
    case 'renderer':
      return { t: 'renderer', at, step };
    case 'person': {
      const kind = oneOf(o.kind, PERSON_KINDS);
      const outcome = oneOf(o.outcome, PERSON_OUTCOMES);
      return kind && outcome ? { t: 'person', at, step, kind, outcome } : null;
    }
    default:
      return null;
  }
}

/**
 * A record as read back from storage, checked field by field; null when it is not a log record.
 * Unknown fields are dropped and unknown values become null, so only what the allowlist names
 * survives.
 */
export function sanitizeRecord(v: unknown): LogRecord | null {
  const o = obj(v);
  if (!o || o.v !== LOG_FORMAT) return null;
  const run = sanitizeRun(o.run);
  const env = sanitizeEnv(o.env);
  if (!run || !env || !Array.isArray(o.logins) || !Array.isArray(o.steps) || !Array.isArray(o.entries)) return null;
  const logins: LogLogin[] = [];
  for (const l of o.logins.slice(0, MAX_LOGINS)) {
    const x = sanitizeLogin(l);
    if (!x) return null;
    logins.push(x);
  }
  const steps = o.steps.slice(0, MAX_STEPS).map((s) => sanitizeStep(s, logins.length)).filter((s): s is LogStep => s !== null);
  const entries = o.entries.slice(-MAX_ENTRIES).map(sanitizeEntry).filter((e): e is LogEntry => e !== null);
  const dropped = intIn(o.dropped, 0, 1_000_000) ?? 0;
  return { v: LOG_FORMAT, run, env, logins, steps, entries, dropped, ...(o.stepsOnly === true ? { stepsOnly: true } : {}) };
}
