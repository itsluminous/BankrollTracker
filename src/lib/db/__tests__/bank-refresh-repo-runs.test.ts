import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createRefreshRun,
  getRefreshRun,
  insertRefreshSteps,
  listRefreshSteps,
  updateRefreshRun,
} from '../bank-refresh-repo';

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
          return (resolve: (r: Result) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve(result).then(resolve, reject);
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
const STEP_ID = '22222222-2222-4222-8222-222222222222';
const LOGIN_ID = '33333333-3333-4333-8333-333333333333';

const runRow = {
  id: RUN_ID,
  record_date: '2026-12-05',
  mode: 'full',
  parent_run_id: null,
  device: 'test device',
  status: 'partial',
  started_at: '2026-12-05T04:00:00+00:00',
  finished_at: '2026-12-05T04:10:00+00:00',
};

describe('refresh run and step additions', () => {
  it('sends a caller-chosen run id and refuses one that is not a uuid', async () => {
    const { client, calls } = fakeClient({ data: runRow, error: null });
    await createRefreshRun(client, { id: RUN_ID, recordDate: '2026-12-05', mode: 'full', device: 'test device' });
    expect(calls.find((c) => c.method === 'insert')?.args[0]).toMatchObject({ id: RUN_ID });
    await expect(
      createRefreshRun(client, { id: 'run-1', recordDate: '2026-12-05', mode: 'full', device: 'd' }),
    ).rejects.toThrow('id must be a uuid');
  });

  it('omits id when none is given, so the database picks one', async () => {
    const { client, calls } = fakeClient({ data: runRow, error: null });
    await createRefreshRun(client, { recordDate: '2026-12-05', mode: 'full', device: 'd' });
    expect(calls.find((c) => c.method === 'insert')?.args[0]).not.toHaveProperty('id');
  });

  it('sends caller-chosen step ids', async () => {
    const { client, calls } = fakeClient({ data: [], error: null });
    await insertRefreshSteps(client, [{ id: STEP_ID, runId: RUN_ID, stepOrder: 0, bankLoginId: LOGIN_ID, kind: 'login' }]);
    expect(calls.find((c) => c.method === 'insert')?.args[0]).toEqual([
      expect.objectContaining({ id: STEP_ID, run_id: RUN_ID, kind: 'login', step_order: 0, retry_of: null }),
    ]);
    await expect(
      insertRefreshSteps(client, [{ id: 'x', runId: RUN_ID, stepOrder: 0, bankLoginId: LOGIN_ID, kind: 'login' }]),
    ).rejects.toThrow('id must be a uuid');
  });

  it('reads one run by id', async () => {
    const { client, calls } = fakeClient({ data: runRow, error: null });
    const run = await getRefreshRun(client, RUN_ID);
    expect(run).toMatchObject({ id: RUN_ID, status: 'partial', startedAt: runRow.started_at });
    expect(calls).toContainEqual({ method: 'eq', args: ['id', RUN_ID] });
    const none = fakeClient({ data: null, error: null });
    expect(await getRefreshRun(none.client, RUN_ID)).toBeNull();
  });

  it('updates a run status and finish time, and refuses an empty or bad update', async () => {
    const { client, calls } = fakeClient({ data: runRow, error: null });
    await updateRefreshRun(client, RUN_ID, { status: 'partial', finishedAt: runRow.finished_at });
    expect(calls.find((c) => c.method === 'update')?.args[0]).toEqual({ status: 'partial', finished_at: runRow.finished_at });
    await expect(updateRefreshRun(client, RUN_ID, {})).rejects.toThrow('nothing to update');
    await expect(updateRefreshRun(client, RUN_ID, { status: 'weird' as never })).rejects.toThrow('not a run status');
    await expect(updateRefreshRun(client, 'nope', { status: 'done' })).rejects.toThrow('uuid');
  });

  it('lists the steps of a run, in step_order', async () => {
    const row = {
      id: STEP_ID,
      run_id: RUN_ID,
      step_order: 3,
      retry_of: RUN_ID,
      bank_login_id: LOGIN_ID,
      bank_account_id: null,
      kind: 'login',
      status: 'failed',
      error_code: 'otp_timeout',
      started_at: null,
      finished_at: null,
    };
    const { client, calls } = fakeClient({ data: [row], error: null });
    const steps = await listRefreshSteps(client, RUN_ID);
    expect(steps).toEqual([expect.objectContaining({ id: STEP_ID, errorCode: 'otp_timeout', bankAccountId: null, stepOrder: 3, retryOf: RUN_ID })]);
    expect(calls).toContainEqual({ method: 'eq', args: ['run_id', RUN_ID] });
    expect(calls).toContainEqual({ method: 'order', args: ['step_order', { ascending: true }] });
  });

  it('throws the Supabase error', async () => {
    const err = new Error('rls');
    const { client } = fakeClient({ data: null, error: err });
    await expect(listRefreshSteps(client, RUN_ID)).rejects.toBe(err);
    await expect(getRefreshRun(client, RUN_ID)).rejects.toBe(err);
  });
});
