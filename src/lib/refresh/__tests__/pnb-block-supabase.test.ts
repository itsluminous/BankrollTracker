/**
 * The PNB block over the production run store (SupabaseRefreshStore on the
 * in-memory Supabase stand-in), with two devices that share the run tables
 * and keep their own login policies. Review round 3: a step stored already
 * skipped must carry its reason; the Supabase store now keeps error_code and
 * finished_at on insert (paise-schema-followup). No network: blockNetwork()
 * fails any attempt.
 */
import { MAX_REFUSED_SUBMITS, MemoryRefreshStore, RefreshEngine, type RefreshStore, type RunInput } from '@/lib/refresh';
import { RefreshStoreError } from '../engine';
import { blockNetwork } from '../testing/network-guard';
import { SEL } from '../testing/pnb-scenario';
import { ScriptedPrompter, SENTINEL, settle, type Answer } from '../testing/scenario';
import type { FakeHost } from '../testing/fake-host';
import { LocalPolicyStore } from '@/lib/refresh-ui/local-policy-store';
import { productionRefreshDeps } from '@/lib/refresh-ui/production-deps';
import { PNB_LOGIN_ID, pnbProductionDeps, type PnbProductionDeps } from '@/lib/refresh-ui/testing/pnb-production-deps';
import type { RefreshDeps } from '@/lib/refresh-ui/deps';
import type { PolicyStore } from '@/lib/refresh-ui/local-policy-store';

blockNetwork();

const passwordFills = (host: FakeHost) => host.log.filter((a) => a.op === 'fill' && (a as { selector: string }).selector === SEL.password).length;

/** A second phone on the same Supabase project: same run tables, its own policies. */
function secondDevice(a: PnbProductionDeps, policies: PolicyStore): RefreshDeps {
  return { ...productionRefreshDeps({ client: a.sb.client, platform: a.platform, sink: a.sink, policies }), clock: a.clock };
}

async function runOn(deps: RefreshDeps, a: PnbProductionDeps, answers: Answer[], input: Partial<RunInput> = {}) {
  const logins = await deps.loadLogins();
  const platform = deps.platform!;
  const engine = new RefreshEngine({
    host: platform.createHost({ resolve: async () => '' }),
    adapters: platform.adapters,
    store: deps.store,
    sink: deps.sink,
    prompter: new ScriptedPrompter(a.clock, answers),
    clock: a.clock,
    newId: deps.newId,
  });
  return settle(a.clock, engine.run({ recordDate: '2026-12-05', mode: 'full', logins, ...input }));
}

const memory = (): PolicyStore => new MemoryRefreshStore() as unknown as Pick<RefreshStore, 'getLoginPolicy' | 'setLoginPolicy'>;

describe('PNB block over the Supabase run store, two devices', () => {
  it('R3-1: a full refresh that only skipped the blocked login still blocks the other phone', async () => {
    const a = pnbProductionDeps({ scenario: { password: 'WRONG-PASS' }, policies: memory() });
    const refused = await runOn(a, a, [{ value: SENTINEL.captcha }]);
    expect(refused.steps[0]).toMatchObject({ status: 'failed', errorCode: 'login_rejected' });
    // Phone A again: a full refresh (no parent run) that skips the blocked login.
    const skipped = await runOn(a, a, []);
    expect(skipped.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    const stored = a.sb.tables.refresh_steps.filter((s) => s.run_id === skipped.runId && s.kind === 'login');
    expect(stored.map((s) => [s.status, s.error_code])).toEqual([['skipped', 'login_blocked']]);

    // Phone B sees only that latest run.
    const b = secondDevice(a, memory());
    const before = a.hosts.length;
    const onB = await runOn(b, a, [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }]);
    expect(onB.steps[0]).toMatchObject({ status: 'skipped', errorCode: 'login_blocked' });
    expect(a.hosts.slice(before).reduce((n, h) => n + passwordFills(h), 0)).toBe(0);
  });

  it('R3-2 / R4-3: unreadable policy storage plus an earlier PNB step: the run is stored with the login blocked, stops, and types no password', async () => {
    const a = pnbProductionDeps({ policies: memory() });
    const first = await runOn(a, a, [{ value: 'AAAA' }, { never: true }]);
    expect(first.steps[0]).toMatchObject({ errorCode: 'captcha_timeout' });
    const broken = new LocalPolicyStore({ getItem: () => '{not json', setItem: () => undefined });
    const c = secondDevice(a, broken);
    const before = a.hosts.length;
    await expect(runOn(c, a, [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }])).rejects.toBeInstanceOf(RefreshStoreError);
    const latest = a.sb.tables.refresh_runs[a.sb.tables.refresh_runs.length - 1];
    const stored = a.sb.tables.refresh_steps.filter((s) => s.run_id === latest.id && s.kind === 'login');
    expect(stored.map((s) => [s.status, s.error_code])).toEqual([['skipped', 'login_blocked']]);
    expect(latest.status).toBe('partial');
    expect(a.hosts.slice(before).reduce((n, h) => n + passwordFills(h), 0)).toBe(0);
    const policy = await broken.getLoginPolicy(PNB_LOGIN_ID);
    expect(policy?.loginAttempts?.refusedSubmits).toBe(MAX_REFUSED_SUBMITS);
  });
});
