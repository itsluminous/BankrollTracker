import type { SupabaseClient } from '@supabase/supabase-js';
import { listBankAccounts, listBankLogins } from '@/lib/db/bank-refresh-repo';
import { systemClock, type LoginTarget, type ResultSink } from '@/lib/refresh';
import type { GetUnlockedVault, RefreshDeps, RefreshPlatform } from './deps';
import { appPolicyStore } from './app-policy-store';
import type { PolicyStore } from './local-policy-store';
import { SupabaseRefreshStore } from './supabase-store';

/**
 * Bank logins from Settings as engine targets. Only the bank, the holder name
 * (as the row label), the login mode and the accounts' last 4 digits are kept;
 * the encrypted username and password the query returns are dropped here.
 */
export async function loadLoginTargets(client: SupabaseClient): Promise<LoginTarget[]> {
  const [logins, accounts] = await Promise.all([listBankLogins(client), listBankAccounts(client)]);
  return logins.map((l) => ({
    id: l.id,
    bank: l.bank,
    label: `${l.bank} - ${l.holderName}`,
    loginMode: l.loginMode,
    accounts: accounts
      .filter((a) => a.bankLoginId === l.id)
      .map((a) => ({ id: a.id, kind: a.kind, last4: a.accountLast4, hasFds: a.hasFds })),
  }));
}

/**
 * Saving read balances needs upsert_daily_snapshot with the holder, bank and
 * full account number, which the platform task wires. Until then a save fails
 * and the step reports save_failed instead of pretending to have saved.
 */
export const unwiredSink: ResultSink = {
  async saveAccount() {
    throw new Error('Saving refreshed balances is not wired on this platform yet');
  },
};

/**
 * A v4 uuid. The tables take only uuids, and the engine's fallback id (used
 * when crypto.randomUUID is missing, as on older Android WebViews) is not one.
 */
export function uuidV4(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === 'function') return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The vault belongs to the Settings task; until it is injected, logins count as locked. */
export const lockedVault: GetUnlockedVault = async () => null;

export function productionRefreshDeps(o: {
  client: SupabaseClient;
  platform?: RefreshPlatform | null;
  getUnlockedVault?: GetUnlockedVault;
  sink?: ResultSink;
  /** Per-login policies; defaults to the app's shared store, which Settings reads too. */
  policies?: PolicyStore;
}): RefreshDeps {
  let logins: LoginTarget[] = [];
  const platform = o.platform ?? null;
  return {
    platform,
    store: new SupabaseRefreshStore({
      client: o.client,
      device: platform?.device ?? 'Web app',
      getLogins: () => logins,
      policies: o.policies ?? appPolicyStore(),
    }),
    sink: o.sink ?? unwiredSink,
    loadLogins: async () => {
      logins = await loadLoginTargets(o.client);
      return logins;
    },
    getUnlockedVault: o.getUnlockedVault ?? lockedVault,
    clock: systemClock,
    newId: uuidV4,
  };
}
