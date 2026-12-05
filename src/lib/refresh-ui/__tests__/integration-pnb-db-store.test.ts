/**
 * Integration (merge of paise-schema-followup and pnb-block-retry): a login
 * PNB refused, then a retry, through the production stores only. The run
 * store is SupabaseRefreshStore and the policy store is DbPolicyStore (caps
 * on the bank_logins row, the attempts record on this device), both over the
 * in-memory Supabase stand-in. No network: blockNetwork() fails any attempt.
 */
import { clearLoginBlock, FakeClock, loginBlocks, RefreshEngine, type RunInput } from '@/lib/refresh';
import { pnbAdapter } from '@/lib/refresh/adapters/pnb';
import { blockNetwork } from '@/lib/refresh/testing/network-guard';
import { SEL } from '@/lib/refresh/testing/pnb-scenario';
import { ScriptedPrompter, SENTINEL, settle, type Answer } from '@/lib/refresh/testing/scenario';
import type { FakeHost } from '@/lib/refresh/testing/fake-host';
import { appPolicyStore } from '../app-policy-store';
import { DbPolicyStore } from '../db-policy-store';
import { LocalPolicyStore, POLICY_STORAGE_KEY, type KeyValueStorage } from '../local-policy-store';
import type { PolicyStore } from '../local-policy-store';
import { SupabaseRefreshStore } from '../supabase-store';
import { PNB_LOGIN_ID, pnbProductionDeps, type PnbProductionDeps } from '../testing/pnb-production-deps';

blockNetwork();

const passwordFills = (hosts: FakeHost[]) =>
  hosts.reduce((n, h) => n + h.log.filter((a) => a.op === 'fill' && (a as { selector: string }).selector === SEL.password).length, 0);

function memoryStorage(): KeyValueStorage & { data: Record<string, string> } {
  const data: Record<string, string> = {};
  return { data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => void (data[k] = v) };
}

async function runOn(d: PnbProductionDeps, answers: Answer[], input: Partial<RunInput> = {}) {
  const logins = await d.loadLogins();
  const platform = d.platform!;
  const engine = new RefreshEngine({
    host: platform.createHost({ resolve: async () => '' }),
    adapters: platform.adapters,
    store: d.store,
    sink: d.sink,
    prompter: new ScriptedPrompter(d.clock, answers),
    clock: d.clock,
    newId: d.newId,
  });
  return settle(d.clock, engine.run({ recordDate: '2026-12-05', mode: 'full', logins, ...input }));
}

describe('PNB refused login, then a retry, over DbPolicyStore and SupabaseRefreshStore', () => {
  it('the production policy store is the DB-backed one', () => {
    const d = pnbProductionDeps();
    expect(appPolicyStore(d.sb.client)).toBeInstanceOf(DbPolicyStore);
  });

  it('a refused password is not submitted again by a retry or a full refresh until the user clears it', async () => {
    const clock = new FakeClock(Date.UTC(2026, 11, 5, 4, 0, 0));
    const storage = memoryStorage();
    // The DB-backed store needs the stand-in's client, which pnbProductionDeps creates.
    const holder: { db?: DbPolicyStore } = {};
    const policies: PolicyStore = { getLoginPolicy: (id) => holder.db!.getLoginPolicy(id), setLoginPolicy: (p) => holder.db!.setLoginPolicy(p) };
    const d = pnbProductionDeps({ clock, scenario: { password: 'WRONG-PASS' }, policies });
    holder.db = new DbPolicyStore(d.sb.client, new LocalPolicyStore(storage, clock), clock);
    const row = () => d.sb.tables.bank_logins.find((r) => r.id === PNB_LOGIN_ID)!;

    const refused = await runOn(d, [{ value: SENTINEL.captcha }]);
    expect(refused.steps[0]).toMatchObject({ kind: 'login', status: 'failed', errorCode: 'login_rejected' });
    expect(passwordFills(d.hosts)).toBe(1);
    expect(refused.blockedLogins.map((b) => b.cause)).toEqual(['login_rejected']);

    // The attempts record is on this device only; the bank_logins row holds no cap and no count.
    const cache = JSON.parse(storage.data[POLICY_STORAGE_KEY]) as { attempts: Record<string, { refusedWith: string }> };
    expect(cache.attempts[PNB_LOGIN_ID]).toMatchObject({ refusedWith: 'login_rejected' });
    expect(row().login_mode_cap ?? null).toBeNull();
    const bankLoginWrites = JSON.stringify(d.sb.writes.filter((w) => w.table === 'bank_logins'));
    expect(bankLoginWrites).not.toMatch(/refused|attempts|stepIds/i);

    // "Retry failed only": the login is stored skipped by the insert itself (error_code kept), no password.
    const retry = await runOn(d, [{ value: SENTINEL.captcha }], { mode: 'retry_failed', parentRunId: refused.runId });
    expect(retry.steps[0]).toMatchObject({ kind: 'login', status: 'skipped', errorCode: 'login_blocked' });
    const stored = d.sb.tables.refresh_steps.find((s) => s.id === retry.steps[0].id)!;
    expect([stored.status, stored.error_code, stored.retry_of]).toEqual(['skipped', 'login_blocked', refused.steps[0].id]);
    const inserted = d.sb.writes.find((w) => w.table === 'refresh_steps' && w.op === 'insert' && JSON.stringify(w.payload).includes(retry.steps[0].id));
    expect(JSON.stringify(inserted?.payload)).toContain('login_blocked');
    expect(d.sb.writes.some((w) => w.table === 'refresh_steps' && w.op === 'update' && JSON.stringify(w.payload).includes('login_blocked'))).toBe(false);

    // A full refresh too.
    const full = await runOn(d, [{ value: SENTINEL.captcha }]);
    expect(full.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(passwordFills(d.hosts)).toBe(1);

    // The Refresh screen's view of the block reads the same stores.
    expect(await loginBlocks(d.store, [pnbAdapter], await d.loadLogins(), '2026-12-05', 3)).toHaveLength(1);

    // "I checked, try this login again": one more submit is allowed, and PNB refusing it blocks again.
    await clearLoginBlock(d.store, PNB_LOGIN_ID, '2026-12-05', clock.now());
    expect(await loginBlocks(d.store, [pnbAdapter], await d.loadLogins(), '2026-12-05', 3)).toHaveLength(0);
    const again = await runOn(d, [{ value: SENTINEL.captcha }]);
    expect(again.steps[0]).toMatchObject({ status: 'failed', errorCode: 'login_rejected' });
    expect(passwordFills(d.hosts)).toBe(2);
    const after = await runOn(d, [{ value: SENTINEL.captcha }], { mode: 'retry_failed', parentRunId: again.runId });
    expect(after.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(passwordFills(d.hosts)).toBe(2);
  });

  it('a phone with no attempts record still sees the refusal in the shared run history and submits nothing', async () => {
    const clock = new FakeClock(Date.UTC(2026, 11, 5, 4, 0, 0));
    const a = pnbProductionDeps({ clock, scenario: { password: 'WRONG-PASS' } });
    const refused = await runOn(a, [{ value: SENTINEL.captcha }]);
    expect(refused.steps[0]).toMatchObject({ errorCode: 'login_rejected' });
    // Phone B: same Supabase tables and the DB-backed store, but its own empty device cache.
    const bPolicies = new DbPolicyStore(a.sb.client, new LocalPolicyStore(memoryStorage(), clock), clock);
    const b: PnbProductionDeps = { ...a, hosts: [], store: new SupabaseRefreshStore({ client: a.sb.client, device: 'Phone B', policies: bPolicies }) };
    const hostsBefore = a.hosts.length;
    const onB = await runOn(b, [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }]);
    expect(onB.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(passwordFills(a.hosts.slice(hostsBefore))).toBe(0);
    expect(a.hosts.length).toBe(hostsBefore + 1);
  });
  it("a refusal on no chain from the day's latest run is found through listRefreshRuns and still blocks another phone", async () => {
    const clock = new FakeClock(Date.UTC(2026, 11, 5, 4, 0, 0));
    const holder: { db?: DbPolicyStore } = {};
    const policies: PolicyStore = { getLoginPolicy: (id) => holder.db!.getLoginPolicy(id), setLoginPolicy: (p) => holder.db!.setLoginPolicy(p) };
    const a = pnbProductionDeps({ clock, scenario: { password: 'WRONG-PASS' }, policies });
    holder.db = new DbPolicyStore(a.sb.client, new LocalPolicyStore(memoryStorage(), clock), clock);
    const refused = await runOn(a, [{ value: SENTINEL.captcha }]);
    expect(refused.steps[0]).toMatchObject({ errorCode: 'login_rejected' });
    // A later full run of the day that has no PNB step (no parent): it is the day's latest run.
    clock.advance(60_000);
    await a.store.createRun({ id: 'ffffffff-0000-4000-8000-0000000000f1', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'done', startedAt: clock.now(), finishedAt: clock.now() }, []);
    // Phone B: the same tables, the DB-backed store, an empty device cache.
    const bPolicies = new DbPolicyStore(a.sb.client, new LocalPolicyStore(memoryStorage(), clock), clock);
    const b: PnbProductionDeps = { ...a, store: new SupabaseRefreshStore({ client: a.sb.client, device: 'Phone B', policies: bPolicies }) };
    const hostsBefore = a.hosts.length;
    const onB = await runOn(b, [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }]);
    expect(onB.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(passwordFills(a.hosts.slice(hostsBefore))).toBe(0);
  });
});
