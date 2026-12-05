/**
 * Test-only: the production refresh dependencies (productionRefreshDeps, so
 * the Supabase run store and the app's shared policy store) with the real PNB
 * adapter over the engine's fake host on the SYNTHETIC PNB pages. Logins come
 * from an in-memory Supabase stand-in seeded with one PNB login. Nothing
 * contacts PNB or Supabase. Uses fs-backed fixtures, so it is for Jest only.
 */
import { FakeClock, MemoryResultSink, type LoginTarget, type SecretResolver } from '@/lib/refresh';
import { pnbAdapter } from '@/lib/refresh/adapters/pnb';
import type { FakeHost } from '@/lib/refresh/testing/fake-host';
import { pnbHost, type PnbScenario } from '@/lib/refresh/testing/pnb-scenario';
import type { RefreshDeps } from '../deps';
import { productionRefreshDeps } from '../production-deps';
import type { PolicyStore } from '../local-policy-store';
import { fakeSupabase, type FakeSupabase } from './fake-supabase';
import { TestBankPage } from './test-deps';

export const PNB_LOGIN_ID = 'bbbbbbbb-0000-4000-8000-0000000000a1';
export const PNB_SAVINGS_ID = 'cccccccc-0000-4000-8000-0000000000a1';
export const PNB_CURRENT_ID = 'cccccccc-0000-4000-8000-0000000000a2';

/** A dummy ciphertext; the fake host has its own synthetic credentials. */
const BYTES = '\\x00112233445566778899aabbccddeeff';
const IV1 = '\\x000102030405060708090a0b';
const IV2 = '\\x0b0a09080706050403020100';

export interface PnbProductionDeps extends RefreshDeps {
  clock: FakeClock;
  sink: MemoryResultSink;
  sb: FakeSupabase;
  hosts: FakeHost[];
}

export function pnbProductionDeps(
  o: {
    scenario?: PnbScenario;
    loginMode?: LoginTarget['loginMode'];
    clock?: FakeClock;
    /** Second account is savings ••••4321 and also marked as having FDs (PNB then cannot tell whose FDs they are). */
    fdsOnBoth?: boolean;
    /** Defaults to the app's shared store (appPolicyStore), as in production. */
    policies?: PolicyStore;
  } = {},
): PnbProductionDeps {
  const clock = o.clock ?? new FakeClock(Date.now());
  const sb = fakeSupabase(() => clock.now());
  sb.tables.bank_logins.push({
    id: PNB_LOGIN_ID,
    bank: 'PNB',
    holder_name: 'Example',
    username_ct: BYTES,
    username_iv: IV1,
    password_ct: BYTES,
    password_iv: IV2,
    login_mode: o.loginMode ?? 'auto',
    sort_order: 0,
  });
  sb.tables.bank_accounts.push(
    { id: PNB_SAVINGS_ID, bank_login_id: PNB_LOGIN_ID, kind: 'savings', account_last4: '1234', has_fds: true },
    o.fdsOnBoth
      ? { id: PNB_CURRENT_ID, bank_login_id: PNB_LOGIN_ID, kind: 'savings', account_last4: '4321', has_fds: true }
      : { id: PNB_CURRENT_ID, bank_login_id: PNB_LOGIN_ID, kind: 'current', account_last4: '5678', has_fds: false },
  );
  const hosts: FakeHost[] = [];
  const sink = new MemoryResultSink();
  // The fake host resolves its own synthetic credentials; the vault only has to be unlocked.
  const vault: SecretResolver = { resolve: async () => 'unused: the fake host has its own secrets' };
  const deps = productionRefreshDeps({
    client: sb.client,
    sink,
    getUnlockedVault: async () => vault,
    policies: o.policies,
    platform: {
      device: 'Test device',
      adapters: [pnbAdapter],
      createHost: () => {
        const h = pnbHost(clock, o.scenario, [PNB_LOGIN_ID]);
        hosts.push(h);
        return h;
      },
      BankPage: TestBankPage,
    },
  });
  return { ...deps, clock, sink, sb, hosts };
}
