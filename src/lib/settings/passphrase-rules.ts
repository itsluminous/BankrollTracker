import { MIN_PASSPHRASE_CODE_POINTS } from '@/lib/vault';

/**
 * Checks for a new vault passphrase, run on the device before the vault sees
 * it. The vault enforces the length rule itself; the rule that the passphrase
 * must differ from the Balance Tracker login password lives here, because
 * only the Settings form sees both (the owner's choice: compare on the device
 * at setup, and on passphrase change). The login password is compared and
 * then dropped: it is never stored, sent or logged.
 */
export type PassphraseProblem =
  | 'weak_passphrase'
  | 'passphrase_mismatch'
  | 'login_password_required'
  | 'same_as_login';

function codePoints(s: string): number {
  return Array.from(s).length;
}

/** True when the two strings are the same after Unicode NFC normalisation. */
export function sameSecret(a: string, b: string): boolean {
  return a.normalize('NFC') === b.normalize('NFC');
}

/**
 * The first problem with a new passphrase, or null. Exact match after NFC:
 * "Password123" and "password123" count as different, as the login does.
 */
export function checkNewPassphrase(passphrase: string, confirm: string, loginPassword: string): PassphraseProblem | null {
  const n = passphrase.normalize('NFC');
  if (codePoints(n) < MIN_PASSPHRASE_CODE_POINTS || n.trim().length === 0) return 'weak_passphrase';
  if (!sameSecret(passphrase, confirm)) return 'passphrase_mismatch';
  if (loginPassword.length === 0) return 'login_password_required';
  if (sameSecret(passphrase, loginPassword)) return 'same_as_login';
  return null;
}
