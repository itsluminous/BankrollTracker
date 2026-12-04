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
 * Use it through enrollExtraWrap and unlockWithExtraWrap.
 *
 * Contract for implementations:
 * - `wrap` receives the 32 raw data-key bytes, so only the trusted device
 *   plugin may be passed to enrollExtraWrap. It must not keep, log or
 *   persist them, and must zero any copy it makes; the caller zeroes the
 *   array it passed. Crossing a native bridge (for example Capacitor's JSON
 *   or base64 encoding) makes copies that cannot be wiped; keep that path as
 *   short as possible and never log the payload.
 * - The returned blob must be authenticated and bound to `ctx`, so a blob for
 *   another user or key version fails to unwrap.
 * - `unwrap` returns a fresh array of the raw bytes; the caller imports them as
 *   a non-extractable key, checks them against the vault record's key check,
 *   and then zeroes the array. It throws on refusal (biometric declined or
 *   failed) or tampering; the error text is discarded.
 * - A passphrase change keeps the same data key, so an enrolment keeps
 *   working after it. To revoke a device, delete its Keystore key.
 */
export interface ExtraKeyWrap {
  wrap(rawDek: Uint8Array, ctx: ExtraWrapContext): Promise<Uint8Array>;
  unwrap(blob: Uint8Array, ctx: ExtraWrapContext): Promise<Uint8Array>;
}
