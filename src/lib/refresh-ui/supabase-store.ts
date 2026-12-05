import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createRefreshRun,
  getLatestRunForDate,
  getRefreshRun,
  insertRefreshSteps,
  listRefreshSteps,
  updateRefreshRun,
  updateRefreshStep,
} from '@/lib/db/bank-refresh-repo';
import type { RefreshRun as DbRun, RefreshStep as DbStep } from '@/lib/db/bank-refresh-types';
import {
  ERROR_CODES,
  planFull,
  validateRun,
  validateRunPatch,
  validateStep,
  validateStepPatch,
  type ErrorCode,
  type LoginPolicy,
  type LoginTarget,
  type RefreshRun,
  type RefreshStep,
  type RefreshStore,
  type RunPatch,
  type StepKind,
  type StepPatch,
} from '@/lib/refresh';
import type { PolicyStore } from './local-policy-store';

export interface SupabaseRefreshStoreOptions {
  client: SupabaseClient;
  /** Short device label stored with each run, for example "Android app". */
  device: string;
  /** Current Settings, in order; steps are ordered by it because the table has no order column. */
  getLogins: () => readonly LoginTarget[];
  /** Login policies stay on the device (no schema change). */
  policies: PolicyStore;
}

const KIND_RANK: Record<StepKind, number> = { login: 0, balance: 1, fds: 2 };

function toMs(iso: string): number;
function toMs(iso: string | null): number | null;
function toMs(iso: string | null): number | null {
  if (iso === null) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function toIso(ms: number | null | undefined): string | null {
  return ms == null ? null : new Date(ms).toISOString();
}

/** Postgres unique_violation, as Supabase reports it. */
function isDuplicateKey(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === '23505';
}

/** A code written by another app version that this one does not know reads as host_error. */
function toErrorCode(code: string | null): ErrorCode | null {
  if (code === null) return null;
  return (ERROR_CODES as readonly string[]).includes(code) ? (code as ErrorCode) : 'host_error';
}

function fromDbRun(row: DbRun): RefreshRun {
  return {
    id: row.id,
    recordDate: row.recordDate,
    mode: row.mode,
    parentRunId: row.parentRunId,
    status: row.status,
    startedAt: toMs(row.startedAt) ?? 0,
    finishedAt: toMs(row.finishedAt),
  };
}

/**
 * Steps come back without an order. Order them as a full refresh over the
 * current Settings would (login, then each account's balance and fds); steps
 * for logins or accounts no longer in Settings go last, by kind then id.
 */
export function orderSteps(rows: readonly DbStep[], logins: readonly LoginTarget[]): RefreshStep[] {
  const position = new Map<string, number>();
  planFull(logins).forEach((p, i) => position.set(`${p.bankLoginId}|${p.accountId ?? ''}|${p.kind}`, i));
  const sorted = [...rows].sort((a, b) => {
    const pa = position.get(`${a.bankLoginId}|${a.bankAccountId ?? ''}|${a.kind}`) ?? Number.MAX_SAFE_INTEGER;
    const pb = position.get(`${b.bankLoginId}|${b.bankAccountId ?? ''}|${b.kind}`) ?? Number.MAX_SAFE_INTEGER;
    if (pa !== pb) return pa - pb;
    if (KIND_RANK[a.kind] !== KIND_RANK[b.kind]) return KIND_RANK[a.kind] - KIND_RANK[b.kind];
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return sorted.map((row, order) => ({
    id: row.id,
    runId: row.runId,
    order,
    bankLoginId: row.bankLoginId,
    accountId: row.bankAccountId,
    kind: row.kind,
    status: row.status,
    errorCode: toErrorCode(row.errorCode),
    retryOf: null,
    startedAt: toMs(row.startedAt),
    finishedAt: toMs(row.finishedAt),
  }));
}

/**
 * The engine's RefreshStore over src/lib/db (refresh_runs and refresh_steps).
 * Every write is checked with the engine's closed-shape validators first, so
 * nothing but ids, codes, statuses and times can reach the tables.
 *
 * Not stored: step order (derived, see orderSteps) and retryOf (always null).
 */
export class SupabaseRefreshStore implements RefreshStore {
  /** createRun is retried by the engine; these keep a retry from inserting twice. */
  private readonly createdRuns = new Set<string>();
  private readonly createdSteps = new Set<string>();

  constructor(private readonly o: SupabaseRefreshStoreOptions) {}

  async createRun(run: RefreshRun, steps: RefreshStep[]): Promise<void> {
    validateRun(run);
    steps.forEach((s) => validateStep(s));
    if (steps.some((s) => s.runId !== run.id)) throw new Error('step belongs to another run');
    if (!this.createdRuns.has(run.id)) {
      try {
        await createRefreshRun(this.o.client, {
          id: run.id,
          recordDate: run.recordDate,
          mode: run.mode,
          parentRunId: run.parentRunId,
          device: this.o.device,
        });
      } catch (e) {
        // An earlier try committed but its response was lost: the row is ours, so carry on.
        if (!isDuplicateKey(e) || !(await getRefreshRun(this.o.client, run.id))) throw e;
      }
      this.createdRuns.add(run.id);
    }
    let missing = [...steps].sort((a, b) => a.order - b.order).filter((s) => !this.createdSteps.has(s.id));
    const insert = (list: RefreshStep[]) =>
      insertRefreshSteps(
        this.o.client,
        list.map((s) => ({ id: s.id, runId: s.runId, bankLoginId: s.bankLoginId, bankAccountId: s.accountId, kind: s.kind, status: s.status })),
      );
    if (missing.length) {
      try {
        await insert(missing);
      } catch (e) {
        if (!isDuplicateKey(e)) throw e;
        // Keep the steps this run already has; insert the rest. A clash with any other row still throws.
        const have = new Set((await listRefreshSteps(this.o.client, run.id)).map((r) => r.id));
        missing.filter((s) => have.has(s.id)).forEach((s) => this.createdSteps.add(s.id));
        missing = missing.filter((s) => !have.has(s.id));
        if (missing.length) await insert(missing);
      }
      missing.forEach((s) => this.createdSteps.add(s.id));
    }
  }

  async updateRun(runId: string, patch: RunPatch): Promise<void> {
    validateRunPatch(patch);
    const update: { status?: RunPatch['status']; finishedAt?: string | null } = {};
    if (patch.status !== undefined) update.status = patch.status;
    if (patch.finishedAt !== undefined) update.finishedAt = toIso(patch.finishedAt);
    await updateRefreshRun(this.o.client, runId, update);
  }

  async updateStep(stepId: string, patch: StepPatch): Promise<void> {
    validateStepPatch(patch);
    const update: { status?: StepPatch['status']; errorCode?: string | null; startedAt?: string | null; finishedAt?: string | null } = {};
    if (patch.status !== undefined) update.status = patch.status;
    if (patch.errorCode !== undefined) update.errorCode = patch.errorCode;
    if (patch.startedAt !== undefined) update.startedAt = toIso(patch.startedAt);
    if (patch.finishedAt !== undefined) update.finishedAt = toIso(patch.finishedAt);
    await updateRefreshStep(this.o.client, stepId, update);
  }

  async getRun(runId: string): Promise<RefreshRun | null> {
    const row = await getRefreshRun(this.o.client, runId);
    return row ? fromDbRun(row) : null;
  }

  async listSteps(runId: string): Promise<RefreshStep[]> {
    return orderSteps(await listRefreshSteps(this.o.client, runId), this.o.getLogins());
  }

  async latestRun(recordDate: string): Promise<RefreshRun | null> {
    const row = await getLatestRunForDate(this.o.client, recordDate);
    return row ? fromDbRun(row) : null;
  }

  getLoginPolicy(bankLoginId: string): Promise<LoginPolicy | null> {
    return this.o.policies.getLoginPolicy(bankLoginId);
  }

  setLoginPolicy(policy: LoginPolicy): Promise<void> {
    return this.o.policies.setLoginPolicy(policy);
  }
}
