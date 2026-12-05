import {
  FakeClock,
  getRetryOffer,
  MemoryResultSink,
  RefreshEngine,
  type LoginTarget,
  type RefreshStep,
} from '@/lib/refresh';
import { exampleAdapter } from '@/lib/refresh/adapters/example';
import { exampleHost, ScriptedPrompter, SENTINEL, settle } from '@/lib/refresh/testing/scenario';
import { fromDbStep, SupabaseRefreshStore } from '../supabase-store';
import { LocalPolicyStore, POLICY_STORAGE_KEY, type KeyValueStorage } from '../local-policy-store';
import { fakeSupabase } from '../testing/fake-supabase';

let n = 0;
const uuid = () => `aaaaaaaa-0000-4000-8000-${(++n).toString(16).padStart(12, '0')}`;

function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return { data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => void (data[k] = v) };
}

const LOGIN = 'bbbbbbbb-0000-4000-8000-000000000001';
const ACC1 = 'cccccccc-0000-4000-8000-000000000001';
const ACC2 = 'cccccccc-0000-4000-8000-000000000002';
const logins: LoginTarget[] = [
  {
    id: LOGIN,
    bank: 'EXAMPLE',
    label: 'Example - Holder',
    loginMode: 'auto',
    accounts: [
      { id: ACC1, kind: 'savings', last4: '1234', hasFds: true },
      { id: ACC2, kind: 'current', last4: '5678', hasFds: false },
    ],
  },
];

function makeStore(clock = new FakeClock(), storage = memoryStorage()) {
  const sb = fakeSupabase(() => clock.now());
  const store = new SupabaseRefreshStore({
    client: sb.client,
    device: 'Test device',
    policies: new LocalPolicyStore(storage, clock),
  });
  return { sb, store, clock, storage };
}

const step = (over: Partial<RefreshStep>): RefreshStep => ({
  id: uuid(),
  runId: 'r',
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

describe('SupabaseRefreshStore', () => {
  it('round-trips a run and its steps, in their stored order', async () => {
    const { store, sb } = makeStore();
    const runId = uuid();
    const s = [
      step({ runId, order: 0, kind: 'login' }),
      step({ runId, order: 1, kind: 'balance', accountId: ACC1 }),
      step({ runId, order: 2, kind: 'fds', accountId: ACC1 }),
      step({ runId, order: 3, kind: 'balance', accountId: ACC2 }),
    ];
    await store.createRun(
      { id: runId, recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'running', startedAt: 1, finishedAt: null },
      s,
    );
    // Shuffle the stored rows: the order comes from step_order, not insertion.
    sb.tables.refresh_steps.reverse();
    const listed = await store.listSteps(runId);
    expect(listed.map((x) => x.id)).toEqual(s.map((x) => x.id));
    expect(listed.map((x) => x.order)).toEqual([0, 1, 2, 3]);
    expect(listed.every((x) => x.retryOf === null)).toBe(true);
    expect(sb.tables.refresh_runs[0]).toMatchObject({ id: runId, device: 'Test device', mode: 'full' });
  });

  it('maps step times to ISO and back, and refuses a field outside the closed shape', async () => {
    const { store, sb } = makeStore();
    const runId = uuid();
    const s = step({ runId });
    await store.createRun({ id: runId, recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'running', startedAt: 1, finishedAt: null }, [s]);
    const at = Date.UTC(2026, 11, 5, 4, 1, 0);
    await store.updateStep(s.id, { status: 'failed', errorCode: 'otp_timeout', finishedAt: at });
    expect(sb.tables.refresh_steps[0]).toMatchObject({ status: 'failed', error_code: 'otp_timeout', finished_at: new Date(at).toISOString() });
    expect((await store.listSteps(runId))[0].finishedAt).toBe(at);
    await expect(store.updateStep(s.id, { value: SENTINEL.otp } as never)).rejects.toThrow();
    await store.updateRun(runId, { status: 'partial', finishedAt: at });
    expect(await store.getRun(runId)).toMatchObject({ status: 'partial', finishedAt: at });
  });

  it('does not insert the run twice when the engine retries after a step insert failed', async () => {
    const { store, sb } = makeStore();
    const runId = uuid();
    const run = { id: runId, recordDate: '2026-12-05', mode: 'full' as const, parentRunId: null, status: 'running' as const, startedAt: 1, finishedAt: null };
    const s = [step({ runId })];
    sb.failNext('refresh_steps');
    await expect(store.createRun(run, s)).rejects.toThrow();
    await store.createRun(run, s);
    expect(sb.tables.refresh_runs).toHaveLength(1);
    expect(sb.tables.refresh_steps).toHaveLength(1);
  });

  it('starts the run when an earlier insert committed but its response was lost', async () => {
    const { store, sb } = makeStore();
    const runId = uuid();
    const run = { id: runId, recordDate: '2026-12-05', mode: 'full' as const, parentRunId: null, status: 'running' as const, startedAt: 1, finishedAt: null };
    const s = [step({ runId }), step({ runId, order: 1, kind: 'balance', accountId: ACC1 })];
    sb.loseNextResponse('refresh_runs');
    await expect(store.createRun(run, s)).rejects.toThrow();
    sb.loseNextResponse('refresh_steps');
    await expect(store.createRun(run, s)).rejects.toThrow();
    await store.createRun(run, s);
    expect(sb.tables.refresh_runs).toHaveLength(1);
    expect(sb.tables.refresh_steps).toHaveLength(2);
  });

  it('still refuses a duplicate key on a row that is not this run\'s', async () => {
    const { store, sb } = makeStore();
    const runId = uuid();
    const run = { id: runId, recordDate: '2026-12-05', mode: 'full' as const, parentRunId: null, status: 'running' as const, startedAt: 1, finishedAt: null };
    const clash = step({ runId });
    sb.tables.refresh_steps.push({ id: clash.id, run_id: 'other-run', step_order: 0, bank_login_id: LOGIN, kind: 'login', status: 'pending' });
    await expect(store.createRun(run, [clash])).rejects.toMatchObject({ code: '23505' });
  });

  it('reads an unknown error code from another app version as host_error', () => {
    const x = fromDbStep({
      id: uuid(),
      runId: 'r',
      stepOrder: 0,
      retryOf: null,
      bankLoginId: LOGIN,
      bankAccountId: null,
      kind: 'login',
      status: 'failed',
      errorCode: 'future_code',
      startedAt: null,
      finishedAt: null,
    });
    expect(x.errorCode).toBe('host_error');
  });

  it('feeds getRetryOffer after a real engine run whose OTP timed out, and stores no secret', async () => {
    const clock = new FakeClock();
    const { store, sb } = makeStore(clock);
    const host = exampleHost(clock, { captcha: false }, [LOGIN]);
    const engine = new RefreshEngine({
      host,
      adapters: [exampleAdapter],
      store,
      sink: new MemoryResultSink(),
      prompter: new ScriptedPrompter(clock, [{ never: true }]),
      clock,
      newId: uuid,
    });
    const summary = await settle(clock, engine.run({ recordDate: '2026-12-05', mode: 'full', logins }));
    expect(summary.status).toBe('partial');
    const offer = await getRetryOffer(store, '2026-12-05', clock.now());
    expect(offer?.run.id).toBe(summary.runId);
    expect(offer?.unfinished[0]).toMatchObject({ kind: 'login', errorCode: 'otp_timeout' });
    const dump = JSON.stringify(sb.tables) + JSON.stringify(sb.writes);
    for (const v of Object.values(SENTINEL)) expect(dump).not.toContain(v);
  });
});

describe('LocalPolicyStore', () => {
  const policy = { bankLoginId: LOGIN, modeCap: 'user_types' as const, raiseBlockedUntil: 5000, lastSecurityPromptAt: 1000 };

  it('keeps a policy across instances (the same device)', async () => {
    const storage = memoryStorage();
    await new LocalPolicyStore(storage).setLoginPolicy(policy);
    expect(await new LocalPolicyStore(storage).getLoginPolicy(LOGIN)).toEqual(policy);
    expect(await new LocalPolicyStore(storage).getLoginPolicy('other')).toBeNull();
  });

  it.each([
    ['not JSON', '{oops'],
    ['an array', '[]'],
    ['a bad entry', JSON.stringify({ [LOGIN]: { bankLoginId: LOGIN, modeCap: 'auto', raiseBlockedUntil: 'x', lastSecurityPromptAt: null } })],
    ['an entry under another id', JSON.stringify({ [LOGIN]: { ...policy, bankLoginId: 'someone-else' } })],
    ['an extra field', JSON.stringify({ [LOGIN]: { ...policy, password: 'x' } })],
  ])('fails closed when stored data is %s', async (_name, raw) => {
    const clock = new FakeClock();
    const got = await new LocalPolicyStore(memoryStorage({ [POLICY_STORAGE_KEY]: raw }), clock).getLoginPolicy(LOGIN);
    expect(got).toMatchObject({ bankLoginId: LOGIN, modeCap: 'user_types' });
    expect(got!.raiseBlockedUntil).toBeGreaterThan(clock.now());
  });

  it('fails closed without device storage and still remembers a cap for this session', async () => {
    const clock = new FakeClock();
    const store = new LocalPolicyStore(null, clock);
    expect((await store.getLoginPolicy(LOGIN))?.modeCap).toBe('user_types');
    await expect(store.setLoginPolicy(policy)).rejects.toThrow('unavailable');
    // The stricter of the remembered cap and the closed default: still capped, prompt time kept.
    expect(await store.getLoginPolicy(LOGIN)).toMatchObject({ modeCap: 'user_types', lastSecurityPromptAt: 1000 });
    expect((await store.getLoginPolicy(LOGIN))!.raiseBlockedUntil).toBeGreaterThan(clock.now());
    // The password-submit record stays fail-closed (pnb-block-retry): tries used up.
    expect((await store.getLoginPolicy(LOGIN))!.loginAttempts).toMatchObject({ refusedSubmits: 1000 });
  });

  it('records the engine cap after a security prompt', async () => {
    const clock = new FakeClock();
    const storage = memoryStorage();
    const { store } = makeStore(clock, storage);
    const host = exampleHost(clock, { captcha: false, otp: false, landing: '/app/welcome' }, [LOGIN]);
    const engine = new RefreshEngine({
      host,
      adapters: [exampleAdapter],
      store,
      sink: new MemoryResultSink(),
      prompter: new ScriptedPrompter(clock, []),
      clock,
      newId: uuid,
    });
    const summary = await settle(clock, engine.run({ recordDate: '2026-12-05', mode: 'full', logins }));
    expect(summary.steps[0].errorCode).toBe('security_prompt');
    const saved = await new LocalPolicyStore(storage, clock).getLoginPolicy(LOGIN);
    expect(saved).toMatchObject({ modeCap: 'user_types' });
    expect(saved!.raiseBlockedUntil).toBeGreaterThan(clock.now());
  });
});
