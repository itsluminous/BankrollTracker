/**
 * The engine's password-submit count for banks with an attempt-lock limit
 * (attempts.ts), across runs, days and devices, and how a block is cleared.
 * PNB on its SYNTHETIC pages and the example bank; fake host, no network.
 */
import { pnbAdapter } from '../adapters/pnb';
import { exampleAdapter } from '../adapters/example';
import { attemptState, clearLoginBlock, loginBlocks, loginStepHistory } from '../attempts';
import { FakeClock } from '../clock';
import { RefreshStoreError } from '../engine';
import { NotOnScreenError, PageLockError } from '../host';
import { adapterRig } from '../testing/adapter-rig';
import { blockNetwork } from '../testing/network-guard';
import { PNB, pnbHost, pnbLogin, SEL, type PnbScenario } from '../testing/pnb-scenario';
import { rig, stepCodes } from '../testing/rig';
import { SENTINEL, type Answer } from '../testing/scenario';
import type { FakeHost } from '../testing/fake-host';
import { MemoryRefreshStore, validatePolicy, type LoginPolicy, type RefreshStep, type RefreshStore } from '../storage';
import { LocalPolicyStore } from '@/lib/refresh-ui/local-policy-store';

blockNetwork();

const LOGIN = 'pnb-1';

function pnbRig(o: { scenario?: PnbScenario; answers?: Answer[]; store?: RefreshStore; clock?: FakeClock } = {}) {
  const login = pnbLogin(LOGIN);
  return adapterRig({
    adapter: pnbAdapter,
    host: (c) => pnbHost(c, o.scenario, [login.id]),
    logins: [login],
    answers: o.answers,
    store: o.store as MemoryRefreshStore | undefined,
    clock: o.clock,
  });
}

const passwordFills = (host: FakeHost) => host.log.filter((a) => a.op === 'fill' && (a as { selector: string }).selector === SEL.password).length;
const loginSubmits = (host: FakeHost) => host.clicks().filter((s) => s === SEL.loginSubmit).length;

/** Runs and steps in one store, login policies in another: two phones sharing the Supabase run store. */
class DeviceStore implements RefreshStore {
  constructor(
    private readonly runs: MemoryRefreshStore,
    private readonly policies: Pick<RefreshStore, 'getLoginPolicy' | 'setLoginPolicy'> = new MemoryRefreshStore(),
  ) {}
  createRun: RefreshStore['createRun'] = (r, s) => this.runs.createRun(r, s);
  updateRun: RefreshStore['updateRun'] = (id, p) => this.runs.updateRun(id, p);
  updateStep: RefreshStore['updateStep'] = (id, p) => this.runs.updateStep(id, p);
  getRun: RefreshStore['getRun'] = (id) => this.runs.getRun(id);
  listSteps: RefreshStore['listSteps'] = (id) => this.runs.listSteps(id);
  listRuns: NonNullable<RefreshStore['listRuns']> = (d, n) => this.runs.listRuns(d, n);
  latestRun: RefreshStore['latestRun'] = (d) => this.runs.latestRun(d);
  getLoginPolicy: RefreshStore['getLoginPolicy'] = (id) => this.policies.getLoginPolicy(id);
  setLoginPolicy: RefreshStore['setLoginPolicy'] = (p) => this.policies.setLoginPolicy(p);
}

describe('password submits across runs (PNB, limit 3: at most 2 since PNB last accepted the password)', () => {
  it('a third run after 1 + 1 refused submits is blocked and submits nothing', async () => {
    const r = pnbRig({ answers: [{ value: 'AAAA' }, { never: true }, { value: 'BBBB' }] });
    const first = await r.run();
    const second = await r.run({ mode: 'retry_failed', parentRunId: first.runId });
    expect(second.steps[0]).toMatchObject({ errorCode: 'captcha_wrong' });
    expect(second.blockedLogins).toEqual([{ bankLoginId: LOGIN, bankLabel: 'PNB - Example', bankName: 'PNB', cause: 'captcha_wrong', limit: 3 }]);
    const third = await r.run({ mode: 'retry_failed', parentRunId: second.runId });
    expect(third.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(loginSubmits(r.host)).toBe(2);
  });

  it('the cause is kept for each refusal code in the summary', async () => {
    const rejected = await pnbRig({ scenario: { password: 'WRONG-PASS' }, answers: [{ value: SENTINEL.captcha }] }).run();
    expect(rejected.blockedLogins.map((b) => b.cause)).toEqual(['login_rejected']);
    const locked = await pnbRig({ scenario: { lockOnSubmit: true }, answers: [{ value: SENTINEL.captcha }] }).run();
    expect(locked.blockedLogins.map((b) => b.cause)).toEqual(['locked']);
    const captcha = await pnbRig({ answers: [{ value: 'AAAA' }, { value: 'BBBB' }] }).run();
    expect(captcha.blockedLogins.map((b) => b.cause)).toEqual(['captcha_wrong']);
  });

  it('a CAPTCHA timeout with no submit stays retryable with both tries', async () => {
    const r = pnbRig({ answers: [{ never: true }, { value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const first = await r.run();
    expect(first.steps[0]).toMatchObject({ errorCode: 'captcha_timeout' });
    expect(first.blockedLogins).toEqual([]);
    const retry = await r.run({ mode: 'retry_failed', parentRunId: first.runId });
    expect(retry.steps[0]).toMatchObject({ status: 'done' });
    expect(r.prompter.requests[1]).toMatchObject({ kind: 'captcha', attempt: 1, maxAttempts: 2 });
  });

  it('the bank accepting the password (the OTP page) starts the count again', async () => {
    // Run 1: a wrong CAPTCHA, the right one, then no OTP: 2 submits, the second accepted.
    const r = pnbRig({ answers: [{ value: 'AAAA' }, { value: SENTINEL.captcha }, { never: true }, { value: 'BBBB' }, { value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const first = await r.run();
    expect(first.steps[0]).toMatchObject({ errorCode: 'otp_timeout' });
    expect(first.blockedLogins).toEqual([]);
    const retry = await r.run({ mode: 'retry_failed', parentRunId: first.runId });
    expect(retry.steps[0]).toMatchObject({ status: 'done' });
    expect(r.prompter.requests.slice(3).map((q) => [q.kind, q.attempt, q.maxAttempts])).toEqual([
      ['captcha', 1, 2],
      ['captcha', 2, 2],
      ['otp', 1, 1],
    ]);
    const policy = await r.store.getLoginPolicy(LOGIN);
    expect(policy?.loginAttempts).toMatchObject({ refusedSubmits: 0, refusedWith: null });
  });

  it('a refresh on the next day keeps the count (full refresh, no parent run)', async () => {
    const clock = new FakeClock();
    const store = new MemoryRefreshStore();
    const r = pnbRig({ clock, store, answers: [{ value: 'AAAA' }, { never: true }, { value: 'BBBB' }] });
    await r.run({ recordDate: '2026-12-05' });
    const next = await r.run({ recordDate: '2026-12-06', mode: 'full' });
    expect(next.steps[0]).toMatchObject({ errorCode: 'captcha_wrong' });
    expect(r.prompter.requests[2]).toMatchObject({ attempt: 1, maxAttempts: 1 });
    expect(loginSubmits(r.host)).toBe(2);
  });
});

describe('across devices sharing the run store', () => {
  it('a login step another phone ran counts at the step maximum, so the second phone does not submit', async () => {
    const runs = new MemoryRefreshStore();
    const a = pnbRig({ store: new DeviceStore(runs), answers: [{ value: 'AAAA' }, { never: true }] });
    const first = await a.run();
    expect(first.steps[0]).toMatchObject({ errorCode: 'captcha_timeout' });

    const b = pnbRig({ store: new DeviceStore(runs), answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const retry = await b.run({ mode: 'retry_failed', parentRunId: first.runId });
    expect(retry.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(retry.blockedLogins.map((x) => x.cause)).toEqual(['attempts_used']);
    expect(passwordFills(b.host)).toBe(0);
  });

  it('a refusal on another phone blocks this one, and the block carries over a later full refresh', async () => {
    const runs = new MemoryRefreshStore();
    const a = pnbRig({ store: new DeviceStore(runs), scenario: { password: 'WRONG-PASS' }, answers: [{ value: SENTINEL.captcha }] });
    await a.run();
    const b = pnbRig({ store: new DeviceStore(runs), answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const full = await b.run({ mode: 'full' });
    expect(full.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(full.blockedLogins.map((x) => x.cause)).toEqual(['login_rejected']);
    const c = pnbRig({ store: new DeviceStore(runs), answers: [{ value: SENTINEL.captcha }] });
    const again = await c.run({ mode: 'full' });
    expect(again.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(passwordFills(b.host) + passwordFills(c.host)).toBe(0);
  });
});

describe('review round 1 (code-review.md)', () => {
  it('F1: a refusal on another phone still blocks a full refresh on the next day, and this phone keeps the block', async () => {
    const runs = new MemoryRefreshStore();
    const a = pnbRig({ store: new DeviceStore(runs), scenario: { password: 'WRONG-PASS' }, answers: [{ value: SENTINEL.captcha }] });
    await a.run({ recordDate: '2026-12-05' });
    const bStore = new DeviceStore(runs);
    const b = pnbRig({ store: bStore, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const nextDay = await b.run({ recordDate: '2026-12-06', mode: 'full' });
    expect(nextDay.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(passwordFills(b.host)).toBe(0);
    expect((await bStore.getLoginPolicy(LOGIN))?.loginAttempts).toMatchObject({ refusedWith: 'login_rejected' });
    // Beyond the shared history window, this phone's own record still blocks.
    const later = await b.run({ recordDate: '2026-12-20', mode: 'full' });
    expect(later.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(passwordFills(b.host)).toBe(0);
  });

  it('F2: login steps of a run cut off before they started count nothing', async () => {
    const store = new MemoryRefreshStore();
    await store.createRun(
      { id: 'cut-run', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'running', startedAt: 1, finishedAt: null },
      [{ id: 'cut-login', runId: 'cut-run', order: 0, bankLoginId: LOGIN, accountId: null, kind: 'login', status: 'pending', errorCode: null, retryOf: null, startedAt: null, finishedAt: null }],
    );
    const r = pnbRig({ store, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run({ mode: 'full' });
    expect(summary.steps[0]).toMatchObject({ status: 'done' });
    expect(r.prompter.requests[0]).toMatchObject({ kind: 'captcha', maxAttempts: 2 });
  });

  it('F6: a run stopped before it reached a blocked login still names it in the summary', async () => {
    const r = pnbRig({ scenario: { password: 'WRONG-PASS' }, answers: [{ value: SENTINEL.captcha }] });
    await r.run();
    const ac = new AbortController();
    ac.abort();
    const stopped = await r.run({ mode: 'full', signal: ac.signal });
    expect(stopped.status).toBe('cancelled');
    expect(stopped.blockedLogins.map((b) => b.cause)).toEqual(['login_rejected']);
  });

  it('F10: a submit the user made on the page, then the OTP page, starts the count again', async () => {
    const r = pnbRig({
      answers: [
        { value: 'AAAA' },
        { never: true },
        // Retry: the app's CAPTCHA prompt stays open; the person taps Log In on the page instead.
        { never: true },
        { value: SENTINEL.otp },
      ],
    });
    const first = await r.run();
    expect(first.steps[0]).toMatchObject({ errorCode: 'captcha_timeout' });
    const retryRun = r.run({ mode: 'retry_failed', parentRunId: first.runId });
    // When the retry's CAPTCHA prompt opens, the person submits the login page to the OTP page.
    const watch = setInterval(() => {
      if (r.prompter.requests.length === 3) {
        clearInterval(watch);
        r.host.userSubmits(`${PNB}/corp/AuthenticationController?fx=d-otp`, 500);
      }
    }, 0);
    const retry = await retryRun;
    clearInterval(watch);
    expect(retry.steps[0]).toMatchObject({ status: 'done' });
    expect((await r.store.getLoginPolicy(LOGIN))?.loginAttempts).toMatchObject({ refusedSubmits: 0, refusedWith: null });
  });
});

describe('review round 2 (code-review.md)', () => {
  it('R2-1: a full refresh stopped before the blocked login still leaves the block on record for another phone', async () => {
    const runs = new MemoryRefreshStore();
    const a = pnbRig({ store: new DeviceStore(runs), scenario: { password: 'WRONG-PASS' }, answers: [{ value: SENTINEL.captcha }] });
    await a.run();
    const ac = new AbortController();
    ac.abort();
    const stopped = await a.run({ mode: 'full', signal: ac.signal });
    expect(stopped.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    // The other phone sees only the stopped run (a full refresh has no parent run).
    const b = pnbRig({ store: new DeviceStore(runs), answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const full = await b.run({ mode: 'full' });
    expect(full.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(passwordFills(b.host)).toBe(0);
  });

  it('R2-2: a block seen only as another phone\'s skip marker is kept in this phone\'s record past the history window', async () => {
    const runs = new MemoryRefreshStore();
    const a = pnbRig({ store: new DeviceStore(runs), scenario: { password: 'WRONG-PASS' }, answers: [{ value: SENTINEL.captcha }] });
    await a.run({ recordDate: '2026-12-05' });
    await a.run({ recordDate: '2026-12-06', mode: 'full' });
    const bStore = new DeviceStore(runs);
    const b = pnbRig({ store: bStore, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    // On 2026-12-12 the 7-day window starts at 2026-12-06: B sees A's skip marker, not the refusal itself.
    const seen = await b.run({ recordDate: '2026-12-12', mode: 'full' });
    expect(seen.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect((await bStore.getLoginPolicy(LOGIN))?.loginAttempts?.refusedSubmits).toBeGreaterThanOrEqual(2);
    const later = await b.run({ recordDate: '2026-12-30', mode: 'full' });
    expect(later.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(passwordFills(b.host)).toBe(0);
  });

  it('R2-3 / R4-3: unreadable device policy storage blocks the login, is overwritten only with the closed state, and the run stops', async () => {
    // Merged with the DB-backed policy store (paise-schema-followup): the cache that cannot be read
    // is replaced by its closed state (every login capped, every attempts record used up), never by
    // one login's record alone. This storage keeps nothing, so the record write fails and the run stops.
    const written: string[] = [];
    const policies = new LocalPolicyStore({ getItem: () => '{not json', setItem: (_k, v) => void written.push(v) });
    const runs = new MemoryRefreshStore();
    const r = pnbRig({ store: new DeviceStore(runs, policies), answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    await expect(r.run()).rejects.toBeInstanceOf(RefreshStoreError);
    expect(passwordFills(r.host)).toBe(0);
    for (const blob of written) {
      const v = JSON.parse(blob) as { closedSince: number | null; attempts?: Record<string, { refusedSubmits: number }> };
      expect(v.closedSince).not.toBeNull();
      for (const a of Object.values(v.attempts ?? {})) expect(a.refusedSubmits).toBe(1000);
    }
    const run = await runs.latestRun('2026-12-05');
    expect((await runs.listSteps(run!.id))[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
  });

  it('corrupt but writable device storage: the login stays blocked until the user clears it, and a clear then holds', async () => {
    let blob: string | null = '{not json';
    const policies = new LocalPolicyStore({ getItem: () => blob, setItem: (_k, v) => void (blob = v) });
    const runs = new MemoryRefreshStore();
    const store = new DeviceStore(runs, policies);
    const r = pnbRig({ store, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const first = await r.run();
    expect(first.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(first.blockedLogins.map((b) => b.cause)).toEqual(['attempts_used']);
    expect(passwordFills(r.host)).toBe(0);
    // Another login with no record also reads as used up: the closed state covers every login.
    expect((await policies.getLoginPolicy('other-login'))?.loginAttempts?.refusedSubmits).toBe(1000);
    await clearLoginBlock(store, LOGIN, '2026-12-05', r.clock.now());
    expect((await policies.getLoginPolicy(LOGIN))?.loginAttempts?.refusedSubmits).toBe(0);
    expect((await policies.getLoginPolicy('other-login'))?.loginAttempts?.refusedSubmits).toBe(1000);
  });
});

describe('review round 4 (code-review.md)', () => {
  it('R4-1: a refusal stored by another phone after this run started blocks the login before it is reached', async () => {
    const runs = new MemoryRefreshStore();
    const clock = new FakeClock();
    const store = new DeviceStore(runs);
    const create = store.createRun;
    store.createRun = async (run, steps) => {
      await create(run, steps);
      // Phone B, meanwhile: PNB refused its login.
      await runs.createRun(
        { id: 'b-run', recordDate: run.recordDate, mode: 'full', parentRunId: null, status: 'partial', startedAt: clock.now(), finishedAt: clock.now() },
        [{ id: 'b-login', runId: 'b-run', order: 0, bankLoginId: LOGIN, accountId: null, kind: 'login', status: 'failed', errorCode: 'login_rejected', retryOf: null, startedAt: clock.now(), finishedAt: clock.now() }],
      );
    };
    const r = pnbRig({ store, clock, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(summary.blockedLogins.map((b) => b.cause)).toEqual(['login_rejected']);
    expect(passwordFills(r.host)).toBe(0);
  });
});

describe('review round 5 (code-review.md)', () => {
  it('R5-1: an earlier full refresh with a counted submit, not on the latest run\'s chain, is still counted by another phone', async () => {
    const runs = new MemoryRefreshStore();
    const a = pnbRig({ store: new DeviceStore(runs), answers: [{ value: 'AAAA' }, { never: true }] });
    const x = await a.run();
    expect(x.steps[0]).toMatchObject({ errorCode: 'captcha_timeout' });
    const ac = new AbortController();
    ac.abort();
    const y = await a.run({ mode: 'full', signal: ac.signal });
    expect(y.steps[0]).toMatchObject({ status: 'skipped' });
    expect(y.steps[0].errorCode).not.toBe('login_blocked');
    const b = pnbRig({ store: new DeviceStore(runs), answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const onB = await b.run({ mode: 'full' });
    expect(onB.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(passwordFills(b.host)).toBe(0);
  });

  it('R5-2: a clear that cannot be saved to unreadable storage changes nothing', async () => {
    const policies = new LocalPolicyStore({ getItem: () => '{not json', setItem: () => undefined });
    const store = new DeviceStore(new MemoryRefreshStore(), policies);
    // Merged with the DB-backed policy store: the cache's own read-back check refuses it.
    await expect(clearLoginBlock(store, LOGIN, '2026-12-05', 0)).rejects.toThrow('did not keep');
    expect((await policies.getLoginPolicy(LOGIN))?.loginAttempts?.refusedSubmits).toBe(1000);
    expect(await loginBlocks(store, [pnbAdapter], [pnbLogin(LOGIN)], '2026-12-05', 3)).toHaveLength(1);
  });

  it('R5-4: a clear settles at the newest ended step, not at one still running on another phone', async () => {
    const store = new MemoryRefreshStore();
    const r = pnbRig({ store, scenario: { password: 'WRONG-PASS' }, answers: [{ value: SENTINEL.captcha }] });
    const refused = await r.run();
    await store.createRun(
      { id: 'b-live', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'running', startedAt: r.clock.now() + 1, finishedAt: null },
      [{ id: 'b-step', runId: 'b-live', order: 0, bankLoginId: LOGIN, accountId: null, kind: 'login', status: 'running', errorCode: null, retryOf: null, startedAt: r.clock.now() + 1, finishedAt: null }],
    );
    await clearLoginBlock(store, LOGIN, '2026-12-05', r.clock.now());
    expect((await store.getLoginPolicy(LOGIN))?.loginAttempts?.settledStepId).toBe(refused.steps[0].id);
  });

  it('R6-1: a step left running by a run cut off long ago does not keep the block forever', async () => {
    const store = new MemoryRefreshStore();
    const r = pnbRig({ store, scenario: { password: 'WRONG-PASS' }, answers: [{ value: SENTINEL.captcha }] });
    await r.run();
    await store.createRun(
      { id: 'b-dead', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'running', startedAt: r.clock.now() + 1, finishedAt: null },
      [{ id: 'b-stuck', runId: 'b-dead', order: 0, bankLoginId: LOGIN, accountId: null, kind: 'login', status: 'running', errorCode: null, retryOf: null, startedAt: r.clock.now() + 1, finishedAt: null }],
    );
    await clearLoginBlock(store, LOGIN, '2026-12-05', r.clock.now() + 2 * 60 * 60 * 1000);
    // Integration review round 8: the cut-off step is kept known in the record (its submits not
    // counted, a refusal stored for it later still read) rather than made the settle point.
    expect((await store.getLoginPolicy(LOGIN))?.loginAttempts?.stepIds).toContain('b-stuck');
    expect(await loginBlocks(store, [pnbAdapter], [pnbLogin(LOGIN)], '2026-12-05', 3)).toEqual([]);
  });
});

describe('review round 7 (code-review.md)', () => {
  it('R7-1: an older accepted login on this phone\'s chain does not hide a newer refusal on another phone', async () => {
    const runs = new MemoryRefreshStore();
    const clock = new FakeClock();
    const add = (id: string, at: number, status: RefreshStep['status'], errorCode: RefreshStep['errorCode'], parent: string | null, login = LOGIN) =>
      runs.createRun(
        { id, recordDate: '2026-12-05', mode: parent ? 'retry_failed' : 'full', parentRunId: parent, status: 'partial', startedAt: at, finishedAt: at + 1 },
        [{ id: `${id}-login`, runId: id, order: 0, bankLoginId: login, accountId: null, kind: 'login', status, errorCode, retryOf: null, startedAt: at, finishedAt: at + 1 }],
      );
    const t = clock.now();
    // Phone A: PNB logged in, HDFC's OTP timed out.
    await runs.createRun(
      { id: 'a1', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'partial', startedAt: t - 3000, finishedAt: t - 2999 },
      [
        { id: 'a1-login', runId: 'a1', order: 0, bankLoginId: LOGIN, accountId: null, kind: 'login', status: 'done', errorCode: null, retryOf: null, startedAt: t - 3000, finishedAt: t - 2999 },
        { id: 'a1-hdfc', runId: 'a1', order: 1, bankLoginId: 'hdfc-1', accountId: null, kind: 'login', status: 'failed', errorCode: 'otp_timeout', retryOf: null, startedAt: t - 3000, finishedAt: t - 2999 },
      ],
    );
    await add('b1', t - 2000, 'failed', 'login_rejected', null); // phone B, later: PNB refused
    await add('d', t - 1000, 'failed', 'otp_timeout', 'a1', 'hdfc-1'); // phone A: a retry of a1's other bank, now the latest run
    const blocks = await loginBlocks(new DeviceStore(runs), [pnbAdapter], [pnbLogin(LOGIN)], '2026-12-05', 3);
    expect(blocks.map((b) => b.cause)).toEqual(['login_rejected']);
  });
});

describe('review round 8 (code-review.md)', () => {
  it('R8-1: after the user clears on one phone and logs in there, the other phone stops blocking and leaves no marker', async () => {
    const runs = new MemoryRefreshStore();
    const clock = new FakeClock();
    const aStore = new DeviceStore(runs);
    const bStore = new DeviceStore(runs);
    // Phone A: PNB refused. Phone B: inherits the block and skips the login.
    const a = pnbRig({ clock, store: aStore, scenario: { password: 'WRONG-PASS' }, answers: [{ value: SENTINEL.captcha }] });
    await a.run();
    clock.advance(60_000);
    const b = pnbRig({ clock, store: bStore, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }, { value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const b1 = await b.run({ mode: 'full' });
    expect(b1.steps[0]).toMatchObject({ errorCode: 'login_blocked' });
    // Phone A: the user checked, clears, and the login succeeds there.
    clock.advance(60_000);
    await clearLoginBlock(aStore, LOGIN, '2026-12-05', clock.now());
    const a2 = await pnbRig({ clock, store: aStore, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] }).run({ mode: 'full' });
    expect(a2.steps[0]).toMatchObject({ status: 'done' });
    // Phone B: no block any more; it logs in, so it writes no marker that would block phone A again.
    clock.advance(60_000);
    expect(await loginBlocks(bStore, [pnbAdapter], [pnbLogin(LOGIN)], '2026-12-05', 3)).toEqual([]);
    const b2 = await b.run({ mode: 'full' });
    expect(b2.steps[0]).toMatchObject({ status: 'done' });
    expect(await loginBlocks(aStore, [pnbAdapter], [pnbLogin(LOGIN)], '2026-12-05', 3)).toEqual([]);
  });
});

describe('review round 9 (code-review.md)', () => {
  it('R9-1: overlapping runs: a refusal after the other phone\'s login keeps this phone blocked though its run started first', async () => {
    const runs = new MemoryRefreshStore();
    const policies = new MemoryRefreshStore();
    const t = Date.UTC(2026, 11, 5, 4, 0, 0);
    const step = (id: string, runId: string, status: RefreshStep['status'], errorCode: RefreshStep['errorCode'], at: number): RefreshStep => ({
      id, runId, order: 0, bankLoginId: LOGIN, accountId: null, kind: 'login', status, errorCode, retryOf: null, startedAt: at - 10, finishedAt: at,
    });
    // Phone A's run starts first; phone B's later run reaches PNB first and logs in; then A is refused.
    await runs.createRun({ id: 'ra', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'partial', startedAt: t, finishedAt: t + 500 }, [step('a1', 'ra', 'failed', 'login_rejected', t + 500)]);
    await runs.createRun({ id: 'rb', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'done', startedAt: t + 100, finishedAt: t + 200 }, [step('b1', 'rb', 'done', null, t + 200)]);
    await policies.setLoginPolicy({
      bankLoginId: LOGIN, modeCap: null, raiseBlockedUntil: null, lastSecurityPromptAt: null,
      loginAttempts: { refusedSubmits: 2, stepIds: ['a1'], settledStepId: null, refusedWith: 'login_rejected' },
    });
    const blocks = await loginBlocks(new DeviceStore(runs, policies), [pnbAdapter], [pnbLogin(LOGIN)], '2026-12-05', 3);
    expect(blocks.map((b) => b.cause)).toEqual(['login_rejected']);
  });
});

describe('review round 10 (code-review.md)', () => {
  const t = Date.UTC(2026, 11, 5, 4, 0, 0);
  const at = (id: string, runId: string, status: RefreshStep['status'], errorCode: RefreshStep['errorCode'], startedAt: number, finishedAt: number | null): RefreshStep => ({
    id, runId, order: 0, bankLoginId: LOGIN, accountId: null, kind: 'login', status, errorCode, retryOf: null, startedAt, finishedAt,
  });
  const run = (id: string, startedAt: number, status: 'running' | 'partial' | 'done' = 'partial') =>
    ({ id, recordDate: '2026-12-05', mode: 'full' as const, parentRunId: null, status, startedAt, finishedAt: status === 'running' ? null : startedAt + 1000 });

  it('R10-1: a login accepted before this phone was refused, but finished after, does not settle this phone', async () => {
    const runs = new MemoryRefreshStore();
    const policies = new MemoryRefreshStore();
    await runs.createRun(run('rb', t), [at('b1', 'rb', 'done', null, t + 10, t + 90)]);
    await runs.createRun(run('ra', t + 5), [at('a1', 'ra', 'failed', 'login_rejected', t + 20, t + 40)]);
    await policies.setLoginPolicy({
      bankLoginId: LOGIN, modeCap: null, raiseBlockedUntil: null, lastSecurityPromptAt: null,
      loginAttempts: { refusedSubmits: 2, stepIds: ['a1'], settledStepId: null, refusedWith: 'login_rejected' },
    });
    const blocks = await loginBlocks(new DeviceStore(runs, policies), [pnbAdapter], [pnbLogin(LOGIN)], '2026-12-05', 3);
    expect(blocks.map((b) => b.cause)).toEqual(['login_rejected']);
  });

  it('R10-2: a login step still running on another phone is counted even when this phone logged in later', async () => {
    const runs = new MemoryRefreshStore();
    await runs.createRun(run('ra', t), [at('a1', 'ra', 'done', null, t + 50, t + 60)]);
    await runs.createRun(run('rb', t + 5, 'running'), [at('b1', 'rb', 'running', null, t + 10, null)]);
    const st = attemptState(pnbAdapter, LOGIN, null, await loginStepHistory(runs, '2026-12-05'), 3);
    expect(st).toMatchObject({ refused: 2, blocked: 'attempts_used' });
  });
});

describe('review round 11 (code-review.md)', () => {
  it('R11-1: a clear soon after this phone crashed mid-login settles at its own stuck step and sticks', async () => {
    const t = Date.UTC(2026, 11, 5, 4, 0, 0);
    const store = new MemoryRefreshStore();
    await store.createRun(
      { id: 'crashed', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'running', startedAt: t, finishedAt: null },
      [{ id: 'own-stuck', runId: 'crashed', order: 0, bankLoginId: LOGIN, accountId: null, kind: 'login', status: 'running', errorCode: null, retryOf: null, startedAt: t, finishedAt: null }],
    );
    await store.setLoginPolicy({
      bankLoginId: LOGIN, modeCap: null, raiseBlockedUntil: null, lastSecurityPromptAt: null,
      loginAttempts: { refusedSubmits: 2, stepIds: ['own-stuck'], settledStepId: null, refusedWith: null },
    });
    expect(await loginBlocks(store, [pnbAdapter], [pnbLogin(LOGIN)], '2026-12-05', 3)).toHaveLength(1);
    await clearLoginBlock(store, LOGIN, '2026-12-05', t + 60_000);
    expect(await loginBlocks(store, [pnbAdapter], [pnbLogin(LOGIN)], '2026-12-05', 3)).toEqual([]);
  });
});

describe('clearing a block ("I checked, try this login again")', () => {
  it('lets the next run submit the password again, still at most limit - 1 times', async () => {
    const r = pnbRig({ answers: [{ value: 'AAAA' }, { value: 'BBBB' }, { value: 'CCCC' }, { value: 'DDDD' }, { value: 'EEEE' }] });
    const first = await r.run();
    expect(first.steps[0]).toMatchObject({ errorCode: 'captcha_wrong' });
    expect(await loginBlocks(r.store, [pnbAdapter], [pnbLogin(LOGIN)], '2026-12-05', 3)).toHaveLength(1);

    await clearLoginBlock(r.store, LOGIN, '2026-12-05', r.clock.now());
    expect(await loginBlocks(r.store, [pnbAdapter], [pnbLogin(LOGIN)], '2026-12-05', 3)).toEqual([]);

    const retry = await r.run({ mode: 'retry_failed', parentRunId: first.runId });
    expect(retry.steps[0]).toMatchObject({ status: 'failed', errorCode: 'captcha_wrong' });
    expect(loginSubmits(r.host)).toBe(4);
    const third = await r.run({ mode: 'full' });
    expect(third.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(loginSubmits(r.host)).toBe(4);
  });

  it('after a clear and the right answers, the login succeeds', async () => {
    const r = pnbRig({ scenario: { lockOnSubmit: true }, answers: [{ value: SENTINEL.captcha }] });
    const first = await r.run();
    await clearLoginBlock(r.store, LOGIN, '2026-12-05', r.clock.now());
    const fixed = pnbRig({ store: r.store, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const retry = await fixed.run({ mode: 'retry_failed', parentRunId: first.runId });
    expect(stepCodes(retry)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done']);
  });
});

describe('what stays as it was', () => {
  it('a bank with no attempt-lock limit still retries a refused login (example bank)', async () => {
    const r = rig({ scenario: { password: 'WRONG-PASS' }, answers: [] });
    const first = await r.run();
    expect(first.steps[0]).toMatchObject({ errorCode: 'login_rejected' });
    expect(first.blockedLogins).toEqual([]);
    const fillsBefore = r.host.log.filter((a) => a.op === 'fill').length;
    const retry = await r.run({ mode: 'retry_failed', parentRunId: first.runId });
    expect(retry.steps[0]).toMatchObject({ errorCode: 'login_rejected' });
    expect(r.host.log.filter((a) => a.op === 'fill').length).toBeGreaterThan(fillsBefore);
    expect(await r.store.getLoginPolicy(r.logins[0].id)).toBeNull();
  });

  it('a security prompt cap keeps the login password-submit record; the prompt is not taken as the bank accepting the password', async () => {
    const r = pnbRig({ scenario: { afterLogin: 'security-prompt' }, answers: [{ value: 'AAAA' }, { value: SENTINEL.captcha }] });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ errorCode: 'security_prompt' });
    const policy = await r.store.getLoginPolicy(LOGIN);
    expect(policy).toMatchObject({ modeCap: 'user_types' });
    expect(policy?.loginAttempts).toMatchObject({ refusedSubmits: 2, refusedWith: null });
  });

  it('when the count cannot be saved, the password is not typed', async () => {
    const store = new MemoryRefreshStore();
    let writes = 0;
    const set = store.setLoginPolicy.bind(store);
    store.setLoginPolicy = async (p: LoginPolicy) => {
      // The first write (this step joins the record) works; the count before the password fill fails.
      if (++writes > 1) throw new Error('storage full');
      return set(p);
    };
    const r = pnbRig({ store, answers: [{ value: SENTINEL.captcha }] });
    await expect(r.run()).rejects.toBeInstanceOf(RefreshStoreError);
    expect(passwordFills(r.host)).toBe(0);
  });
});

describe('attemptState and the stored record', () => {
  const step = (id: string, status: RefreshStep['status'], errorCode: RefreshStep['errorCode']): RefreshStep => ({
    id, runId: `run-${id}`, order: 0, bankLoginId: LOGIN, accountId: null, kind: 'login', status, errorCode, retryOf: null, startedAt: 1, finishedAt: 2,
  });

  it('stops at the step where the bank accepted the password', () => {
    const st = attemptState(pnbAdapter, LOGIN, null, [step('s3', 'failed', 'host_error'), step('s2', 'failed', 'otp_timeout'), step('s1', 'failed', 'captcha_wrong')], 3);
    expect(st).toMatchObject({ refused: 2, blocked: 'attempts_used' });
  });

  it('counts nothing for skipped steps and no_adapter, and is null for a bank with no limit', () => {
    expect(attemptState(pnbAdapter, LOGIN, null, [step('s2', 'skipped', 'cancelled'), step('s1', 'failed', 'no_adapter')], 3)).toMatchObject({ refused: 0, blocked: null });
    expect(attemptState(exampleAdapter, LOGIN, null, [step('s1', 'failed', 'login_rejected')], 3)).toBeNull();
  });

  it('validates the record: counts and ids only', () => {
    const base = { bankLoginId: LOGIN, modeCap: null, raiseBlockedUntil: null, lastSecurityPromptAt: null };
    expect(() => validatePolicy(base)).not.toThrow();
    expect(() => validatePolicy({ ...base, loginAttempts: { refusedSubmits: 1, stepIds: ['s1'], settledStepId: null, refusedWith: 'locked' } })).not.toThrow();
    for (const bad of [
      { refusedSubmits: -1, stepIds: [], settledStepId: null, refusedWith: null },
      { refusedSubmits: 1, stepIds: ['has space'], settledStepId: null, refusedWith: null },
      { refusedSubmits: 1, stepIds: [], settledStepId: null, refusedWith: 'host_error' },
      { refusedSubmits: 1, stepIds: [], settledStepId: null, refusedWith: null, password: 'x' },
      { refusedSubmits: 1, stepIds: [] },
      { refusedSubmits: 1, stepIds: Array.from({ length: 21 }, (_, i) => `s${i}`), settledStepId: null, refusedWith: null },
    ]) {
      expect(() => validatePolicy({ ...base, loginAttempts: bad })).toThrow();
    }
  });
});

describe('a bank page that is not on screen (Android refresh wiring)', () => {
  it('a password fill the host never sent (NotOnScreenError) takes its submit back', async () => {
    let refused = 0;
    const r = pnbRig({ answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const fill = r.host.fill.bind(r.host);
    r.host.fill = async (selector, value, guard, signal) => {
      if (selector === SEL.password && refused === 0) {
        refused += 1;
        throw new NotOnScreenError();
      }
      return fill(selector, value, guard, signal);
    };
    const first = await r.run();
    expect(first.steps[0]).toMatchObject({ status: 'failed', errorCode: 'host_error' });
    expect(passwordFills(r.host)).toBe(0);
    expect((await r.store.getLoginPolicy(LOGIN))?.loginAttempts ?? { refusedSubmits: 0 }).toMatchObject({ refusedSubmits: 0 });
    const retry = await r.run({ mode: 'retry_failed', parentRunId: first.runId });
    expect(retry.steps[0]).toMatchObject({ status: 'done' });
    // Both CAPTCHA tries are still there: the hidden attempt spent none.
    expect(r.prompter.requests.at(-2)).toMatchObject({ kind: 'captcha', attempt: 1, maxAttempts: 2 });
  });

  it('a password fill refused because the page lock was not held (PageLockError) takes its submit back', async () => {
    let refused = 0;
    const r = pnbRig({ answers: [{ value: SENTINEL.captcha }] });
    const fill = r.host.fill.bind(r.host);
    r.host.fill = async (selector, value, guard, signal) => {
      if (selector === SEL.password && refused === 0) {
        refused += 1;
        throw new PageLockError();
      }
      return fill(selector, value, guard, signal);
    };
    const first = await r.run();
    expect(first.steps[0]).toMatchObject({ status: 'failed' });
    expect(passwordFills(r.host)).toBe(0);
    expect((await r.store.getLoginPolicy(LOGIN))?.loginAttempts ?? { refusedSubmits: 0 }).toMatchObject({ refusedSubmits: 0 });
  });
});
