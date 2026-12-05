import { VaultError } from '@/lib/vault';
import { VaultKeyConflictError } from '@/lib/db/bank-refresh-repo';

/**
 * Errors the Settings and vault UI show. Each code maps to a fixed message
 * (i18n key `settings.errors.<code>`). Nothing from the cause, such as a
 * Supabase message that can name a key or a value, is ever kept or shown.
 */
export type SettingsErrorCode =
  | 'cancelled'
  | 'signed_out'
  | 'locked'
  | 'wrong_passphrase'
  | 'weak_passphrase'
  | 'passphrase_mismatch'
  | 'same_as_login'
  | 'login_password_required'
  | 'vault_conflict'
  | 'vault_missing'
  | 'device_failed'
  | 'load_failed'
  | 'save_failed'
  | 'delete_failed'
  | 'reset_failed'
  | 'decrypt_failed'
  | 'crypto_failed'
  | 'partial_save'
  | 'edit_partial';

export class SettingsError extends Error {
  readonly code: SettingsErrorCode;

  constructor(code: SettingsErrorCode) {
    super(`Settings action failed: ${code}`);
    this.name = 'SettingsError';
    this.code = code;
    Object.setPrototypeOf(this, SettingsError.prototype);
  }
}

/** Map any thrown value to a fixed code; `fallback` is used for unknown causes. */
export function toSettingsError(e: unknown, fallback: SettingsErrorCode): SettingsError {
  if (e instanceof SettingsError) return e;
  if (e instanceof VaultKeyConflictError) return new SettingsError('vault_conflict');
  if (e instanceof VaultError) {
    switch (e.code) {
      case 'unlock_failed':
        return new SettingsError('wrong_passphrase');
      case 'weak_passphrase':
        return new SettingsError('weak_passphrase');
      case 'locked':
        return new SettingsError('locked');
      case 'decrypt_failed':
        return new SettingsError('decrypt_failed');
      case 'extra_wrap_failed':
        return new SettingsError('device_failed');
      default:
        return new SettingsError('crypto_failed');
    }
  }
  return new SettingsError(fallback);
}

export function settingsErrorKey(code: SettingsErrorCode): string {
  return `settings.errors.${code}`;
}
