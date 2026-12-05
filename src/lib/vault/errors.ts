/**
 * Errors thrown by the vault. Every message is a fixed string chosen by the
 * code alone: no plaintext, passphrase, key bytes, ciphertext or WebCrypto
 * cause text is ever attached, so an error can be logged or shown safely.
 */
export type VaultErrorCode =
  | 'invalid_input'
  | 'weak_passphrase'
  | 'locked'
  | 'unlock_failed'
  | 'decrypt_failed'
  | 'unsupported_version'
  | 'extra_wrap_failed'
  | 'crypto_failed'
  | 'crypto_unavailable';

const MESSAGES: Readonly<Record<VaultErrorCode, string>> = {
  invalid_input: 'Vault input is malformed.',
  weak_passphrase: 'Vault passphrase must be at least 14 characters.',
  locked: 'Vault is locked.',
  unlock_failed: 'Vault could not be unlocked.',
  decrypt_failed: 'Encrypted field could not be decrypted.',
  unsupported_version: 'Vault data uses an unsupported format or version.',
  extra_wrap_failed: 'Device key wrap failed.',
  crypto_failed: 'A cryptographic operation failed.',
  crypto_unavailable: 'WebCrypto is not available in this environment.',
};

export class VaultError extends Error {
  readonly code: VaultErrorCode;

  constructor(code: VaultErrorCode) {
    super(MESSAGES[code]);
    this.name = 'VaultError';
    this.code = code;
    // Keep instanceof working when the class is transpiled to ES5-style code.
    Object.setPrototypeOf(this, VaultError.prototype);
  }
}

export function vaultErrorMessage(code: VaultErrorCode): string {
  return MESSAGES[code];
}
