/**
 * Integration review findings (merge of pnb-block-retry, paise-schema-followup
 * and hdfc-adapter): HDFC's attempt limit with run history from another
 * device, and a clear racing a cap lifted elsewhere on the DB-backed store.
 * Synthetic pages, fake host, in-memory Supabase stand-in; no network.
 */
import { hdfcAdapter } from '../adapters/hdfc';
import { clearLoginBlock, loginBlocks } from '../attempts';
import { FakeClock } from '../clock';
import { capAfterSecurityPrompt, COOL_OFF_MS } from '../policy';
import { adapterRig } from '../testing/adapter-rig';
import { hdfcHost, hdfcLogin, hdfcPerson } from '../testing/hdfc-scenario';
import { blockNetwork } from '../testing/network-guard';
import { MemoryRefreshStore, type RefreshStore } from '../storage';
import { DbPolicyStore } from '@/lib/refresh-ui/db-policy-store';
import { LocalPolicyStore, type KeyValueStorage } from '@/lib/refresh-ui/local-policy-store';
import { fakeSupabase } from '@/lib/refresh-ui/testing/fake-supabase';

blockNetwork();

function memoryStorage(): KeyValueStorage {
  const data: Record<string, string> = {};
  return { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => void (data[k] = v) };
}

/** Runs and steps in one store, login policies in another: two phones sharing the Supabase run store. */
class DeviceStore implements RefreshStore {
  constructor(
    readonly runs: MemoryRefreshStore,
    private readonly policies: Pick<RefreshStore, 'getLoginPolicy' | 'setLoginPolicy'> = new MemoryRefreshStore(),
  ) {}
  createRun: RefreshStore['createRun'] = (r, s) => this.runs.createRun(r, s);
  updateRun: RefreshStore['updateRun'] = (id, p) => this.runs.updateRun(id, p);
  updateStep: RefreshStore['updateStep'] = (id, p) => this.runs.updateStep(id, p);
  getRun: RefreshStore['getRun'] = (id) => this.runs.getRun(id);
  listSteps: RefreshStore['listSteps'] = (id) => this.runs.listSteps(id);
  listRuns: RefreshStore['listRuns'] = (d, n) => this.runs.listRuns(d, n);
  latestRun: RefreshStore['latestRun'] = (d) => this.runs.latestRun(d);
  getLoginPolicy: RefreshStore['getLoginPolicy'] = (id) => this.policies.getLoginPolicy(id);
  setLoginPolicy: RefreshStore['setLoginPolicy'] = (p) => this.policies.setLoginPolicy(p);
}

describe('HDFC attempt limit across devices', () => {
  it("another phone's session_open step submitted no password, so it does not block this phone", async () => {
    const runs = new MemoryRefreshStore();
    const clock = new FakeClock();
    const login = hdfcLogin('hdfc-1');
    // Phone A: a bank session was still open, so the login stopped as session_open before any sign-in page.
    const a = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, { sessionOpen: true }, [login.id]), logins: [login], store: new DeviceStore(runs) as unknown as MemoryRefreshStore, clock });
    const onA = await a.run();
    expect(onA.steps[0]).toMatchObject({ status: 'failed', errorCode: 'session_open' });
    // Phone B: its own empty policies, the same run tables.
    const b = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, {}, [login.id]), logins: [login], store: new DeviceStore(runs) as unknown as MemoryRefreshStore, clock });
    hdfcPerson(b.clock, b.host, { typesCredentials: true, tapsSignIn: true, typesOtp: true });
    const onB = await b.run();
    expect(onB.steps[0]).toMatchObject({ kind: 'login', status: 'done' });
    expect(onB.blockedLogins).toEqual([]);
  });

  it("another phone's refused HDFC login still blocks this phone", async () => {
    const runs = new MemoryRefreshStore();
    const clock = new FakeClock();
    const login = hdfcLogin('hdfc-1', { loginMode: 'autofill' });
    const a = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, { password: 'WRONG-PASS' }, [login.id]), logins: [login], store: new DeviceStore(runs) as unknown as MemoryRefreshStore, clock });
    hdfcPerson(a.clock, a.host, { typesCredentials: false, tapsSignIn: true, typesOtp: false });
    const onA = await a.run();
    expect(onA.steps[0]).toMatchObject({ status: 'failed', errorCode: 'login_rejected' });
    const b = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, {}, [login.id]), logins: [login], store: new DeviceStore(runs) as unknown as MemoryRefreshStore, clock });
    const onB = await b.run();
    expect(onB.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(b.host.log.filter((x) => x.op === 'fill')).toEqual([]);
  });
});

describe('history across a date boundary (security review S1)', () => {
  it("a refusal another phone stored under the next date (its clock or time zone ahead) still blocks this phone", async () => {
    const runs = new MemoryRefreshStore();
    const clock = new FakeClock();
    const login = hdfcLogin('hdfc-1', { loginMode: 'autofill' });
    const a = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, { password: 'WRONG-PASS' }, [login.id]), logins: [login], store: new DeviceStore(runs) as unknown as MemoryRefreshStore, clock });
    hdfcPerson(a.clock, a.host, { typesCredentials: false, tapsSignIn: true, typesOtp: false });
    const onA = await a.run({ recordDate: '2026-12-06' });
    expect(onA.steps[0]).toMatchObject({ status: 'failed', errorCode: 'login_rejected' });
    const b = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, {}, [login.id]), logins: [login], store: new DeviceStore(runs) as unknown as MemoryRefreshStore, clock });
    const onB = await b.run({ recordDate: '2026-12-05' });
    expect(onB.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(b.host.log.filter((x) => x.op === 'fill')).toEqual([]);
  });
});

describe('history across a date boundary, clock ahead (review round 3)', () => {
  it("an accepted login another phone stored under the next date does not settle this phone's own refusal", async () => {
    const runs = new MemoryRefreshStore();
    const clock = new FakeClock();
    const login = hdfcLogin('hdfc-1', { loginMode: 'autofill' });
    const aStore = new DeviceStore(runs);
    const a = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, { password: 'WRONG-PASS' }, [login.id]), logins: [login], store: aStore as unknown as MemoryRefreshStore, clock });
    hdfcPerson(a.clock, a.host, { typesCredentials: false, tapsSignIn: true, typesOtp: false });
    const refused = await a.run({ recordDate: '2026-12-05' });
    expect(refused.steps[0]).toMatchObject({ status: 'failed', errorCode: 'login_rejected' });
    // Phone B, its clock hours ahead: a login it says HDFC accepted, stored under the next date and timed after A's refusal.
    const at = clock.now() + 3 * 60 * 60 * 1000;
    await runs.createRun(
      { id: 'b-run', recordDate: '2026-12-06', mode: 'full', parentRunId: null, status: 'done', startedAt: at, finishedAt: at },
      [{ id: 'b-login', runId: 'b-run', order: 0, bankLoginId: login.id, accountId: null, kind: 'login', status: 'done', errorCode: null, retryOf: null, startedAt: at, finishedAt: at }],
    );
    const again = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, {}, [login.id]), logins: [login], store: aStore as unknown as MemoryRefreshStore, clock });
    const onA = await again.run({ recordDate: '2026-12-05', mode: 'full' });
    expect(onA.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(again.host.log.filter((x) => x.op === 'fill')).toEqual([]);
  });
});

describe('a clear after another phone stored a later-date login (review round 5)', () => {
  it("does not settle at that login, so a refusal stored after it still blocks this phone", async () => {
    const runs = new MemoryRefreshStore();
    const clock = new FakeClock();
    const login = hdfcLogin('hdfc-1', { loginMode: 'autofill' });
    const aStore = new DeviceStore(runs);
    const a = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, { password: 'WRONG-PASS' }, [login.id]), logins: [login], store: aStore as unknown as MemoryRefreshStore, clock });
    hdfcPerson(a.clock, a.host, { typesCredentials: false, tapsSignIn: true, typesOtp: false });
    expect((await a.run({ recordDate: '2026-12-05' })).steps[0]).toMatchObject({ errorCode: 'login_rejected' });
    // Phone B, clock hours ahead: an accepted login under the next date.
    const at = clock.now() + 3 * 60 * 60 * 1000;
    await runs.createRun(
      { id: 'b-run', recordDate: '2026-12-06', mode: 'full', parentRunId: null, status: 'done', startedAt: at, finishedAt: at },
      [{ id: 'b-login', runId: 'b-run', order: 0, bankLoginId: login.id, accountId: null, kind: 'login', status: 'done', errorCode: null, retryOf: null, startedAt: at, finishedAt: at }],
    );
    clock.advance(60_000);
    await clearLoginBlock(aStore, login.id, '2026-12-05', clock.now());
    expect((await aStore.getLoginPolicy(login.id))?.loginAttempts?.settledStepId).not.toBe('b-login');
    // Phone C: HDFC refused its login later the same day (its own run, stored under the record date).
    clock.advance(60_000);
    await runs.createRun(
      { id: 'c-run', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'partial', startedAt: clock.now(), finishedAt: clock.now() },
      [{ id: 'c-login', runId: 'c-run', order: 0, bankLoginId: login.id, accountId: null, kind: 'login', status: 'failed', errorCode: 'login_rejected', retryOf: null, startedAt: clock.now(), finishedAt: clock.now() }],
    );
    clock.advance(60_000);
    const again = adapterRig({ adapter: hdfcAdapter, host: (cl) => hdfcHost(cl, {}, [login.id]), logins: [login], store: aStore as unknown as MemoryRefreshStore, clock });
    const onA = await again.run({ recordDate: '2026-12-05', mode: 'full' });
    expect(onA.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(again.host.log.filter((x) => x.op === 'fill')).toEqual([]);
  });
});

describe('a clear after another phone stored a later-date refusal (review round 6)', () => {
  it('does not settle at that refusal, so a refusal stored after it still blocks this phone', async () => {
    const runs = new MemoryRefreshStore();
    const clock = new FakeClock();
    const login = hdfcLogin('hdfc-1', { loginMode: 'autofill' });
    const aStore = new DeviceStore(runs);
    const a = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, { password: 'WRONG-PASS' }, [login.id]), logins: [login], store: aStore as unknown as MemoryRefreshStore, clock });
    hdfcPerson(a.clock, a.host, { typesCredentials: false, tapsSignIn: true, typesOtp: false });
    expect((await a.run({ recordDate: '2026-12-05' })).steps[0]).toMatchObject({ errorCode: 'login_rejected' });
    // Phone B, clock hours ahead: HDFC refused its login, stored under the next date.
    const at = clock.now() + 3 * 60 * 60 * 1000;
    await runs.createRun(
      { id: 'b-run', recordDate: '2026-12-06', mode: 'full', parentRunId: null, status: 'partial', startedAt: at, finishedAt: at },
      [{ id: 'b-ref', runId: 'b-run', order: 0, bankLoginId: login.id, accountId: null, kind: 'login', status: 'failed', errorCode: 'login_rejected', retryOf: null, startedAt: at, finishedAt: at }],
    );
    clock.advance(60_000);
    await clearLoginBlock(aStore, login.id, '2026-12-05', clock.now());
    expect((await aStore.getLoginPolicy(login.id))?.loginAttempts?.settledStepId).not.toBe('b-ref');
    // Phone C: HDFC refused its login later the same day.
    clock.advance(60_000);
    await runs.createRun(
      { id: 'c-run', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'partial', startedAt: clock.now(), finishedAt: clock.now() },
      [{ id: 'c-ref', runId: 'c-run', order: 0, bankLoginId: login.id, accountId: null, kind: 'login', status: 'failed', errorCode: 'login_rejected', retryOf: null, startedAt: clock.now(), finishedAt: clock.now() }],
    );
    clock.advance(60_000);
    const again = adapterRig({ adapter: hdfcAdapter, host: (cl) => hdfcHost(cl, {}, [login.id]), logins: [login], store: aStore as unknown as MemoryRefreshStore, clock });
    const onA = await again.run({ recordDate: '2026-12-05', mode: 'full' });
    expect(onA.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(again.host.log.filter((x) => x.op === 'fill')).toEqual([]);
  });
});

describe('a clear after this phone counted other phones\' steps (review round 7)', () => {
  it("another phone's later-date refusal this phone already counted is no settle point either", async () => {
    const runs = new MemoryRefreshStore();
    const clock = new FakeClock();
    const login = hdfcLogin('hdfc-1', { loginMode: 'autofill' });
    const aStore = new DeviceStore(runs);
    const a = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, { password: 'WRONG-PASS' }, [login.id]), logins: [login], store: aStore as unknown as MemoryRefreshStore, clock });
    hdfcPerson(a.clock, a.host, { typesCredentials: false, tapsSignIn: true, typesOtp: false });
    expect((await a.run({ recordDate: '2026-12-05' })).steps[0]).toMatchObject({ errorCode: 'login_rejected' });
    const at = clock.now() + 3 * 60 * 60 * 1000;
    await runs.createRun(
      { id: 'b-run', recordDate: '2026-12-06', mode: 'full', parentRunId: null, status: 'partial', startedAt: at, finishedAt: at },
      [{ id: 'b-ref', runId: 'b-run', order: 0, bankLoginId: login.id, accountId: null, kind: 'login', status: 'failed', errorCode: 'login_rejected', retryOf: null, startedAt: at, finishedAt: at }],
    );
    // This phone runs (blocked) and so counts b-ref into its own record.
    clock.advance(60_000);
    const blocked = adapterRig({ adapter: hdfcAdapter, host: (cl) => hdfcHost(cl, {}, [login.id]), logins: [login], store: aStore as unknown as MemoryRefreshStore, clock });
    expect((await blocked.run({ recordDate: '2026-12-05', mode: 'full' })).steps[0]).toMatchObject({ errorCode: 'login_blocked' });
    expect((await aStore.getLoginPolicy(login.id))?.loginAttempts?.stepIds).toContain('b-ref');
    clock.advance(60_000);
    await clearLoginBlock(aStore, login.id, '2026-12-05', clock.now());
    expect((await aStore.getLoginPolicy(login.id))?.loginAttempts?.settledStepId).not.toBe('b-ref');
    clock.advance(60_000);
    await runs.createRun(
      { id: 'c-run', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'partial', startedAt: clock.now(), finishedAt: clock.now() },
      [{ id: 'c-ref', runId: 'c-run', order: 0, bankLoginId: login.id, accountId: null, kind: 'login', status: 'failed', errorCode: 'login_rejected', retryOf: null, startedAt: clock.now(), finishedAt: clock.now() }],
    );
    clock.advance(60_000);
    const again = adapterRig({ adapter: hdfcAdapter, host: (cl) => hdfcHost(cl, {}, [login.id]), logins: [login], store: aStore as unknown as MemoryRefreshStore, clock });
    const onA = await again.run({ recordDate: '2026-12-05', mode: 'full' });
    expect(onA.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(again.host.log.filter((x) => x.op === 'fill')).toEqual([]);
  });

  it("another phone's login still running when this phone cleared, and then refused, still blocks this phone", async () => {
    const runs = new MemoryRefreshStore();
    const clock = new FakeClock();
    const login = hdfcLogin('hdfc-1', { loginMode: 'autofill' });
    const aStore = new DeviceStore(runs);
    // Phone B starts a login (still running).
    await runs.createRun(
      { id: 'b-run', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'running', startedAt: clock.now(), finishedAt: null },
      [{ id: 'b-step', runId: 'b-run', order: 0, bankLoginId: login.id, accountId: null, kind: 'login', status: 'running', errorCode: null, retryOf: null, startedAt: clock.now(), finishedAt: null }],
    );
    // This phone runs: B's step counts as the most a step can submit, so the login is blocked here.
    clock.advance(60_000);
    const first = adapterRig({ adapter: hdfcAdapter, host: (cl) => hdfcHost(cl, {}, [login.id]), logins: [login], store: aStore as unknown as MemoryRefreshStore, clock });
    expect((await first.run({ recordDate: '2026-12-05', mode: 'full' })).steps[0]).toMatchObject({ errorCode: 'login_blocked' });
    expect((await aStore.getLoginPolicy(login.id))?.loginAttempts?.stepIds).toContain('b-step');
    clock.advance(60_000);
    await clearLoginBlock(aStore, login.id, '2026-12-05', clock.now());
    expect((await aStore.getLoginPolicy(login.id))?.loginAttempts?.settledStepId).not.toBe('b-step');
    // HDFC then refuses B's login.
    clock.advance(60_000);
    await runs.updateStep('b-step', { status: 'failed', errorCode: 'login_rejected', finishedAt: clock.now() });
    await runs.updateRun('b-run', { status: 'partial', finishedAt: clock.now() });
    const again = adapterRig({ adapter: hdfcAdapter, host: (cl) => hdfcHost(cl, {}, [login.id]), logins: [login], store: aStore as unknown as MemoryRefreshStore, clock });
    const onA = await again.run({ recordDate: '2026-12-05', mode: 'full' });
    expect(onA.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(again.host.log.filter((x) => x.op === 'fill')).toEqual([]);
  });
});

describe('a clear past another phone\'s cut-off login (review round 8)', () => {
  it('keeps that login known, so a refusal stored for it later still blocks this phone', async () => {
    const runs = new MemoryRefreshStore();
    const clock = new FakeClock();
    const login = hdfcLogin('hdfc-1', { loginMode: 'autofill' });
    const aStore = new DeviceStore(runs);
    const a = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, { password: 'WRONG-PASS' }, [login.id]), logins: [login], store: aStore as unknown as MemoryRefreshStore, clock });
    hdfcPerson(a.clock, a.host, { typesCredentials: false, tapsSignIn: true, typesOtp: false });
    expect((await a.run({ recordDate: '2026-12-05' })).steps[0]).toMatchObject({ errorCode: 'login_rejected' });
    // Phone B started a login later and has not stored an outcome for over an hour (suspended).
    clock.advance(60_000);
    await runs.createRun(
      { id: 'b-run', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'running', startedAt: clock.now(), finishedAt: null },
      [{ id: 'b-step', runId: 'b-run', order: 0, bankLoginId: login.id, accountId: null, kind: 'login', status: 'running', errorCode: null, retryOf: null, startedAt: clock.now(), finishedAt: null }],
    );
    clock.advance(2 * 60 * 60 * 1000);
    await clearLoginBlock(aStore, login.id, '2026-12-05', clock.now());
    expect((await aStore.getLoginPolicy(login.id))?.loginAttempts?.settledStepId).not.toBe('b-step');
    // B wakes up and stores HDFC's refusal.
    await runs.updateStep('b-step', { status: 'failed', errorCode: 'login_rejected', finishedAt: clock.now() });
    clock.advance(60_000);
    const again = adapterRig({ adapter: hdfcAdapter, host: (cl) => hdfcHost(cl, {}, [login.id]), logins: [login], store: aStore as unknown as MemoryRefreshStore, clock });
    const onA = await again.run({ recordDate: '2026-12-05', mode: 'full' });
    expect(onA.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(again.host.log.filter((x) => x.op === 'fill')).toEqual([]);
  });
});

describe('a clear past a cut-off login left waiting for the person (review round 10)', () => {
  it('a step left needs_user by a run cut off long ago does not keep the block after a clear', async () => {
    const runs = new MemoryRefreshStore();
    const clock = new FakeClock();
    const login = hdfcLogin('hdfc-1', { loginMode: 'autofill' });
    const aStore = new DeviceStore(runs);
    const a = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, { password: 'WRONG-PASS' }, [login.id]), logins: [login], store: aStore as unknown as MemoryRefreshStore, clock });
    hdfcPerson(a.clock, a.host, { typesCredentials: false, tapsSignIn: true, typesOtp: false });
    expect((await a.run({ recordDate: '2026-12-05' })).steps[0]).toMatchObject({ errorCode: 'login_rejected' });
    clock.advance(60_000);
    await runs.createRun(
      { id: 'w-run', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'running', startedAt: clock.now(), finishedAt: null },
      [{ id: 'w-step', runId: 'w-run', order: 0, bankLoginId: login.id, accountId: null, kind: 'login', status: 'needs_user', errorCode: null, retryOf: null, startedAt: clock.now(), finishedAt: null }],
    );
    clock.advance(2 * 60 * 60 * 1000);
    await clearLoginBlock(aStore, login.id, '2026-12-05', clock.now());
    expect((await aStore.getLoginPolicy(login.id))?.loginAttempts?.stepIds).toContain('w-step');
    expect(await loginBlocks(aStore, [hdfcAdapter], [login], '2026-12-05', 3)).toEqual([]);
  });
});

describe("history across a date boundary, this device's own settle point (review round 4)", () => {
  it('a login this device had accepted under the next date still settles its own earlier refusal', async () => {
    const runs = new MemoryRefreshStore();
    const clock = new FakeClock();
    const login = hdfcLogin('hdfc-1', { loginMode: 'autofill' });
    const store = new DeviceStore(runs);
    const refusedRig = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, { password: 'WRONG-PASS' }, [login.id]), logins: [login], store: store as unknown as MemoryRefreshStore, clock });
    hdfcPerson(refusedRig.clock, refusedRig.host, { typesCredentials: false, tapsSignIn: true, typesOtp: false });
    expect((await refusedRig.run({ recordDate: '2026-12-05' })).steps[0]).toMatchObject({ errorCode: 'login_rejected' });
    await clearLoginBlock(store, login.id, '2026-12-05', clock.now());
    clock.advance(60_000);
    // Next day, the bank accepts the login on this device: its record settles at that step.
    const ok = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, {}, [login.id]), logins: [login], store: store as unknown as MemoryRefreshStore, clock });
    hdfcPerson(ok.clock, ok.host, { typesCredentials: false, tapsSignIn: true, typesOtp: true });
    expect((await ok.run({ recordDate: '2026-12-06' })).steps[0]).toMatchObject({ kind: 'login', status: 'done' });
    // Then a run for the earlier date (the device's clock moved back): not blocked by the settled refusal.
    const back = adapterRig({ adapter: hdfcAdapter, host: (c) => hdfcHost(c, {}, [login.id]), logins: [login], store: store as unknown as MemoryRefreshStore, clock });
    hdfcPerson(back.clock, back.host, { typesCredentials: false, tapsSignIn: true, typesOtp: true });
    const onBack = await back.run({ recordDate: '2026-12-05', mode: 'full' });
    expect(onBack.steps[0]).toMatchObject({ kind: 'login', status: 'done' });
    expect(onBack.blockedLogins).toEqual([]);
  });
});

describe('a clear racing a cap lifted on another device (DbPolicyStore)', () => {
  it('writes only the attempts record: the lifted cap is not written back', async () => {
    const LOGIN = 'aaaaaaaa-0000-4000-8000-0000000000a1';
    const clock = new FakeClock(Date.UTC(2026, 11, 5, 4, 0, 0));
    const sb = fakeSupabase(() => clock.now());
    sb.tables.bank_logins.push({ id: LOGIN, bank: 'PNB', login_mode: 'auto' });
    const policies = new DbPolicyStore(sb.client, new LocalPolicyStore(memoryStorage(), clock), clock);
    await policies.setLoginPolicy(capAfterSecurityPrompt(LOGIN, clock.now()));
    clock.advance(COOL_OFF_MS + 1000);

    const runs = new MemoryRefreshStore();
    const store = new DeviceStore(runs, policies);
    // Another phone's login step still running, so the clear looks its run up (an await between
    // the clear's policy read and its write).
    await runs.createRun(
      { id: 'b-live', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'running', startedAt: clock.now(), finishedAt: null },
      [{ id: 'b-step', runId: 'b-live', order: 0, bankLoginId: LOGIN, accountId: null, kind: 'login', status: 'running', errorCode: null, retryOf: null, startedAt: clock.now(), finishedAt: null }],
    );
    const row = () => sb.tables.bank_logins.find((r) => r.id === LOGIN)!;
    const getRun = store.getRun;
    store.getRun = async (id) => {
      // Meanwhile: the other phone lifts the cap (its cool-off is over), and Settings here reads it.
      Object.assign(row(), { login_mode_cap: null, login_cap_reason: null, login_cap_set_at: null, login_cap_blocked_until: null });
      await policies.getLoginPolicy(LOGIN);
      return getRun(id);
    };
    await clearLoginBlock(store, LOGIN, '2026-12-05', clock.now());
    expect(row().login_mode_cap).toBeNull();
    expect((await policies.getLoginPolicy(LOGIN))?.loginAttempts).toMatchObject({ refusedSubmits: 0 });
  });
});
