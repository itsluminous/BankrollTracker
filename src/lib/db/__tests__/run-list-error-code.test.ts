/**
 * Two additions the PNB attempt-lock work needs from src/lib/db:
 * - listRefreshRuns: every run of a day, newest first, at most `limit`;
 * - insertRefreshSteps: a step can be created already ended, with its error
 *   code and finish time, so a blocked login is on record from the insert.
 * Before: only the latest run of a day could be read, and a new step kept only
 * its status, so the skip reason needed a second write right after.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import * as repo from '../bank-refresh-repo';
import type { NewRefreshStep } from '../bank-refresh-types';

type Call = { method: string; args: unknown[] };
type Result = { data: unknown; error: unknown };

/** Records every builder call; awaiting the chain resolves to `result`. No network. */
function fakeClient(result: Result) {
  const calls: Call[] = [];
  const builder: object = new Proxy(
    {},
    {
      get(_t, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (prop === 'then') {
          return (resolve: (r: Result) => unknown, reject: (e: unknown) => unknown) => Promise.resolve(result).then(resolve, reject);
        }
        return (...args: unknown[]) => {
          calls.push({ method: prop, args });
          return builder;
        };
      },
    },
  );
  const client = {
    from: (table: string) => {
      calls.push({ method: 'from', args: [table] });
      return builder;
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const LOGIN_ID = '33333333-3333-4333-8333-333333333333';
const runRow = (id: string, startedAt: string) => ({
  id,
  record_date: '2026-12-05',
  mode: 'full',
  parent_run_id: null,
  device: 'test device',
  status: 'partial',
  started_at: startedAt,
  finished_at: null,
});

const { listRefreshRuns } = repo;

describe('listRefreshRuns', () => {

  it('selects one day, newest first (ties by id), at most limit, with no owner filter of its own (RLS scopes it)', async () => {
    const rows = [runRow('22222222-2222-4222-8222-222222222222', '2026-12-05T05:00:00+00:00'), runRow(RUN_ID, '2026-12-05T04:00:00+00:00')];
    const { client, calls } = fakeClient({ data: rows, error: null });
    const out = await listRefreshRuns(client, '2026-12-05', 20);
    expect(out.map((r) => r.id)).toEqual(rows.map((r) => r.id));
    expect(calls).toEqual([
      { method: 'from', args: ['refresh_runs'] },
      { method: 'select', args: [repo.REFRESH_RUN_COLUMNS] },
      { method: 'eq', args: ['record_date', '2026-12-05'] },
      { method: 'order', args: ['started_at', { ascending: false }] },
      { method: 'order', args: ['id', { ascending: false }] },
      { method: 'limit', args: [20] },
    ]);
  });

  it('refuses a bad date or limit before any request', async () => {
    const { client, calls } = fakeClient({ data: [], error: null });
    await expect(listRefreshRuns(client, '2026-02-30', 5)).rejects.toThrow(/recordDate/);
    for (const bad of [0, -1, 1.5, 101, Number.NaN]) {
      await expect(listRefreshRuns(client, '2026-12-05', bad)).rejects.toThrow(/limit/);
    }
    expect(calls).toEqual([]);
  });

  it('throws the Supabase error', async () => {
    const err = new Error('boom');
    const { client } = fakeClient({ data: null, error: err });
    await expect(listRefreshRuns(client, '2026-12-05', 5)).rejects.toBe(err);
  });
});

describe('insertRefreshSteps with an error code', () => {
  const stepRow = {
    id: '44444444-4444-4444-8444-444444444444',
    run_id: RUN_ID,
    step_order: 0,
    retry_of: null,
    bank_login_id: LOGIN_ID,
    bank_account_id: null,
    kind: 'login',
    status: 'skipped',
    error_code: 'login_blocked',
    started_at: null,
    finished_at: '2026-12-05T04:00:00.000Z',
  };

  it('sends error_code and finished_at on insert', async () => {
    const { client, calls } = fakeClient({ data: [stepRow], error: null });
    const out = await repo.insertRefreshSteps(client, [
      {
        id: stepRow.id,
        runId: RUN_ID,
        stepOrder: 0,
        bankLoginId: LOGIN_ID,
        kind: 'login',
        status: 'skipped',
        errorCode: 'login_blocked',
        finishedAt: '2026-12-05T04:00:00.000Z',
      } as NewRefreshStep,
    ]);
    expect(calls.find((c) => c.method === 'insert')?.args[0]).toEqual([
      expect.objectContaining({ status: 'skipped', error_code: 'login_blocked', finished_at: '2026-12-05T04:00:00.000Z' }),
    ]);
    expect(out[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
  });

  it('leaves error_code and finished_at out when not given, so the database defaults apply', async () => {
    const { client, calls } = fakeClient({ data: [], error: null });
    await repo.insertRefreshSteps(client, [{ runId: RUN_ID, stepOrder: 0, bankLoginId: LOGIN_ID, kind: 'login' }]);
    const row = (calls.find((c) => c.method === 'insert')?.args[0] as Record<string, unknown>[])[0];
    expect(row).not.toHaveProperty('error_code');
    expect(row).not.toHaveProperty('finished_at');
  });

  it('refuses a malformed error code or finish time before any request', async () => {
    const { client, calls } = fakeClient({ data: [], error: null });
    const base = { runId: RUN_ID, stepOrder: 0, bankLoginId: LOGIN_ID, kind: 'login' as const };
    await expect(repo.insertRefreshSteps(client, [{ ...base, errorCode: 'Login Blocked' } as NewRefreshStep])).rejects.toThrow(/errorCode/);
    await expect(repo.insertRefreshSteps(client, [{ ...base, finishedAt: 'yesterday' } as NewRefreshStep])).rejects.toThrow(/finishedAt/);
    await expect(repo.insertRefreshSteps(client, [{ ...base, status: 'pending', errorCode: 'host_error' } as NewRefreshStep])).rejects.toThrow(/already ended/);
    expect(calls).toEqual([]);
  });
});
