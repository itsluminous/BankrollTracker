/**
 * Synthetic refresh logs for tests and the dev preview, built the way the app builds them: run
 * events through a DiagnosticsRecorder into a store. Times are relative to `now`, ids are fixed
 * synthetic UUIDs, and no name, account number or credential appears.
 */
import type { RefreshEvent, StepView } from '@/lib/refresh/events';
import type { LogRecord } from '../record';
import { DiagnosticsRecorder, type RecorderLogin } from '../recorder';
import { RefreshLogStore, type KeyValueStorage } from '../store';

/** A Map-backed Storage for tests and the preview (never the browser's real localStorage). */
export function memoryKeyValueStorage(): KeyValueStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i) => Array.from(map.keys())[i] ?? null,
    getItem: (k) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

const L_HDFC = '7d1c3a52-0f6e-4c1a-9b8e-2a4f5c6d7e8f';
const L_PNB = '5e6f7a8b-1c2d-4e3f-8a9b-0c1d2e3f4a5b';
const A1 = 'a1b2c3d4-0000-4000-8000-000000000001';
const A2 = 'a1b2c3d4-0000-4000-8000-000000000002';
const A3 = 'a1b2c3d4-0000-4000-8000-000000000003';

export const SAMPLE_LOGINS: RecorderLogin[] = [
  { id: L_HDFC, bank: 'HDFC', loginMode: 'auto' },
  { id: L_PNB, bank: 'PNB', loginMode: 'auto' },
];

function step(id: string, order: number, kind: StepView['kind'], bankLoginId: string, accountId: string | null, accountKind: StepView['accountKind'], over: Partial<StepView> = {}): StepView {
  return {
    id,
    order,
    kind,
    status: 'pending',
    errorCode: null,
    bankLoginId,
    bankLabel: 'synthetic label',
    accountId,
    accountLast4: accountId ? '0000' : null,
    accountKind,
    retryOf: null,
    startedAt: null,
    finishedAt: null,
    ...over,
  };
}

const ENV = { platform: 'Android app' as const, version: '0.1.15', build: 16, android: '14', sdk: 34, webview: '131.0.6778.135', layout: 'mobile' as const, width: 393, height: 851, orientation: 'portrait' as const };

/** Runs `events` through a recorder into `store`. */
export function record(store: RefreshLogStore, events: RefreshEvent[], o: { now?: () => number; network?: () => { online?: unknown; effectiveType?: unknown } } = {}): void {
  const rec = new DiagnosticsRecorder({ store, logins: SAMPLE_LOGINS, env: ENV, now: o.now, network: o.network ?? (() => ({ online: true, effectiveType: '4g' })), schedule: () => () => undefined });
  for (const e of events) rec.onEvent(e);
  rec.dispose();
}

/** An HDFC login that hung after the password and was stopped by the person. */
export function stoppedHdfcEvents(t0: number, runId = '3f9c2a71-5b8e-4d20-9a61-0c7e2b9d4f13'): RefreshEvent[] {
  const s = (sec: number) => t0 + sec * 1000;
  const steps = [
    step('st0', 0, 'login', L_HDFC, null, null),
    step('st1', 1, 'balance', L_HDFC, A1, 'savings'),
    step('st2', 2, 'fds', L_HDFC, A1, 'savings'),
    step('st3', 3, 'balance', L_HDFC, A2, 'current'),
  ];
  const finished = steps.map((x, i) =>
    i === 0
      ? { ...x, status: 'failed' as const, errorCode: 'cancelled' as const, startedAt: s(1), finishedAt: s(399) }
      : { ...x, status: 'skipped' as const, errorCode: 'cancelled' as const, finishedAt: s(399) },
  );
  return [
    { type: 'run_started', at: s(0), runId, recordDate: new Date(t0).toISOString().slice(0, 10), mode: 'full', parentRunId: null, steps },
    { type: 'login_mode', at: s(1), runId, stepId: 'st0', bankLoginId: L_HDFC, requested: 'auto', used: 'auto' },
    { type: 'step_changed', at: s(1), runId, step: { ...steps[0], status: 'running', startedAt: s(1) } },
    { type: 'action', at: s(1), runId, stepId: 'st0', description: 'Open HDFC login page' },
    { type: 'diag_page', at: s(3), runId, stepId: 'st0', page: 'now.hdfc.bank.in /retail-app/', view: 'unknown', notice: null, loading: false },
    { type: 'diag_page', at: s(6), runId, stepId: 'st0', page: 'now.hdfc.bank.in /auth/realms/retail/protocol/openid-connect/auth', view: 'login', notice: null, loading: false },
    { type: 'action', at: s(7), runId, stepId: 'st0', description: 'Fill username' },
    { type: 'action', at: s(7), runId, stepId: 'st0', description: 'Wait for the password field' },
    { type: 'diag_wait', at: s(7), runId, stepId: 'st0', waitId: 1, phase: 'start', kind: 'selector', selector: '#password-step input[type=password]', timeoutMs: 10_000 },
    { type: 'diag_wait', at: s(8), runId, stepId: 'st0', waitId: 1, phase: 'end', kind: 'selector', selector: '#password-step input[type=password]', timeoutMs: 10_000, met: true },
    { type: 'action', at: s(9), runId, stepId: 'st0', description: 'Fill password' },
    { type: 'action', at: s(10), runId, stepId: 'st0', description: 'Submit login' },
    { type: 'diag_page', at: s(14), runId, stepId: 'st0', page: 'now.hdfc.bank.in /retail-app/select-context', view: 'unknown', notice: null, loading: false },
    { type: 'diag_wait', at: s(14), runId, stepId: 'st0', waitId: 2, phase: 'start', kind: 'idle', selector: null, timeoutMs: 15_000 },
    { type: 'diag_wait', at: s(29), runId, stepId: 'st0', waitId: 2, phase: 'end', kind: 'idle', selector: null, timeoutMs: 15_000, met: false },
    { type: 'needs_user', at: s(30), runId, stepId: 'st0', bankLoginId: L_HDFC, kind: 'login', inApp: false, attempt: 1, maxAttempts: 1, deadline: s(330) },
    { type: 'needs_user_cleared', at: s(399), runId, stepId: 'st0', outcome: 'cancelled' },
    {
      type: 'run_finished',
      at: s(399),
      runId,
      summary: {
        runId,
        recordDate: new Date(t0).toISOString().slice(0, 10),
        mode: 'full',
        parentRunId: null,
        status: 'cancelled',
        startedAt: s(0),
        finishedAt: s(399),
        steps: finished,
        accounts: [],
        counts: { total: 4, done: 0, failed: 1, skipped: 3 },
        retryableStepIds: [],
        blockedLogins: [],
      },
    },
  ];
}

/** PNB redirected to its maintenance page before anything was typed. */
export function maintenancePnbEvents(t0: number, runId = '0b7d4e19-2a3c-4f5d-8e6f-7a8b9c0d1e2f'): RefreshEvent[] {
  const s = (sec: number) => t0 + sec * 1000;
  const steps = [step('p0', 0, 'login', L_PNB, null, null), step('p1', 1, 'balance', L_PNB, A3, 'savings')];
  const finished = [
    { ...steps[0], status: 'failed' as const, errorCode: 'bank_maintenance' as const, startedAt: s(1), finishedAt: s(9) },
    { ...steps[1], status: 'skipped' as const, errorCode: 'login_failed' as const, finishedAt: s(9) },
  ];
  return [
    { type: 'run_started', at: s(0), runId, recordDate: new Date(t0).toISOString().slice(0, 10), mode: 'full', parentRunId: null, steps },
    { type: 'login_mode', at: s(1), runId, stepId: 'p0', bankLoginId: L_PNB, requested: 'auto', used: 'autofill' },
    { type: 'step_changed', at: s(1), runId, step: { ...steps[0], status: 'running', startedAt: s(1) } },
    { type: 'action', at: s(1), runId, stepId: 'p0', description: 'Open PNB login page' },
    { type: 'diag_native', at: s(9), runId, stepId: 'p0', code: 'BANK_MAINTENANCE' },
    {
      type: 'run_finished',
      at: s(9),
      runId,
      summary: {
        runId,
        recordDate: new Date(t0).toISOString().slice(0, 10),
        mode: 'full',
        parentRunId: null,
        status: 'partial',
        startedAt: s(0),
        finishedAt: s(9),
        steps: finished,
        accounts: [],
        counts: { total: 2, done: 0, failed: 1, skipped: 1 },
        retryableStepIds: [],
        blockedLogins: [],
      },
    },
  ];
}

/** An HDFC run that read three of four steps; the FD read timed out waiting for the list. */
export function partialHdfcEvents(t0: number, runId = '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d'): RefreshEvent[] {
  const s = (sec: number) => t0 + sec * 1000;
  const steps = [
    step('h0', 0, 'login', L_HDFC, null, null),
    step('h1', 1, 'balance', L_HDFC, A1, 'savings'),
    step('h2', 2, 'fds', L_HDFC, A1, 'savings'),
    step('h3', 3, 'balance', L_HDFC, A2, 'current'),
  ];
  const done = (x: StepView, a: number, b: number) => ({ ...x, status: 'done' as const, startedAt: s(a), finishedAt: s(b) });
  const finished = [done(steps[0], 1, 40), done(steps[1], 41, 50), { ...steps[2], status: 'failed' as const, errorCode: 'layout_changed' as const, startedAt: s(51), finishedAt: s(75) }, done(steps[3], 76, 84)];
  return [
    { type: 'run_started', at: s(0), runId, recordDate: new Date(t0).toISOString().slice(0, 10), mode: 'full', parentRunId: null, steps },
    { type: 'login_mode', at: s(1), runId, stepId: 'h0', bankLoginId: L_HDFC, requested: 'auto', used: 'auto' },
    { type: 'step_changed', at: s(51), runId, step: { ...steps[2], status: 'running', startedAt: s(51) } },
    { type: 'action', at: s(51), runId, stepId: 'h2', description: 'Click "FD/RD"' },
    { type: 'diag_page', at: s(53), runId, stepId: 'h2', page: 'now.hdfc.bank.in /retail-app/deposits', view: 'fds', notice: null, loading: false },
    { type: 'action', at: s(53), runId, stepId: 'h2', description: 'Wait for Fixed Deposits' },
    { type: 'diag_wait', at: s(53), runId, stepId: 'h2', waitId: 3, phase: 'start', kind: 'selector', selector: 'bb-fd-list bb-common-mask-account-number', timeoutMs: 10_000 },
    { type: 'diag_wait', at: s(63), runId, stepId: 'h2', waitId: 3, phase: 'end', kind: 'selector', selector: 'bb-fd-list bb-common-mask-account-number', timeoutMs: 10_000, met: false },
    {
      type: 'run_finished',
      at: s(84),
      runId,
      summary: {
        runId,
        recordDate: new Date(t0).toISOString().slice(0, 10),
        mode: 'full',
        parentRunId: null,
        status: 'partial',
        startedAt: s(0),
        finishedAt: s(84),
        steps: finished,
        accounts: [],
        counts: { total: 4, done: 3, failed: 1, skipped: 0 },
        retryableStepIds: [],
        blockedLogins: [],
      },
    },
  ];
}

/** A store holding the three sample runs: today, 2 days ago and 4 days ago. */
export function sampleStore(now: number = Date.now()): { store: RefreshLogStore; records: LogRecord[] } {
  const store = new RefreshLogStore(memoryKeyValueStorage(), () => now);
  const day = 24 * 60 * 60 * 1000;
  record(store, stoppedHdfcEvents(now - 2 * 60 * 60 * 1000));
  record(store, maintenancePnbEvents(now - 2 * day));
  record(store, partialHdfcEvents(now - 4 * day));
  return { store, records: store.list() };
}
