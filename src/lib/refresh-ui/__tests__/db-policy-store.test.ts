/**
 * DbPolicyStore: the engine's per-login cap on the bank_logins row, with the
 * device cache as a fallback that fails closed.
 */
import { COOL_OFF_MS, FakeClock, capAfterSecurityPrompt, raiseLoginModeCap } from '@/lib/refresh';
import { LoginCapCoolOffError } from '@/lib/db/bank-refresh-repo';
import { DbPolicyStore } from '../db-policy-store';
import { LocalPolicyStore, POLICY_STORAGE_KEY, type KeyValueStorage } from '../local-policy-store';
import { fakeSupabase } from '../testing/fake-supabase';

const A = 'aaaaaaaa-0000-4000-8000-00000000000a';
const B = 'bbbbbbbb-0000-4000-8000-00000000000b';

function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return { data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => void (data[k] = v) };
}

function setup(storage = memoryStorage()) {
  const clock = new FakeClock();
  const sb = fakeSupabase(() => clock.now());
  sb.tables.bank_logins.push({ id: A, bank: 'PNB', login_mode: 'auto' }, { id: B, bank: 'PNB', login_mode: 'auto' });
  const store = new DbPolicyStore(sb.client, new LocalPolicyStore(storage, clock), clock);
  const row = (id: string) => sb.tables.bank_logins.find((r) => r.id === id)!;
  return { clock, sb, store, storage, row };
}

describe('DbPolicyStore', () => {
  it('stores the cap on the login row, so it survives clearing app data', async () => {
    const { clock, sb, store, row } = setup();
    const cap = capAfterSecurityPrompt(A, clock.now());
    await store.setLoginPolicy(cap);
    expect(row(A)).toMatchObject({
      login_mode_cap: 'user_types',
      login_cap_reason: 'security_prompt',
      login_cap_set_at: new Date(clock.now()).toISOString(),
      login_cap_blocked_until: new Date(clock.now() + COOL_OFF_MS).toISOString(),
    });
    // A new device (or cleared app data): empty cache, same database.
    const fresh = new DbPolicyStore(sb.client, new LocalPolicyStore(memoryStorage(), clock), clock);
    expect(await fresh.getLoginPolicy(A)).toEqual(cap);
    expect(await fresh.getLoginPolicy(B)).toBeNull();
  });

  it('keeps a cap the database did not take in the cache, applies it, and writes it on a later read', async () => {
    const { clock, sb, store, storage, row } = setup();
    const cap = capAfterSecurityPrompt(A, clock.now());
    sb.failNext('bank_logins', 1);
    await expect(store.setLoginPolicy(cap)).rejects.toThrow();
    expect(row(A).login_mode_cap).toBeUndefined();
    expect(JSON.parse(storage.data[POLICY_STORAGE_KEY]).policies[A]).toEqual(cap);

    // A fresh instance over the same device reads the cap and writes it to the database.
    const later = new DbPolicyStore(sb.client, new LocalPolicyStore(storage, clock), clock);
    expect(await later.getLoginPolicy(A)).toEqual(cap);
    expect(row(A)).toMatchObject({ login_mode_cap: 'user_types' });
    expect(JSON.parse(storage.data[POLICY_STORAGE_KEY]).policies).toEqual({});
  });

  it('reads every login as capped when the database cannot be read', async () => {
    const { clock, sb, store } = setup();
    sb.failNext('bank_logins', 2);
    for (const id of [A, B]) {
      const p = await store.getLoginPolicy(id);
      expect(p).toMatchObject({ bankLoginId: id, modeCap: 'user_types' });
      expect(p!.raiseBlockedUntil).toBeGreaterThanOrEqual(clock.now() + COOL_OFF_MS);
    }
  });

  it('reads every login as capped when the device cache is unreadable, until each is raised on purpose', async () => {
    const { clock, store, row } = setup(memoryStorage({ [POLICY_STORAGE_KEY]: '{oops' }));
    expect(await store.getLoginPolicy(A)).toMatchObject({ modeCap: 'user_types' });
    expect(await store.getLoginPolicy(B)).toMatchObject({ modeCap: 'user_types' });
    expect(await raiseLoginModeCap(store, A, clock.now())).toMatchObject({ ok: false, reason: 'cool_off' });

    clock.advance(COOL_OFF_MS + 1);
    expect(await raiseLoginModeCap(store, A, clock.now())).toEqual({ ok: true });
    expect((await store.getLoginPolicy(A))?.modeCap).toBeNull();
    expect(row(A).login_mode_cap).toBeNull();
    expect(await store.getLoginPolicy(B)).toMatchObject({ modeCap: 'user_types' });
    expect(row(B).login_mode_cap).toBeUndefined();
  });

  it('never weakens the database: a lower write keeps a longer cool-off already stored', async () => {
    const { clock, store, row } = setup();
    const longer = clock.now() + COOL_OFF_MS + 60_000;
    row(A).login_mode_cap = 'user_types';
    row(A).login_cap_blocked_until = new Date(longer).toISOString();
    await store.setLoginPolicy(capAfterSecurityPrompt(A, clock.now()));
    expect(row(A).login_cap_blocked_until).toBe(new Date(longer).toISOString());
  });

  it('refuses a raise inside the cool-off before writing, and passes on a refusal from the database', async () => {
    const { clock, sb, store, row } = setup();
    await store.setLoginPolicy(capAfterSecurityPrompt(A, clock.now()));
    await expect(store.setLoginPolicy({ bankLoginId: A, modeCap: null, raiseBlockedUntil: null, lastSecurityPromptAt: clock.now() })).rejects.toBeInstanceOf(
      LoginCapCoolOffError,
    );
    expect(row(A).login_mode_cap).toBe('user_types');

    clock.advance(COOL_OFF_MS + 1);
    sb.refuseUpdates('bank_logins', { code: 'BR001', message: 'cool-off' });
    await expect(store.setLoginPolicy({ bankLoginId: A, modeCap: null, raiseBlockedUntil: null, lastSecurityPromptAt: null })).rejects.toBeInstanceOf(
      LoginCapCoolOffError,
    );
  });

  it('carries a cap from the old device-only store into the database', async () => {
    const clock = new FakeClock();
    const old = capAfterSecurityPrompt(A, clock.now());
    const { store, row } = setup(memoryStorage({ [POLICY_STORAGE_KEY]: JSON.stringify({ [A]: old }) }));
    expect(await store.getLoginPolicy(A)).toEqual(old);
    expect(row(A)).toMatchObject({ login_mode_cap: 'user_types', login_cap_blocked_until: new Date(old.raiseBlockedUntil as number).toISOString() });
    expect(await store.getLoginPolicy(B)).toBeNull();
  });
});
