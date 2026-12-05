import { COOL_OFF_MS, FakeClock, MemoryRefreshStore, capAfterSecurityPrompt } from '@/lib/refresh';
import { loginPolicySourceOver } from '../login-policy-source';
import { appPolicyStore } from '../app-policy-store';
import { DbPolicyStore } from '../db-policy-store';
import { LocalPolicyStore } from '../local-policy-store';
import { productionRefreshDeps } from '../production-deps';
import { fakeSupabase } from '../testing/fake-supabase';

const DAY = 24 * 60 * 60 * 1000;

describe('loginPolicySourceOver', () => {
  it('reads the engine policy and raises only through the engine rule', async () => {
    const clock = new FakeClock();
    const store = new MemoryRefreshStore();
    const source = loginPolicySourceOver(store, clock);
    expect(await source.get('login-1')).toBeNull();
    expect(await source.raise('login-1')).toEqual({ ok: true });

    const t0 = clock.now();
    await store.setLoginPolicy(capAfterSecurityPrompt('login-1', t0));
    expect(await source.get('login-1')).toEqual({ bankLoginId: 'login-1', modeCap: 'user_types', raiseBlockedUntil: t0 + COOL_OFF_MS, lastSecurityPromptAt: t0 });

    clock.advance(6 * DAY);
    expect(await source.raise('login-1')).toEqual({ ok: false, reason: 'cool_off', until: t0 + COOL_OFF_MS });
    expect((await store.getLoginPolicy('login-1'))?.modeCap).toBe('user_types');

    clock.advance(2 * DAY);
    expect(await source.raise('login-1')).toEqual({ ok: true });
    expect(await source.get('login-1')).toMatchObject({ modeCap: null, raiseBlockedUntil: null, lastSecurityPromptAt: t0 });
  });
});

describe('appPolicyStore', () => {
  const LOGIN = 'dddddddd-0000-4000-8000-000000000001';

  it('is the policy store the production engine deps use, backed by the login row', async () => {
    window.localStorage.clear();
    const sb = fakeSupabase();
    sb.tables.bank_logins.push({ id: LOGIN, bank: 'PNB', login_mode: 'auto' });
    const deps = productionRefreshDeps({ client: sb.client });
    const cap = capAfterSecurityPrompt(LOGIN, Date.now());
    await deps.store.setLoginPolicy(cap);
    expect(appPolicyStore(sb.client)).toBe(appPolicyStore(sb.client));
    expect(await appPolicyStore(sb.client).getLoginPolicy(LOGIN)).toEqual(cap);
    expect(sb.tables.bank_logins[0]).toMatchObject({
      login_mode_cap: 'user_types',
      login_cap_reason: 'security_prompt',
      login_cap_set_at: new Date(cap.lastSecurityPromptAt as number).toISOString(),
      login_cap_blocked_until: new Date(cap.raiseBlockedUntil as number).toISOString(),
    });

    // Once the database's cool-off has ended, a raise through Settings' source is seen by the engine at once.
    sb.tables.bank_logins[0].login_cap_blocked_until = new Date(Date.now() - 1000).toISOString();
    expect(await loginPolicySourceOver(appPolicyStore(sb.client)).raise(LOGIN)).toEqual({ ok: true });
    expect((await deps.store.getLoginPolicy(LOGIN))?.modeCap).toBeNull();
    expect(sb.tables.bank_logins[0]).toMatchObject({ login_mode_cap: null, login_cap_blocked_until: null, login_cap_reason: 'security_prompt' });
  });

  it('reads a cap refused by the database as a cool-off with its end', async () => {
    window.localStorage.clear();
    const sb = fakeSupabase();
    const until = Date.now() + COOL_OFF_MS;
    sb.tables.bank_logins.push({ id: LOGIN, login_mode_cap: 'user_types', login_cap_blocked_until: new Date(until).toISOString() });
    // The store's own clock says the cool-off is over (a fast device clock); the database refuses.
    const emptyDevice = { getItem: () => null, setItem: () => undefined };
    const store = new DbPolicyStore(sb.client, new LocalPolicyStore(emptyDevice), { now: () => until + DAY, sleep: async () => undefined });
    sb.refuseUpdates('bank_logins', { code: 'BR001', message: 'cool-off' });
    expect(await loginPolicySourceOver(store, { now: () => until + DAY, sleep: async () => undefined }).raise(LOGIN)).toEqual({
      ok: false,
      reason: 'cool_off',
      until,
    });
  });
});
