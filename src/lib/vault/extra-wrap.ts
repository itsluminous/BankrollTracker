import { copyBytes, getSubtle, zeroBytes, type Bytes } from './bytes';
import { VaultError } from './errors';
import { DEK_BYTES } from './kdf';
import { openRecordExtractable, recordInfo, UnlockedVault, type VaultKeyRecord } from './vault';

export interface ExtraWrapContext {
  /** Canonical lowercase user id; implementations must bind the blob to it. */
  userId: string;
  /** Key version of the data key; implementations must bind the blob to it. */
  keyVersion: number;
}

/**
 * A second wrap of the data key held by the device, e.g. an Android Keystore
 * key that needs biometric auth and never leaves the device. The Android
 * plugin implements this later; only an in-memory test double ships now.
 *
 * Contract for implementations:
 * - `wrap` receives the 32 raw data-key bytes and must not keep, log or copy
 *   them beyond the call; the caller zeroes the array afterwards.
 * - The returned blob must be authenticated and bound to `ctx`, so a blob for
 *   another user or key version fails to unwrap.
 * - `unwrap` returns a fresh array of the raw bytes; the caller imports them as
 *   a non-extractable key and then zeroes the array. It throws on refusal
 *   (biometric declined or failed) or tampering; the error text is discarded.
 */
export interface ExtraKeyWrap {
  wrap(rawDek: Uint8Array, ctx: ExtraWrapContext): Promise<Uint8Array>;
  unwrap(blob: Uint8Array, ctx: ExtraWrapContext): Promise<Uint8Array>;
}

/**
 * Enrols the device wrap. Needs the passphrase, because the unlocked session
 * key is non-extractable. Returns the opaque blob for the device to store;
 * it is not a Supabase column.
 */
export async function enrollExtraWrap(
  userId: string,
  record: VaultKeyRecord,
  passphrase: string,
  extra: ExtraKeyWrap,
): Promise<Bytes> {
  const { uid, version, dek } = await openRecordExtractable(userId, record, passphrase);
  let raw: Uint8Array | null = null;
  try {
    raw = new Uint8Array(await getSubtle().exportKey('raw', dek));
    const blob = await extra.wrap(raw, { userId: uid, keyVersion: version });
    if (!(blob instanceof Uint8Array) || blob.length === 0) throw new Error('empty blob');
    return copyBytes(blob);
  } catch (e) {
    if (e instanceof VaultError) throw e;
    throw new VaultError('extra_wrap_failed');
  } finally {
    zeroBytes(raw);
  }
}

/** Unlocks the vault through the device wrap, without the passphrase. */
export async function unlockWithExtraWrap(
  userId: string,
  record: VaultKeyRecord,
  blob: Uint8Array,
  extra: ExtraKeyWrap,
): Promise<UnlockedVault> {
  const { uid, version } = recordInfo(userId, record);
  if (!(blob instanceof Uint8Array)) throw new VaultError('invalid_input');
  let raw: Uint8Array | null = null;
  let copy: Bytes | null = null;
  try {
    raw = await extra.unwrap(copyBytes(blob), { userId: uid, keyVersion: version });
    if (!(raw instanceof Uint8Array) || raw.length !== DEK_BYTES) throw new Error('bad length');
    copy = copyBytes(raw);
    const key = await getSubtle().importKey('raw', copy, { name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    return new UnlockedVault(uid, version, key);
  } catch {
    throw new VaultError('unlock_failed');
  } finally {
    zeroBytes(raw);
    zeroBytes(copy);
  }
}
