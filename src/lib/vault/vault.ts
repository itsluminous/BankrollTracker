import { assertFieldName, canonicalUuid, fieldAad, wrapAad, type FieldName } from './aad';
import {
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
import { VaultError } from './errors';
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
 * [key version byte] || AES-GCM(KEK, DEK) and carries no secret on its own.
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

/** One encrypted field: `ct` is [key version byte] || ciphertext || GCM tag. */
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

const WRAPPED_DEK_BYTES = 1 + DEK_BYTES + GCM_TAG_BYTES;
const DEK_ALGORITHM: AesKeyGenParams = { name: 'AES-GCM', length: 256 };
const DEK_USAGES: KeyUsage[] = ['encrypt', 'decrypt'];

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

async function wrapDek(
  kek: CryptoKey,
  dek: CryptoKey,
  uid: string,
  version: number,
  salt: Uint8Array,
  iterations: number,
): Promise<{ wrappedDek: Bytes; wrapIv: Bytes }> {
  const iv = randomBytes(IV_BYTES);
  const ct = await getSubtle().wrapKey('raw', dek, kek, {
    name: 'AES-GCM',
    iv,
    additionalData: wrapAad(version, uid, KDF_NAME, iterations, salt),
    tagLength: 128,
  });
  return { wrappedDek: concatBytes(Uint8Array.of(version), new Uint8Array(ct)), wrapIv: iv };
}

async function unwrapDek(
  kek: CryptoKey,
  record: VaultKeyRecord,
  uid: string,
  version: number,
  extractable: boolean,
): Promise<CryptoKey> {
  try {
    return await getSubtle().unwrapKey(
      'raw',
      copyBytes(record.wrappedDek.subarray(1)),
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

/**
 * An unlocked vault. The data key is a non-extractable CryptoKey held only in
 * this object's private field: never serialised, stored or logged. `lock()`
 * drops it; JavaScript cannot wipe a CryptoKey, so lock relies on the
 * reference being the only one.
 */
export class UnlockedVault {
  readonly userId: string;
  readonly keyVersion: number;
  #key: CryptoKey | null;

  /** @internal Use createVault, unlockVault or unlockWithExtraWrap. */
  constructor(userId: string, keyVersion: number, key: CryptoKey) {
    this.userId = userId;
    this.keyVersion = keyVersion;
    this.#key = key;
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
    const iv = randomBytes(IV_BYTES);
    const pt = utf8Encode(plaintext);
    try {
      const ct = await getSubtle().encrypt(
        { name: 'AES-GCM', iv, additionalData: fieldAad(this.keyVersion, this.userId, rid, f), tagLength: 128 },
        key,
        pt,
      );
      return { ct: concatBytes(Uint8Array.of(this.keyVersion), new Uint8Array(ct)), iv };
    } catch {
      throw new VaultError('invalid_input');
    } finally {
      zeroBytes(pt);
    }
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
    if (version !== this.keyVersion) throw new VaultError('unsupported_version');
    let pt: Uint8Array | null = null;
    try {
      pt = new Uint8Array(
        await getSubtle().decrypt(
          { name: 'AES-GCM', iv: copyBytes(enc.iv), additionalData: fieldAad(version, this.userId, rid, f), tagLength: 128 },
          key,
          copyBytes(enc.ct.subarray(1)),
        ),
      );
      return utf8Decode(pt);
    } catch {
      throw new VaultError('decrypt_failed');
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
  const subtle = getSubtle();
  const salt = randomBytes(SALT_BYTES);
  const kek = await deriveKek(pass, salt, PBKDF2_ITERATIONS);
  // The DEK must be extractable for wrapKey; this handle is dropped at the end
  // of this function and the session uses a non-extractable re-unwrap.
  const exportable = await subtle.generateKey(DEK_ALGORITHM, true, DEK_USAGES);
  const { wrappedDek, wrapIv } = await wrapDek(kek, exportable, uid, KEY_VERSION, salt, PBKDF2_ITERATIONS);
  const record: VaultKeyRecord = {
    userId: uid,
    kdf: KDF_NAME,
    iterations: PBKDF2_ITERATIONS,
    salt,
    wrappedDek,
    wrapIv,
  };
  const sessionKey = await unwrapDek(kek, record, uid, KEY_VERSION, false);
  return { record, vault: new UnlockedVault(uid, KEY_VERSION, sessionKey) };
}

/** Unlocks a vault with its passphrase. The session data key is non-extractable. */
export async function unlockVault(
  userId: string,
  record: VaultKeyRecord,
  passphrase: string,
): Promise<UnlockedVault> {
  const { uid, version, dek } = await openRecord(userId, record, passphrase, false);
  return new UnlockedVault(uid, version, dek);
}

/**
 * Re-wraps the same data key under a new passphrase (new salt, new IV), so
 * every existing field ciphertext stays readable. Returns a new record; the
 * input record is not modified. Save it to `vault_keys` to take effect.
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
  const kek = await deriveKek(newPass, salt, PBKDF2_ITERATIONS);
  const { wrappedDek, wrapIv } = await wrapDek(kek, dek, uid, version, salt, PBKDF2_ITERATIONS);
  const next: VaultKeyRecord = { userId: uid, kdf: KDF_NAME, iterations: PBKDF2_ITERATIONS, salt, wrappedDek, wrapIv };
  // Prove the new record opens before handing it back.
  await unwrapDek(kek, next, uid, version, false);
  return next;
}

/** Internal: opens a record and returns an extractable data key (extra-wrap enrolment). */
export async function openRecordExtractable(
  userId: string,
  record: VaultKeyRecord,
  passphrase: string,
): Promise<{ uid: string; version: number; dek: CryptoKey }> {
  return openRecord(userId, record, passphrase, true);
}

/** Internal: validates a record and returns its owner and key version. */
export function recordInfo(userId: string, record: VaultKeyRecord): { uid: string; version: number } {
  return checkRecord(userId, record);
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
