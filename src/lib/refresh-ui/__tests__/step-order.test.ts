/**
 * The refresh_steps table now stores each step's position (step_order) and
 * the parent-run step it retries (retry_of). Before, the store adapter
 * derived the order from the current Settings and always read retryOf as
 * null, so a run listed after Settings changed came back in a different order
 * than it ran, and a retry run lost its link to the steps it retried.
 */
import type { RefreshRun, RefreshStep } from '@/lib/refresh';
import { SupabaseRefreshStore, type SupabaseRefreshStoreOptions } from '../supabase-store';
import { LocalPolicyStore } from '../local-policy-store';
import { fakeSupabase } from '../testing/fake-supabase';

const LOGIN1 = 'bbbbbbbb-0000-4000-8000-000000000001';
const LOGIN2 = 'bbbbbbbb-0000-4000-8000-000000000002';
const ACC = 'cccccccc-0000-4000-8000-000000000001';
let n = 0;
const uuid = () => `dddddddd-0000-4000-8000-${(++n).toString(16).padStart(12, '0')}`;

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

const step = (runId: string, order: number, over: Partial<RefreshStep>): RefreshStep => ({
  id: uuid(),
  runId,
  order,
  bankLoginId: LOGIN1,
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
  const sb = fakeSupabase();
  // The old adapter ordered by Settings; Settings now lists LOGIN2 first. A
  // plain variable keeps this extra option legal for the adapter that ignores it.
  const options = {
    client: sb.client,
    device: 'Test device',
    policies: new LocalPolicyStore(null),
    getLogins: () => [
      { id: LOGIN2, bank: 'EXAMPLE', label: 'Second', loginMode: 'auto' as const, accounts: [] },
      { id: LOGIN1, bank: 'EXAMPLE', label: 'First', loginMode: 'auto' as const, accounts: [{ id: ACC, kind: 'savings' as const, last4: '1234', hasFds: false }] },
    ],
  };
  return { sb, store: new SupabaseRefreshStore(options as SupabaseRefreshStoreOptions) };
}

describe('step order and retry_of are stored', () => {
  it('lists a run in the order it ran, whatever Settings says now', async () => {
    const { store, sb } = makeStore();
    const r = run();
    const steps = [
      step(r.id, 0, {}),
      step(r.id, 1, { kind: 'balance', accountId: ACC }),
      step(r.id, 2, { bankLoginId: LOGIN2 }),
    ];
    await store.createRun(r, steps);
    sb.tables.refresh_steps.reverse();
    const listed = await store.listSteps(r.id);
    expect(listed.map((s) => s.id)).toEqual(steps.map((s) => s.id));
    expect(listed.map((s) => s.order)).toEqual([0, 1, 2]);
    expect(sb.tables.refresh_steps.map((row) => row.step_order).sort()).toEqual([0, 1, 2]);
  });

  it('keeps a retry run linked to the steps it retries', async () => {
    const { store, sb } = makeStore();
    const parent = run();
    const failed = step(parent.id, 0, { status: 'failed', errorCode: 'otp_timeout' });
    await store.createRun(parent, [failed]);
    const retry = run({ mode: 'retry_failed', parentRunId: parent.id });
    const again = step(retry.id, 0, { retryOf: failed.id });
    await store.createRun(retry, [again]);
    const [listed] = await store.listSteps(retry.id);
    expect(listed.retryOf).toBe(failed.id);
    expect(sb.tables.refresh_steps.find((row) => row.id === again.id)?.retry_of).toBe(failed.id);
  });
});
