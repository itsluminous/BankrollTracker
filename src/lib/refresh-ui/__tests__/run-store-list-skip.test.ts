/**
 * The Supabase run store for the PNB attempt-lock work (branch pnb-block-retry):
 * - listRuns(date, limit): a day's runs, newest first, so a full refresh that
 *   is on no parent chain from the latest run is still seen by other devices;
 * - createRun keeps a step's skip reason: a step created already skipped is
 *   stored with its error code and finish time by the insert itself.
 */
import type { RefreshRun, RefreshStep, RefreshStore } from '@/lib/refresh';
import { SupabaseRefreshStore } from '../supabase-store';
import { LocalPolicyStore } from '../local-policy-store';
import { fakeSupabase } from '../testing/fake-supabase';

const LOGIN = 'bbbbbbbb-0000-4000-8000-000000000001';
let n = 0;
const uuid = () => `eeeeeeee-0000-4000-8000-${(++n).toString(16).padStart(12, '0')}`;

const run = (over: Partial<RefreshRun> = {}): RefreshRun => ({
  id: uuid(),
  recordDate: '2026-12-05',
  mode: 'full',
  parentRunId: null,
  status: 'running',
  startedAt: 1,
  finishedAt: null,
  ...over,
});

const loginStep = (runId: string, over: Partial<RefreshStep> = {}): RefreshStep => ({
  id: uuid(),
  runId,
  order: 0,
  bankLoginId: LOGIN,
  accountId: null,
  kind: 'login',
  status: 'pending',
  errorCode: null,
  retryOf: null,
  startedAt: null,
  finishedAt: null,
  ...over,
});

function makeStore() {
  let now = Date.parse('2026-12-05T04:00:00Z');
  const sb = fakeSupabase(() => now);
  sb.tables.bank_logins.push({ id: LOGIN, bank: 'PNB' });
  const store = new SupabaseRefreshStore({ client: sb.client, device: 'test device', policies: new LocalPolicyStore(null) });
  return { sb, store, tick: (ms: number) => (now += ms) };
}

type WithListRuns = RefreshStore & { listRuns?: (recordDate: string, limit: number) => Promise<RefreshRun[]> };

describe('SupabaseRefreshStore.listRuns', () => {
  it('lists a day\'s runs newest first, at most limit, and no other day\'s', async () => {
    const { store, tick } = makeStore();
    const s = store as WithListRuns;
    expect(typeof s.listRuns).toBe('function');
    const first = run();
    await store.createRun(first, []);
    tick(60_000);
    const second = run();
    await store.createRun(second, []);
    tick(60_000);
    const retry = run({ mode: 'retry_failed', parentRunId: second.id });
    await store.createRun(retry, []);
    await store.createRun(run({ recordDate: '2026-12-04' }), []);

    const all = await s.listRuns!('2026-12-05', 20);
    expect(all.map((r) => r.id)).toEqual([retry.id, second.id, first.id]);
    expect(all[0]).toMatchObject({ mode: 'retry_failed', parentRunId: second.id, recordDate: '2026-12-05' });
    expect((await s.listRuns!('2026-12-05', 2)).map((r) => r.id)).toEqual([retry.id, second.id]);
    expect(await s.listRuns!('2026-12-03', 20)).toEqual([]);
  });
});

describe('SupabaseRefreshStore.createRun keeps a skipped step\'s reason', () => {
  it('stores status, error_code and finished_at in the insert, with no update', async () => {
    const { sb, store } = makeStore();
    const r = run();
    const at = Date.parse('2026-12-05T04:00:00Z');
    const blocked = loginStep(r.id, { status: 'skipped', errorCode: 'host_error', finishedAt: at });
    await store.createRun(r, [blocked]);
    const row = sb.tables.refresh_steps.find((x) => x.id === blocked.id)!;
    expect([row.status, row.error_code, row.finished_at]).toEqual(['skipped', 'host_error', new Date(at).toISOString()]);
    expect(sb.writes.filter((w) => w.table === 'refresh_steps' && w.op === 'update')).toEqual([]);
    expect(await store.listSteps(r.id)).toEqual([blocked]);
  });

  it('still inserts a pending step without an error code or finish time', async () => {
    const { sb, store } = makeStore();
    const r = run();
    const s = loginStep(r.id);
    await store.createRun(r, [s]);
    const insert = sb.writes.find((w) => w.table === 'refresh_steps' && w.op === 'insert')!.payload as Record<string, unknown>[];
    expect(insert[0]).not.toHaveProperty('error_code');
    expect(insert[0]).not.toHaveProperty('finished_at');
  });
});
