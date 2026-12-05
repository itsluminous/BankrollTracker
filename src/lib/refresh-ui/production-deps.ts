import type { SupabaseClient } from '@supabase/supabase-js';
import { listBankAccounts, listBankLogins } from '@/lib/db/bank-refresh-repo';
import { systemClock, type LoginTarget, type ResultSink } from '@/lib/refresh';
import type { GetUnlockedVault, RefreshDeps, RefreshPlatform } from './deps';
import { defaultRefreshPlatform } from './android-platform';
import { appPolicyStore } from './app-policy-store';
import type { PolicyStore } from './local-policy-store';
import { SupabaseRefreshStore } from './supabase-store';
import { vaultUnlocker, type VaultUnlock } from './vault-resolver';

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

/** No vault given: every run that needs a saved login counts as locked and does not start. */
export const lockedVault: GetUnlockedVault = async () => null;

export function productionRefreshDeps(o: {
  client: SupabaseClient;
  /**
   * Omitted: the platform of where the app runs (defaultRefreshPlatform): the
   * Android one inside the Android app, null in a browser. null forces the web.
   */
  platform?: RefreshPlatform | null;
  /**
   * The app's vault (VaultContextValue). A run that fills a login asks for it
   * through the vault's unlock prompt; the resolver then decrypts each field
   * from its bank_logins row only when the host fills it (vault-resolver.ts).
   */
  vault?: VaultUnlock;
  /** Overrides `vault` (tests and the dev preview). */
  getUnlockedVault?: GetUnlockedVault;
  sink?: ResultSink;
  /** Per-login policies; defaults to the app's shared store (bank_logins caps), which Settings reads too. */
  policies?: PolicyStore;
}): RefreshDeps {
  const platform = o.platform === undefined ? defaultRefreshPlatform() : o.platform;
  return {
    platform,
    store: new SupabaseRefreshStore({
      client: o.client,
      device: platform?.device ?? 'Web app',
      policies: o.policies ?? appPolicyStore(o.client),
    }),
    sink: o.sink ?? unwiredSink,
    loadLogins: () => loadLoginTargets(o.client),
    getUnlockedVault: o.getUnlockedVault ?? (o.vault ? vaultUnlocker(o.client, o.vault) : lockedVault),
    clock: systemClock,
    newId: uuidV4,
  };
}
