import { COOL_OFF_MS, FakeClock, MemoryRefreshStore, capAfterSecurityPrompt } from '@/lib/refresh';
import { loginPolicySourceOver } from '../login-policy-source';
import { appPolicyStore } from '../app-policy-store';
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
  it('is the policy store the production engine deps use', async () => {
    window.localStorage.clear();
    const deps = productionRefreshDeps({ client: fakeSupabase().client });
    const cap = capAfterSecurityPrompt('dddddddd-0000-4000-8000-000000000001', Date.now());
    await deps.store.setLoginPolicy(cap);
    expect(await appPolicyStore().getLoginPolicy(cap.bankLoginId)).toEqual(cap);

    // A raise through Settings' source is seen by the engine's store at once (same instance, no reload).
    await appPolicyStore().setLoginPolicy({ ...cap, raiseBlockedUntil: 0 });
    expect(await loginPolicySourceOver(appPolicyStore()).raise(cap.bankLoginId)).toEqual({ ok: true });
    expect((await deps.store.getLoginPolicy(cap.bankLoginId))?.modeCap).toBeNull();
  });
});
