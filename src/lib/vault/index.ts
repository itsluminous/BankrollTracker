/**
 * Client-side vault for bank login secrets (ARCHITECTURE.md section 4).
 * WebCrypto only. The test double lives in ./testing and is not exported here.
 */
export { VaultError, type VaultErrorCode } from './errors';
export { FIELD_NAMES, type FieldName } from './aad';
export { toBytea, fromBytea } from './bytes';
export {
  KDF_NAME,
  KEY_VERSION,
  MIN_PASSPHRASE_CODE_POINTS,
  PBKDF2_ITERATIONS,
} from './kdf';
export {
  changePassphrase,
  createVault,
  fromBankLoginSecretColumns,
  fromVaultKeysRow,
  keyVersionOf,
  toBankLoginSecretColumns,
  toVaultKeysRow,
  unlockVault,
  type BankLoginSecretColumns,
  type EncryptedField,
  type UnlockedVault,
  type VaultKeyRecord,
  type VaultKeysRow,
} from './vault';
export {
  enrollExtraWrap,
  unlockWithExtraWrap,
  type ExtraKeyWrap,
  type ExtraWrapContext,
} from './extra-wrap';
