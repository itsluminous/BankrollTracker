import { assertFieldName, canonicalUuid, encodeAad, fieldAad, wrapAad, type FieldName } from './aad';
import {
  assertWellFormed,
  concatBytes,
  copyBytes,
  fromBytea,
  getSubtle,
  randomBytes,
  toBytea,
  utf8Decode,
  utf8Encode,
  zeroBytes,
  type Bytes,
} from './bytes';
import { VaultError, type VaultErrorCode } from './errors';
import type { ExtraKeyWrap } from './extra-wrap';
import {
  DEK_BYTES,
  GCM_TAG_BYTES,
  IV_BYTES,
  KDF_NAME,
  KEY_VERSION,
  PBKDF2_ITERATIONS,
  SALT_BYTES,
  SUPPORTED_KEY_VERSIONS,
  assertIterations,
  deriveKek,
  normalizeExistingPassphrase,
  normalizeNewPassphrase,
} from './kdf';

/**
 * The per-user key record (one `vault_keys` row). `wrappedDek` is
 *   [key version] || AES-GCM-wrap(KEK, DEK) (48) || key-check IV (12) || key-check tag (16)
 * The key check is an AES-GCM tag over empty plaintext under the DEK; it lets
 * every unlock path (passphrase or device wrap) prove it holds this record's
 * data key, and reveals nothing about the key.
 */
export interface VaultKeyRecord {
  userId: string;
  kdf: typeof KDF_NAME;
  iterations: number;
  salt: Uint8Array;
  wrappedDek: Uint8Array;
  wrapIv: Uint8Array;
}

/** `vault_keys` columns (ARCHITECTURE.md section 5), bytea as '\x' hex. */
export interface VaultKeysRow {
  user_id: string;
  kdf: string;
  iterations: number;
  salt: string;
  wrapped_dek: string;
  wrap_iv: string;
}

/** One encrypted field: `ct` is [key version] || ciphertext || GCM tag. */
export interface EncryptedField {
  ct: Uint8Array;
  iv: Uint8Array;
}

/** The secret columns of a `bank_logins` row, bytea as '\x' hex. */
export interface BankLoginSecretColumns {
  username_ct: string;
  username_iv: string;
  password_ct: string;
  password_iv: string;
}

const WRAP_CT_BYTES = DEK_BYTES + GCM_TAG_BYTES;
const KEY_CHECK_BYTES = IV_BYTES + GCM_TAG_BYTES;
const WRAPPED_DEK_BYTES = 1 + WRAP_CT_BYTES + KEY_CHECK_BYTES;
const DEK_ALGORITHM: AesKeyGenParams = { name: 'AES-GCM', length: 256 };
const DEK_USAGES: KeyUsage[] = ['encrypt', 'decrypt'];

/** Re-throws a VaultError unchanged; anything else becomes `code` (its text is dropped). */
function vaultFailure(e: unknown, code: VaultErrorCode): never {
  if (e instanceof VaultError) throw e;
  throw new VaultError(code);
}

function assertSupportedVersion(version: number | undefined): number {
  if (version === undefined || !SUPPORTED_KEY_VERSIONS.includes(version)) {
    throw new VaultError('unsupported_version');
  }
  return version;
}

/** Checks a record's shape and parameters before any key is derived. */
function checkRecord(userId: string, record: VaultKeyRecord): { uid: string; version: number } {
  if (!record || typeof record !== 'object') throw new VaultError('invalid_input');
  const uid = canonicalUuid(userId);
  if (canonicalUuid(record.userId) !== uid) throw new VaultError('unlock_failed');
  if (record.kdf !== KDF_NAME) throw new VaultError('unsupported_version');
  assertIterations(record.iterations);
  if (!(record.salt instanceof Uint8Array) || record.salt.length !== SALT_BYTES) {
    throw new VaultError('invalid_input');
  }
  if (!(record.wrapIv instanceof Uint8Array) || record.wrapIv.length !== IV_BYTES) {
    throw new VaultError('invalid_input');
  }
  if (!(record.wrappedDek instanceof Uint8Array) || record.wrappedDek.length < 1) {
    throw new VaultError('invalid_input');
  }
  const version = assertSupportedVersion(record.wrappedDek[0]);
  if (record.wrappedDek.length !== WRAPPED_DEK_BYTES) throw new VaultError('invalid_input');
  return { uid, version };
}

function keyCheckAad(version: number, uid: string): Bytes {
  return encodeAad('key-check', [Uint8Array.of(version), utf8Encode(uid)]);
}

async function makeKeyCheck(dek: CryptoKey, uid: string, version: number): Promise<Bytes> {
  const iv = randomBytes(IV_BYTES);
  try {
    const tag = await getSubtle().encrypt(
      { name: 'AES-GCM', iv, additionalData: keyCheckAad(version, uid), tagLength: 128 },
      dek,
      new Uint8Array(new ArrayBuffer(0)),
    );
    return concatBytes(iv, new Uint8Array(tag));
  } catch (e) {
    vaultFailure(e, 'crypto_failed');
  }
}

/** Throws unlock_failed unless `dek` is the data key this record was made for. */
async function verifyKeyCheck(dek: CryptoKey, record: VaultKeyRecord, uid: string, version: number): Promise<void> {
  const kc = record.wrappedDek.subarray(1 + WRAP_CT_BYTES);
  try {
    await getSubtle().decrypt(
      { name: 'AES-GCM', iv: copyBytes(kc.subarray(0, IV_BYTES)), additionalData: keyCheckAad(version, uid), tagLength: 128 },
      dek,
      copyBytes(kc.subarray(IV_BYTES)),
    );
  } catch {
    throw new VaultError('unlock_failed');
  }
}

async function sealRecord(
  kek: CryptoKey,
  dek: CryptoKey,
  uid: string,
  version: number,
  salt: Bytes,
  iterations: number,
): Promise<VaultKeyRecord> {
  const wrapIv = randomBytes(IV_BYTES);
  let wrapped: ArrayBuffer;
  try {
    wrapped = await getSubtle().wrapKey('raw', dek, kek, {
      name: 'AES-GCM',
      iv: wrapIv,
      additionalData: wrapAad(version, uid, KDF_NAME, iterations, salt),
      tagLength: 128,
    });
  } catch (e) {
    vaultFailure(e, 'crypto_failed');
  }
  const keyCheck = await makeKeyCheck(dek, uid, version);
  return {
    userId: uid,
    kdf: KDF_NAME,
    iterations,
    salt,
    wrappedDek: concatBytes(Uint8Array.of(version), new Uint8Array(wrapped), keyCheck),
    wrapIv,
  };
}

async function unwrapDek(
  kek: CryptoKey,
  record: VaultKeyRecord,
  uid: string,
  version: number,
  extractable: boolean,
): Promise<CryptoKey> {
  let dek: CryptoKey;
  try {
    dek = await getSubtle().unwrapKey(
      'raw',
      copyBytes(record.wrappedDek.subarray(1, 1 + WRAP_CT_BYTES)),
      kek,
      {
        name: 'AES-GCM',
        iv: copyBytes(record.wrapIv),
        additionalData: wrapAad(version, uid, record.kdf, record.iterations, record.salt),
        tagLength: 128,
      },
      DEK_ALGORITHM,
      extractable,
      DEK_USAGES,
    );
  } catch {
    // Wrong passphrase and tampered record are deliberately indistinguishable.
    throw new VaultError('unlock_failed');
  }
  await verifyKeyCheck(dek, record, uid, version);
  return dek;
}

/** Derives the KEK for a record and unwraps its data key. */
async function openRecord(
  userId: string,
  record: VaultKeyRecord,
  passphrase: unknown,
  extractable: boolean,
): Promise<{ uid: string; version: number; dek: CryptoKey }> {
  const { uid, version } = checkRecord(userId, record);
  const pass = normalizeExistingPassphrase(passphrase);
  const kek = await deriveKek(pass, record.salt, record.iterations);
  const dek = await unwrapDek(kek, record, uid, version, extractable);
  return { uid, version, dek };
}

function isSessionKey(key: unknown): key is CryptoKey {
  if (!key || typeof key !== 'object') return false;
  const k = key as CryptoKey;
  const alg = k.algorithm as AesKeyAlgorithm | undefined;
  return (
    k.type === 'secret' &&
    k.extractable === false &&
    alg?.name === 'AES-GCM' &&
    alg.length === 256 &&
    Array.isArray(k.usages) &&
    k.usages.length === 2 &&
    k.usages.includes('encrypt') &&
    k.usages.includes('decrypt')
  );
}

/** Module-private: only this module can construct an UnlockedVault. */
const CONSTRUCT: unique symbol = Symbol('UnlockedVault');

/**
 * An unlocked vault. The data key is a non-extractable CryptoKey held only in
 * a private field: never serialised, stored or logged. `lock()` drops it, and
 * any operation that was in flight when lock() ran fails with `locked`.
 * JavaScript cannot wipe a CryptoKey, so lock relies on the reference being
 * the only one. Obtain one from createVault, unlockVault or unlockWithExtraWrap.
 */
export class UnlockedVault {
  // Private, so in-process code cannot retarget the AAD or version header.
  readonly #userId: string;
  readonly #keyVersion: number;
  #key: CryptoKey | null;

  constructor(token: typeof CONSTRUCT, userId: string, keyVersion: number, key: CryptoKey) {
    if (token !== CONSTRUCT || !isSessionKey(key)) throw new VaultError('invalid_input');
    this.#userId = userId;
    this.#keyVersion = keyVersion;
    this.#key = key;
  }

  get userId(): string {
    return this.#userId;
  }

  get keyVersion(): number {
    return this.#keyVersion;
  }

  isLocked(): boolean {
    return this.#key === null;
  }

  lock(): void {
    this.#key = null;
  }

  #requireKey(): CryptoKey {
    if (this.#key === null) throw new VaultError('locked');
    return this.#key;
  }

  async encryptField(rowId: string, field: FieldName, plaintext: string): Promise<EncryptedField> {
    const key = this.#requireKey();
    const rid = canonicalUuid(rowId);
    const f = assertFieldName(field);
    if (typeof plaintext !== 'string') throw new VaultError('invalid_input');
    assertWellFormed(plaintext);
    const iv = randomBytes(IV_BYTES);
    const pt = utf8Encode(plaintext);
    let ct: ArrayBuffer;
    try {
      ct = await getSubtle().encrypt(
        { name: 'AES-GCM', iv, additionalData: fieldAad(this.#keyVersion, this.#userId, rid, f), tagLength: 128 },
        key,
        pt,
      );
    } catch (e) {
      vaultFailure(e, 'crypto_failed');
    } finally {
      zeroBytes(pt);
    }
    if (this.#key !== key) throw new VaultError('locked');
    return { ct: concatBytes(Uint8Array.of(this.#keyVersion), new Uint8Array(ct)), iv };
  }

  async decryptField(rowId: string, field: FieldName, enc: EncryptedField): Promise<string> {
    const key = this.#requireKey();
    const rid = canonicalUuid(rowId);
    const f = assertFieldName(field);
    if (!enc || !(enc.ct instanceof Uint8Array) || !(enc.iv instanceof Uint8Array)) {
      throw new VaultError('invalid_input');
    }
    if (enc.iv.length !== IV_BYTES || enc.ct.length < 1 + GCM_TAG_BYTES) {
      throw new VaultError('decrypt_failed');
    }
    const version = assertSupportedVersion(enc.ct[0]);
    if (version !== this.#keyVersion) throw new VaultError('unsupported_version');
    let pt: Uint8Array | null = null;
    try {
      pt = new Uint8Array(
        await getSubtle().decrypt(
          { name: 'AES-GCM', iv: copyBytes(enc.iv), additionalData: fieldAad(version, this.#userId, rid, f), tagLength: 128 },
          key,
          copyBytes(enc.ct.subarray(1)),
        ),
      );
      if (this.#key !== key) throw new VaultError('locked');
      return utf8Decode(pt);
    } catch (e) {
      vaultFailure(e, 'decrypt_failed');
    } finally {
      zeroBytes(pt);
    }
  }
}

/** Creates a new vault: a fresh random data key wrapped by the passphrase key. */
export async function createVault(
  userId: string,
  passphrase: string,
): Promise<{ record: VaultKeyRecord; vault: UnlockedVault }> {
  const uid = canonicalUuid(userId);
  const pass = normalizeNewPassphrase(passphrase);
  const salt = randomBytes(SALT_BYTES);
  const kek = await deriveKek(pass, salt, PBKDF2_ITERATIONS);
  // The DEK must be extractable for wrapKey. This handle stays local to this
  // function; the session uses a non-extractable unwrap of the sealed record.
  let exportable: CryptoKey;
  try {
    exportable = await getSubtle().generateKey(DEK_ALGORITHM, true, DEK_USAGES);
  } catch (e) {
    vaultFailure(e, 'crypto_failed');
  }
  const record = await sealRecord(kek, exportable, uid, KEY_VERSION, salt, PBKDF2_ITERATIONS);
  const sessionKey = await unwrapDek(kek, record, uid, KEY_VERSION, false);
  return { record, vault: new UnlockedVault(CONSTRUCT, uid, KEY_VERSION, sessionKey) };
}

/** Unlocks a vault with its passphrase. The session data key is non-extractable. */
export async function unlockVault(
  userId: string,
  record: VaultKeyRecord,
  passphrase: string,
): Promise<UnlockedVault> {
  const { uid, version, dek } = await openRecord(userId, record, passphrase, false);
  return new UnlockedVault(CONSTRUCT, uid, version, dek);
}

/**
 * Re-wraps the same data key under a new passphrase (new salt, new wrap IV,
 * new key-check IV), so every existing field ciphertext stays readable.
 * Returns a new record; the input record is not modified. Save it to
 * `vault_keys` to take effect. Device-wrap enrolments keep working, because
 * the data key is unchanged; delete them on the device to revoke them.
 */
export async function changePassphrase(
  userId: string,
  record: VaultKeyRecord,
  oldPassphrase: string,
  newPassphrase: string,
): Promise<VaultKeyRecord> {
  const newPass = normalizeNewPassphrase(newPassphrase);
  const { uid, version, dek } = await openRecord(userId, record, oldPassphrase, true);
  const salt = randomBytes(SALT_BYTES);
  // Never lower a stronger stored work factor.
  const iterations = Math.max(record.iterations, PBKDF2_ITERATIONS);
  const kek = await deriveKek(newPass, salt, iterations);
  const next = await sealRecord(kek, dek, uid, version, salt, iterations);
  // Prove the new record opens before handing it back.
  await unwrapDek(kek, next, uid, version, false);
  return next;
}

/**
 * Enrols the device wrap. Needs the passphrase, because the unlocked session
 * key is non-extractable. The raw data key is handed to `extra` for this
 * call only and zeroed afterwards, so app code must pass only the trusted
 * device plugin here (anyone with the passphrase can recover the key anyway).
 * Returns the opaque blob for the device to keep; it is not a Supabase column.
 */
export async function enrollExtraWrap(
  userId: string,
  record: VaultKeyRecord,
  passphrase: string,
  extra: ExtraKeyWrap,
): Promise<Bytes> {
  const { uid, version, dek } = await openRecord(userId, record, passphrase, true);
  let raw: Uint8Array | null = null;
  try {
    try {
      raw = new Uint8Array(await getSubtle().exportKey('raw', dek));
    } catch {
      throw new VaultError('crypto_failed');
    }
    const blob = await extra.wrap(raw, { userId: uid, keyVersion: version });
    if (!(blob instanceof Uint8Array) || blob.length === 0) throw new Error('empty blob');
    return copyBytes(blob);
  } catch (e) {
    vaultFailure(e, 'extra_wrap_failed');
  } finally {
    zeroBytes(raw);
  }
}

/**
 * Unlocks the vault through the device wrap, without the passphrase. The key
 * the device returns must pass this record's key check, so a stale or wrong
 * device key fails here instead of producing unreadable ciphertext later.
 */
export async function unlockWithExtraWrap(
  userId: string,
  record: VaultKeyRecord,
  blob: Uint8Array,
  extra: ExtraKeyWrap,
): Promise<UnlockedVault> {
  const { uid, version } = checkRecord(userId, record);
  if (!(blob instanceof Uint8Array)) throw new VaultError('invalid_input');
  let raw: Uint8Array | null = null;
  let copy: Bytes | null = null;
  let key: CryptoKey;
  try {
    raw = await extra.unwrap(copyBytes(blob), { userId: uid, keyVersion: version });
    if (!(raw instanceof Uint8Array) || raw.length !== DEK_BYTES) throw new Error('bad length');
    copy = copyBytes(raw);
    key = await getSubtle().importKey('raw', copy, DEK_ALGORITHM, false, DEK_USAGES);
  } catch (e) {
    vaultFailure(e, 'unlock_failed');
  } finally {
    zeroBytes(raw);
    zeroBytes(copy);
  }
  await verifyKeyCheck(key, record, uid, version);
  return new UnlockedVault(CONSTRUCT, uid, version, key);
}

export function toVaultKeysRow(record: VaultKeyRecord): VaultKeysRow {
  return {
    user_id: record.userId,
    kdf: record.kdf,
    iterations: record.iterations,
    salt: toBytea(record.salt),
    wrapped_dek: toBytea(record.wrappedDek),
    wrap_iv: toBytea(record.wrapIv),
  };
}

export function fromVaultKeysRow(row: VaultKeysRow): VaultKeyRecord {
  if (!row || typeof row !== 'object') throw new VaultError('invalid_input');
  if (row.kdf !== KDF_NAME) throw new VaultError('unsupported_version');
  return {
    userId: canonicalUuid(row.user_id),
    kdf: KDF_NAME,
    iterations: assertIterations(row.iterations),
    salt: fromBytea(row.salt),
    wrappedDek: fromBytea(row.wrapped_dek),
    wrapIv: fromBytea(row.wrap_iv),
  };
}

export function toBankLoginSecretColumns(username: EncryptedField, password: EncryptedField): BankLoginSecretColumns {
  return {
    username_ct: toBytea(username.ct),
    username_iv: toBytea(username.iv),
    password_ct: toBytea(password.ct),
    password_iv: toBytea(password.iv),
  };
}

export function fromBankLoginSecretColumns(row: BankLoginSecretColumns): {
  username: EncryptedField;
  password: EncryptedField;
} {
  if (!row || typeof row !== 'object') throw new VaultError('invalid_input');
  return {
    username: { ct: fromBytea(row.username_ct), iv: fromBytea(row.username_iv) },
    password: { ct: fromBytea(row.password_ct), iv: fromBytea(row.password_iv) },
  };
}

/** The key version in a stored ciphertext's header byte (not queryable in SQL). */
export function keyVersionOf(ct: Uint8Array): number {
  if (!(ct instanceof Uint8Array) || ct.length < 1) throw new VaultError('invalid_input');
  return ct[0];
}
