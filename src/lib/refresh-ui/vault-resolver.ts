import type { SupabaseClient } from '@supabase/supabase-js';
import { getBankLoginSecretField } from '@/lib/db/bank-refresh-repo';
import { isSecretRef, SecretUnavailableError, type SecretRef } from '@/lib/refresh';
import { abortError } from '@/lib/refresh/clock';
import { VaultError, type UnlockedVault } from '@/lib/vault';
import type { GetUnlockedVault, RunSecrets } from './deps';

/** What the refresh needs from the app's vault: the existing unlock prompt (VaultContextValue has it). */
export interface VaultUnlock {
  /** Resolves with the unlocked vault, showing the unlock (or setup) prompt when it is locked; rejects when closed. */
  requestUnlock(): Promise<UnlockedVault>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

/**
 * The credential resolver for one refresh run. Only a host's fill calls
 * resolve(), at the moment it types into the bank page. Each call reads one
 * field of one bank_logins row (ciphertext only, under RLS), decrypts it with
 * the unlocked vault and returns it; nothing is kept here, so the plain value
 * lives only until the host has filled it. It never logs, and its errors are
 * fixed text (SecretUnavailableError) that carry no value or cause.
 *
 * - The vault locked (by the user, auto-lock or a sign-out): vault_locked.
 *   Locking is final for this resolver, so no later fill of the run happens.
 * - A row that is missing, damaged, changed, of another key version or bound
 *   (by the AAD) to another user, row or field: credentials_unreadable. No
 *   other row or value is ever tried instead.
 * - A row whose stored login mode is user_types is never decrypted: the app
 *   types nothing for such a login.
 * - A failed read is a plain error (the engine records host_error).
 */
export function vaultCredentialResolver(client: SupabaseClient, vault: UnlockedVault): RunSecrets {
  return {
    isLocked: () => vault.isLocked(),
    async resolve(ref: SecretRef, signal?: AbortSignal): Promise<string> {
      if (!isSecretRef(ref) || (ref.field !== 'username' && ref.field !== 'password') || !UUID_RE.test(ref.bankLoginId)) {
        throw new SecretUnavailableError('credentials_unreadable');
      }
      checkAbort(signal);
      if (vault.isLocked()) throw new SecretUnavailableError('vault_locked');
      const row = await getBankLoginSecretField(client, ref.bankLoginId.toLowerCase(), ref.field);
      checkAbort(signal);
      if (!row) throw new SecretUnavailableError('credentials_unreadable');
      if (row.loginMode === 'user_types') throw new Error('This login is typed by the person; the app fills nothing');
      if (vault.isLocked()) throw new SecretUnavailableError('vault_locked');
      let plain: string | null = null;
      try {
        plain = await vault.decryptField(row.id, ref.field, { ct: row.ct, iv: row.iv });
      } catch (e) {
        if (e instanceof VaultError && e.code === 'locked') throw new SecretUnavailableError('vault_locked');
        throw new SecretUnavailableError('credentials_unreadable');
      }
      if (signal?.aborted || vault.isLocked()) {
        plain = null;
        if (signal?.aborted) throw abortError();
        throw new SecretUnavailableError('vault_locked');
      }
      return plain;
    },
  };
}

/** A run with no login the app fills (every one is user_types): nothing is unlocked and nothing can be decrypted. */
export const noCredentials: RunSecrets = {
  isLocked: () => false,
  async resolve() {
    throw new SecretUnavailableError('vault_locked');
  },
};

/**
 * getUnlockedVault for production: asks for the vault through the app's
 * existing unlock prompt (passphrase, or the device unlock where the platform
 * provides one), then returns the per-run resolver. Null when the prompt was
 * closed or the vault could not be unlocked: the run does not start.
 */
export function vaultUnlocker(client: SupabaseClient, unlock: VaultUnlock): GetUnlockedVault {
  return async () => {
    let vault: UnlockedVault;
    try {
      vault = await unlock.requestUnlock();
    } catch {
      return null;
    }
    if (!vault || vault.isLocked()) return null;
    return vaultCredentialResolver(client, vault);
  };
}
