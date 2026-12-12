/**
 * Where the Refresh logs page gets its runs.
 * - In the Android app: the detailed logs this phone kept (store.ts).
 * - On the web: the step list of each unfinished run from the database (refresh_runs and
 *   refresh_steps), built into the same LogRecord shape with no trace (stepsOnly).
 * Both list runs of the last 10 days that did not finish: failed, partly done, stopped or left running.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { listBankAccounts, listBankLogins, listRefreshSteps, listUnfinishedRefreshRuns } from '@/lib/db/bank-refresh-repo';
import type { BankAccount, BankLogin, RefreshRun, RefreshStep } from '@/lib/db/bank-refresh-types';
import { STALE_RUN_MS } from '@/lib/refresh/plan';
import { isRecording } from './recorder';
import { LOG_FORMAT, sanitizeRecord, type LogRecord } from './record';
import { MAX_LOG_DAYS, MAX_LOG_RUNS, type RefreshLogStore } from './store';

export interface RefreshLogSource {
  /** Detailed (phone) or steps only (web). */
  kind: 'device' | 'database';
  /** Unfinished runs of the last 10 days, newest first. */
  list(): Promise<LogRecord[]>;
}

/** The phone's own logs; a run still being recorded in this app is left out until it ends. */
export function deviceLogSource(store: RefreshLogStore): RefreshLogSource {
  return {
    kind: 'device',
    list: async () => store.list().filter((r) => r.run.status !== 'done' && !isRecording(r.run.id)),
  };
}

const ms = (iso: string | null): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/**
 * A database run as a steps-only LogRecord. Logins and accounts are numbered in step order, as on
 * the phone; only each login's bank and mode and each account's kind are read from Settings.
 */
export function stepsRecord(run: RefreshRun, steps: readonly RefreshStep[], logins: readonly BankLogin[], accounts: readonly BankAccount[]): LogRecord | null {
  const loginNo = new Map<string, number>();
  const accountNo = new Map<string, number>();
  const ordered = [...steps].sort((a, b) => a.stepOrder - b.stepOrder);
  for (const s of ordered) {
    if (!loginNo.has(s.bankLoginId)) loginNo.set(s.bankLoginId, loginNo.size + 1);
    if (s.bankAccountId && !accountNo.has(s.bankAccountId)) accountNo.set(s.bankAccountId, accountNo.size + 1);
  }
  const loginById = new Map(logins.map((l) => [l.id, l]));
  const kindById = new Map(accounts.map((a) => [a.id, a.kind]));
  const raw = {
    v: LOG_FORMAT,
    run: {
      id: run.id,
      recordDate: run.recordDate,
      mode: run.mode,
      parentRunId: run.parentRunId,
      status: run.status,
      startedAt: ms(run.startedAt),
      finishedAt: ms(run.finishedAt),
    },
    env: { platform: 'Web app' },
    logins: [...loginNo.keys()].map((id) => ({ bank: loginById.get(id)?.bank ?? null, modeUsed: null, modeSet: loginById.get(id)?.loginMode ?? null })),
    steps: ordered.map((s) => ({
      order: s.stepOrder,
      kind: s.kind,
      status: s.status,
      errorCode: s.errorCode,
      login: loginNo.get(s.bankLoginId),
      account: s.bankAccountId ? accountNo.get(s.bankAccountId) : null,
      accountKind: s.bankAccountId ? kindById.get(s.bankAccountId) ?? null : null,
      startedAt: ms(s.startedAt),
      finishedAt: ms(s.finishedAt),
    })),
    entries: [],
    dropped: 0,
    stepsOnly: true,
  };
  // Through the same check as a stored record, so the web log holds only what the allowlist names.
  return sanitizeRecord(raw);
}

/** yyyy-MM-dd of the first day kept (today and the 9 days before it). */
export function firstKeptDate(now: number): string {
  const d = new Date(now);
  d.setDate(d.getDate() - (MAX_LOG_DAYS - 1));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function databaseLogSource(client: SupabaseClient, now: () => number = Date.now): RefreshLogSource {
  return {
    kind: 'database',
    async list() {
      const at = now();
      // A run still "running" within the engine's stale limit may be going on the phone right now:
      // it is not listed until it ends or goes stale (STALE_RUN_MS, the rule the app uses elsewhere).
      const runs = (await listUnfinishedRefreshRuns(client, firstKeptDate(at), MAX_LOG_RUNS)).filter((r) => {
        if (r.status !== 'running') return true;
        const started = ms(r.startedAt);
        return started !== null && at - started >= STALE_RUN_MS;
      });
      if (runs.length === 0) return [];
      const [logins, accounts, steps] = await Promise.all([listBankLogins(client), listBankAccounts(client), Promise.all(runs.map((r) => listRefreshSteps(client, r.id)))]);
      return runs.map((r, i) => stepsRecord(r, steps[i], logins, accounts)).filter((r): r is LogRecord => r !== null);
    },
  };
}
