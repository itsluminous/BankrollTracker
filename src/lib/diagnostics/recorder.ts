/**
 * DiagnosticsRecorder: turns one refresh run's events (the engine's onEvent, plus the bank page's
 * native events) into a LogRecord and keeps it on the phone (store.ts) while the run did not
 * finish. Every value is reduced by the allowlist as it is recorded: raw values (labels, account
 * digits, balances, URLs, page text, CAPTCHA images) are never kept, not even for a moment in the
 * stored record. A run that ends done is removed; any other run's log stays for the Refresh logs page.
 */
import type { RefreshEvent, StepView } from '@/lib/refresh/events';
import type { LoginMode } from '@/lib/refresh/types';
import {
  ACCOUNT_KINDS,
  actionText,
  BANKS,
  epochMs,
  errorCode,
  intIn,
  isoDate,
  LOGIN_MODES,
  NATIVE_CODES,
  NOTICES,
  oneOf,
  pageText,
  PERSON_KINDS,
  RUN_MODES,
  RUN_STATUSES,
  STEP_KINDS,
  STEP_STATUSES,
  uuid,
  VIEWS,
  WAIT_KINDS,
} from './allowlist';
import { LOG_FORMAT, MAX_LIMIT_S, sanitizeEntry, sanitizeEnv, type LogEntry, type LogEnv, type LogRecord, type LogStep } from './record';
import { dropOldest, MAX_LOG_ENTRIES, setRecording, type RefreshLogStore } from './store';

/** The bank page's native events the log takes (BankWebView plugin listeners). */
export type NativeDiagEvent =
  | { type: 'netError'; code: unknown }
  | { type: 'rendererGone' }
  | { type: 'navigationBlocked'; maintenance: unknown };

/** The logins of the run, as the engine got them; only the id (to number them), bank and mode are read. */
export interface RecorderLogin {
  id: string;
  bank: string;
  loginMode: LoginMode;
}

/** Runs being recorded now in this app (store.ts), so the Refresh logs page does not list a run still going. */
export { isRecording } from './store';
/** Entries a run keeps in memory before the oldest go (the stored copy keeps at most MAX_LOG_ENTRIES). */
const MEMORY_ENTRIES = 2 * MAX_LOG_ENTRIES;

/** An idle wait met this fast is the routine settle after every action: not worth a line. */
const QUICK_IDLE_MS = 1000;
const FLUSH_MS = 1000;

export interface RecorderOptions {
  store: RefreshLogStore;
  logins: readonly RecorderLogin[];
  env: LogEnv;
  now?: () => number;
  /** Network state at the end of the run (navigator.onLine and connection.effectiveType). */
  network?: () => { online?: unknown; effectiveType?: unknown };
  /** Timer for the delayed save; tests pass a manual one. */
  schedule?: (fn: () => void, ms: number) => () => void;
}

export class DiagnosticsRecorder {
  private record: LogRecord | null = null;
  private readonly stepOrder = new Map<string, number>();
  private readonly loginNo = new Map<string, number>();
  private readonly accountNo = new Map<string, number>();
  private readonly waits = new Map<number, LogEntry & { t: 'wait' }>();
  private currentStep: number | null = null;
  private env: LogEnv;
  private cancelFlush: (() => void) | null = null;
  private finished = false;
  private readonly now: () => number;
  private readonly schedule: (fn: () => void, ms: number) => () => void;

  constructor(private readonly o: RecorderOptions) {
    this.env = sanitizeEnv(o.env) ?? { platform: 'Android app' };
    this.now = o.now ?? Date.now;
    this.schedule =
      o.schedule ??
      ((fn, ms) => {
        const id = setTimeout(fn, ms);
        return () => clearTimeout(id);
      });
  }

  /** Device facts that arrive after the run started (the native info call). */
  setEnv(env: Partial<LogEnv>): void {
    // Only the fields the allowlist names, each through its validator.
    this.env = sanitizeEnv({ ...this.env, ...env, platform: this.env.platform }) ?? this.env;
    if (this.record) {
      this.record.env = this.env;
      this.dirty();
    }
  }

  /** The engine's onEvent. Never throws. */
  onEvent(e: RefreshEvent): void {
    try {
      this.handle(e);
    } catch {
      // The log must never stop a refresh.
    }
  }

  /** A native event of the bank page, put under the step running now. Never throws. */
  onNative(e: NativeDiagEvent): void {
    try {
      if (!this.record || this.finished || this.currentStep === null) return;
      const at = this.now();
      const step = this.currentStep;
      if (e.type === 'netError') this.push({ t: 'net', at, step, code: intIn(e.code, -16, -1) ?? -1 });
      else if (e.type === 'rendererGone') this.push({ t: 'renderer', at, step });
      else if (e.type === 'navigationBlocked') this.push({ t: 'blocked', at, step, maintenance: e.maintenance === true });
    } catch {
      // Never stops a refresh.
    }
  }

  /** Saves now (and stops a pending delayed save). */
  flush(): void {
    try {
      this.cancelFlush?.();
      this.cancelFlush = null;
      if (!this.record) return;
      if (this.finished && this.record.run.status === 'done') {
        this.o.store.delete(this.record.run.id);
        return;
      }
      this.o.store.save(this.record);
    } catch {
      // The log must never stop a refresh.
    }
  }

  /** Ends recording: saves what there is. Never throws. */
  dispose(): void {
    if (this.record) setRecording(this.record.run.id, false);
    this.flush();
    try {
      // A run that ended without run_finished was saved as running, with no prune: prune now.
      if (this.record?.run.status === 'running') this.o.store.list();
    } catch {
      // Never stops a refresh.
    }
  }

  private dirty(): void {
    if (this.cancelFlush) return;
    this.cancelFlush = this.schedule(() => {
      this.cancelFlush = null;
      this.flush();
    }, FLUSH_MS);
  }

  private push(entry: LogEntry): void {
    const r = this.record;
    if (!r) return;
    // Checked once more the same way a stored record is read back.
    const clean = sanitizeEntry(entry);
    if (!clean) return;
    if (clean.t === 'page') {
      const last = [...r.entries].reverse().find((x) => x.t === 'page' && x.step === clean.step);
      // A page read again unchanged (the engine re-reads while it waits) is one line.
      if (last && last.t === 'page' && last.page === clean.page && last.view === clean.view && last.notice === clean.notice && last.loading === clean.loading) return;
    }
    r.entries.push(clean);
    if (clean.t === 'wait') this.waits.set(clean.id, clean);
    if (r.entries.length > MEMORY_ENTRIES) {
      const kept = dropOldest(r, r.entries.length - MAX_LOG_ENTRIES);
      r.entries = kept.entries;
      r.dropped = kept.dropped;
    }
    this.dirty();
  }

  private stepOf(stepId: string): number | null {
    return this.stepOrder.get(stepId) ?? null;
  }

  private toStep(s: StepView): LogStep | null {
    const order = intIn(s.order, 0, 999);
    const kind = oneOf(s.kind, STEP_KINDS);
    const status = oneOf(s.status, STEP_STATUSES);
    if (order === null || !kind || !status) return null;
    if (!this.loginNo.has(s.bankLoginId)) this.loginNo.set(s.bankLoginId, this.loginNo.size + 1);
    let account: number | null = null;
    if (kind !== 'login' && s.accountId) {
      if (!this.accountNo.has(s.accountId)) this.accountNo.set(s.accountId, this.accountNo.size + 1);
      account = this.accountNo.get(s.accountId) ?? null;
    }
    return {
      order,
      kind,
      status,
      errorCode: errorCode(s.errorCode),
      login: this.loginNo.get(s.bankLoginId) as number,
      account,
      accountKind: kind === 'login' ? null : oneOf(s.accountKind, ACCOUNT_KINDS),
      startedAt: epochMs(s.startedAt),
      finishedAt: epochMs(s.finishedAt),
    };
  }

  private updateStep(s: StepView): void {
    const r = this.record;
    const order = this.stepOf(s.id);
    if (!r || order === null) return;
    const i = r.steps.findIndex((x) => x.order === order);
    const next = this.toStep(s);
    if (i < 0 || !next) return;
    r.steps[i] = next;
    if (next.status === 'running' || next.status === 'needs_user') this.currentStep = order;
  }

  private handle(e: RefreshEvent): void {
    if (e.type === 'run_started') {
      const id = uuid(e.runId);
      const recordDate = isoDate(e.recordDate);
      const mode = oneOf(e.mode, RUN_MODES);
      const startedAt = epochMs(e.at);
      if (!id || !recordDate || !mode || startedAt === null) return;
      const steps: LogStep[] = [];
      for (const s of e.steps) {
        const st = this.toStep(s);
        if (!st) continue;
        this.stepOrder.set(s.id, st.order);
        steps.push(st);
      }
      const byId = new Map(this.o.logins.map((l) => [l.id, l]));
      const logins = [...this.loginNo.keys()].map((loginId) => {
        const l = byId.get(loginId);
        return { bank: oneOf(l?.bank, BANKS), modeUsed: null, modeSet: oneOf(l?.loginMode, LOGIN_MODES) };
      });
      this.record = {
        v: LOG_FORMAT,
        run: { id, recordDate, mode, parentRunId: uuid(e.parentRunId), status: 'running', startedAt, finishedAt: null },
        env: this.env,
        logins,
        steps,
        entries: [],
        dropped: 0,
      };
      setRecording(id, true);
      this.flush();
      return;
    }
    const r = this.record;
    if (!r || this.finished || e.runId !== r.run.id) return;
    const at = epochMs(e.at) ?? this.now();
    switch (e.type) {
      case 'step_changed':
        this.updateStep(e.step);
        this.dirty();
        return;
      case 'login_mode': {
        const n = this.loginNo.get(e.bankLoginId);
        const l = n ? r.logins[n - 1] : undefined;
        if (l) {
          l.modeUsed = oneOf(e.used, LOGIN_MODES);
          l.modeSet = oneOf(e.requested, LOGIN_MODES);
          this.dirty();
        }
        return;
      }
      case 'action': {
        const step = this.stepOf(e.stepId);
        if (step !== null) this.push({ t: 'action', at, step, text: actionText(e.description) });
        return;
      }
      case 'diag_page': {
        const step = this.stepOf(e.stepId);
        if (step !== null) this.push({ t: 'page', at, step, page: e.page === null ? null : pageText(e.page) ?? '?', view: oneOf(e.view, VIEWS), notice: oneOf(e.notice, NOTICES), loading: e.loading === true });
        return;
      }
      case 'diag_wait': {
        const step = this.stepOf(e.stepId);
        const id = intIn(e.waitId, 1, 1_000_000);
        if (step === null || id === null) return;
        if (e.phase === 'start') {
          const kind = oneOf(e.kind, WAIT_KINDS);
          if (!kind) return;
          const ms = typeof e.timeoutMs === 'number' && Number.isFinite(e.timeoutMs) ? e.timeoutMs : 0;
          const limitS = Math.min(MAX_LIMIT_S, Math.max(0, Math.round(ms / 1000)));
          // The kind only: a selector is never kept, so nothing a page could put in one is logged.
          this.push({ t: 'wait', at, step, id, kind, limitS, met: null, endAt: null });
          return;
        }
        const w = this.waits.get(id);
        if (!w) return;
        this.waits.delete(id);
        w.met = typeof e.met === 'boolean' ? e.met : null;
        w.endAt = at;
        if (w.kind === 'idle' && w.met === true && at - w.at < QUICK_IDLE_MS) {
          const i = r.entries.lastIndexOf(w);
          if (i >= 0) r.entries.splice(i, 1);
        }
        this.dirty();
        return;
      }
      case 'diag_native': {
        const step = this.stepOf(e.stepId);
        if (step !== null) this.push({ t: 'native', at, step, code: oneOf(e.code, NATIVE_CODES) ?? 'UNKNOWN' });
        return;
      }
      case 'needs_user': {
        const step = this.stepOf(e.stepId);
        const kind = oneOf(e.kind, PERSON_KINDS);
        // The CAPTCHA image the event may carry is never read.
        if (step !== null && kind) this.push({ t: 'person', at, step, kind, outcome: 'asked' });
        return;
      }
      case 'needs_user_cleared': {
        const step = this.stepOf(e.stepId);
        const asked = [...r.entries].reverse().find((x) => x.t === 'person' && x.step === step);
        const kind = asked && asked.t === 'person' ? asked.kind : null;
        if (step !== null && kind) this.push({ t: 'person', at, step, kind, outcome: e.outcome });
        return;
      }
      case 'run_finished': {
        for (const s of e.summary.steps) this.updateStep(s);
        r.run.status = oneOf(e.summary.status, RUN_STATUSES) ?? 'partial';
        r.run.finishedAt = epochMs(e.summary.finishedAt) ?? at;
        const net = this.o.network?.() ?? {};
        this.env = sanitizeEnv({ ...this.env, online: net.online, effectiveType: net.effectiveType }) ?? this.env;
        r.env = this.env;
        this.finished = true;
        this.currentStep = null;
        setRecording(r.run.id, false);
        this.flush();
        return;
      }
      default:
        return;
    }
  }
}

/** navigator's network state, for the log's "Network at failure" line. */
export function browserNetwork(): { online?: unknown; effectiveType?: unknown } {
  if (typeof navigator === 'undefined') return {};
  const conn = (navigator as Navigator & { connection?: { effectiveType?: unknown } }).connection;
  return { online: navigator.onLine, effectiveType: conn?.effectiveType };
}
