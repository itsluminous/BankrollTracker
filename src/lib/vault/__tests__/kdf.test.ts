/** @jest-environment node */
import { randomBytes } from '../bytes';
import { VaultError } from '../errors';
import {
  PBKDF2_ITERATIONS,
  SALT_BYTES,
  assertIterations,
  deriveKek,
  normalizeExistingPassphrase,
  normalizeNewPassphrase,
} from '../kdf';

jest.setTimeout(60_000);

const PASS = 'synthetic-test-passphrase-1';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof VaultError ? e.code : 'not-a-vault-error';
  }
  return undefined;
}

async function roundTrips(wrapper: CryptoKey, unwrapper: CryptoKey): Promise<boolean> {
  const subtle = globalThis.crypto.subtle;
  const k = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = randomBytes(12);
  const wrapped = await subtle.wrapKey('raw', k, wrapper, { name: 'AES-GCM', iv });
  try {
    await subtle.unwrapKey('raw', wrapped, unwrapper, { name: 'AES-GCM', iv }, 'AES-GCM', false, ['encrypt']);
    return true;
  } catch {
    return false;
  }
}

describe('passphrase policy', () => {
  it('rejects 13 code points and accepts 14', () => {
    expect(codeOf(() => normalizeNewPassphrase('a'.repeat(13)))).toBe('weak_passphrase');
    expect(normalizeNewPassphrase('a'.repeat(14))).toBe('a'.repeat(14));
  });

  it('rejects a whitespace-only passphrase', () => {
    expect(codeOf(() => normalizeNewPassphrase(' '.repeat(20)))).toBe('weak_passphrase');
    expect(codeOf(() => normalizeNewPassphrase('\t\n'.repeat(10)))).toBe('weak_passphrase');
  });

  it('counts code points, not UTF-16 units', () => {
    // 13 astral characters are 26 UTF-16 units but still too short.
    expect(codeOf(() => normalizeNewPassphrase('\u{1F600}'.repeat(13)))).toBe('weak_passphrase');
    expect(codeOf(() => normalizeNewPassphrase('\u{1F600}'.repeat(14)))).toBeUndefined();
  });

  it('NFC-normalises composed and decomposed forms to the same text', () => {
    const composed = 'caf\u00e9-synthetic-pass';
    const decomposed = 'cafe\u0301-synthetic-pass';
    expect(normalizeNewPassphrase(decomposed)).toBe(normalizeNewPassphrase(composed));
  });

  it('rejects non-strings and empty unlock input', () => {
    expect(codeOf(() => normalizeNewPassphrase(undefined))).toBe('invalid_input');
    expect(codeOf(() => normalizeExistingPassphrase(''))).toBe('unlock_failed');
  });

  it('does not put the passphrase in the error', () => {
    const secret = 'short-secret';
    try {
      normalizeNewPassphrase(secret);
      throw new Error('should have thrown');
    } catch (e) {
      const err = e as Error;
      expect(err.message).not.toContain(secret);
      expect(String(err.stack)).not.toContain(secret);
      expect(JSON.stringify(err)).not.toContain(secret);
    }
  });

  it('refuses iteration counts below the floor or absurdly high', () => {
    expect(codeOf(() => assertIterations(PBKDF2_ITERATIONS - 1))).toBe('unsupported_version');
    expect(codeOf(() => assertIterations(1e9))).toBe('unsupported_version');
    expect(codeOf(() => assertIterations('600000'))).toBe('unsupported_version');
    expect(assertIterations(PBKDF2_ITERATIONS)).toBe(PBKDF2_ITERATIONS);
  });
});

describe('deriveKek', () => {
  const salt = randomBytes(SALT_BYTES);
  let kek: CryptoKey;

  beforeAll(async () => {
    kek = await deriveKek(normalizeNewPassphrase(PASS), salt, PBKDF2_ITERATIONS);
  });

  it('is non-extractable and can only wrap and unwrap', () => {
    expect(kek.extractable).toBe(false);
    expect([...kek.usages].sort()).toEqual(['unwrapKey', 'wrapKey']);
    expect((kek.algorithm as AesKeyAlgorithm).name).toBe('AES-GCM');
    expect((kek.algorithm as AesKeyAlgorithm).length).toBe(256);
  });

  it('derives the same key from the same passphrase and salt', async () => {
    const again = await deriveKek(normalizeNewPassphrase(PASS), salt, PBKDF2_ITERATIONS);
    expect(await roundTrips(kek, again)).toBe(true);
  });

  it('derives a different key from a different salt or passphrase', async () => {
    const otherSalt = await deriveKek(normalizeNewPassphrase(PASS), randomBytes(SALT_BYTES), PBKDF2_ITERATIONS);
    const otherPass = await deriveKek(normalizeNewPassphrase(PASS + 'x'), salt, PBKDF2_ITERATIONS);
    expect(await roundTrips(kek, otherSalt)).toBe(false);
    expect(await roundTrips(kek, otherPass)).toBe(false);
  });

  it('rejects a salt of the wrong length', async () => {
    await expect(deriveKek(PASS, randomBytes(8), PBKDF2_ITERATIONS)).rejects.toMatchObject({ code: 'invalid_input' });
  });
});
