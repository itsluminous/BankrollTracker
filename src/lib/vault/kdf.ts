import { assertWellFormed, getSubtle, utf8Encode, zeroBytes } from './bytes';
import { VaultError } from './errors';

export const KDF_NAME = 'pbkdf2-sha256';
export const PBKDF2_ITERATIONS = 600_000;
/** Refuse absurd iteration counts from a tampered row (a client-side hang). */
export const PBKDF2_MAX_ITERATIONS = 10_000_000;
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
export const DEK_BYTES = 32;
export const GCM_TAG_BYTES = 16;
export const KEY_VERSION = 1;
export const SUPPORTED_KEY_VERSIONS: readonly number[] = [KEY_VERSION];
export const MIN_PASSPHRASE_CODE_POINTS = 14;
export const MAX_PASSPHRASE_CODE_POINTS = 1024;

function normalize(passphrase: unknown): string {
  if (typeof passphrase !== 'string') throw new VaultError('invalid_input');
  assertWellFormed(passphrase);
  const n = passphrase.normalize('NFC');
  if (Array.from(n).length > MAX_PASSPHRASE_CODE_POINTS) {
    throw new VaultError('invalid_input');
  }
  return n;
}

/**
 * For a passphrase being set (create or change): NFC-normalised, at least
 * 14 code points. The check that it differs from the app login password
 * belongs to the Settings UI, which is the only place that sees both.
 */
export function normalizeNewPassphrase(passphrase: unknown): string {
  const n = normalize(passphrase);
  if (Array.from(n).length < MIN_PASSPHRASE_CODE_POINTS || n.trim().length === 0) {
    throw new VaultError('weak_passphrase');
  }
  return n;
}

/**
 * For a passphrase being checked (unlock): NFC-normalised only. The length
 * rule is not re-applied, so raising it later cannot lock anyone out.
 */
export function normalizeExistingPassphrase(passphrase: unknown): string {
  const n = normalize(passphrase);
  if (n.length === 0) throw new VaultError('unlock_failed');
  return n;
}

export function assertIterations(iterations: unknown): number {
  if (
    typeof iterations !== 'number' ||
    !Number.isInteger(iterations) ||
    iterations < PBKDF2_ITERATIONS ||
    iterations > PBKDF2_MAX_ITERATIONS
  ) {
    throw new VaultError('unsupported_version');
  }
  return iterations;
}

/**
 * Derives the key-encryption key. It is non-extractable and can only wrap
 * and unwrap keys, so it cannot encrypt data or be exported.
 */
export async function deriveKek(
  normalizedPassphrase: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const subtle = getSubtle();
  if (salt.length !== SALT_BYTES) throw new VaultError('invalid_input');
  assertIterations(iterations);
  const pw = utf8Encode(normalizedPassphrase);
  try {
    const base = await subtle.importKey('raw', pw, 'PBKDF2', false, ['deriveKey']);
    return await subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt: new Uint8Array(salt), iterations },
      base,
      { name: 'AES-GCM', length: 256 },
      false,
      ['wrapKey', 'unwrapKey'],
    );
  } catch (e) {
    // PBKDF2 does not fail on a wrong passphrase, so this is an engine failure.
    if (e instanceof VaultError) throw e;
    throw new VaultError('crypto_failed');
  } finally {
    zeroBytes(pw);
  }
}
