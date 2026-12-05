import { canonicalUuid, encodeAad } from '../aad';
import { concatBytes, copyBytes, getSubtle, randomBytes, zeroBytes, type Bytes } from '../bytes';
import type { ExtraKeyWrap, ExtraWrapContext } from '../extra-wrap';

const IV_BYTES = 12;

/**
 * TEST DOUBLE ONLY. Stands in for the Android Keystore + biometric wrap.
 * Holds its own non-extractable AES-GCM key in memory; `denyNext()` makes
 * the next call fail as if the user declined the biometric prompt.
 * Not exported from the vault index; never use in app code.
 */
export class InMemoryExtraWrap implements ExtraKeyWrap {
  #key: CryptoKey;
  #deny = false;

  private constructor(key: CryptoKey) {
    this.#key = key;
  }

  static async create(): Promise<InMemoryExtraWrap> {
    const key = await getSubtle().generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return new InMemoryExtraWrap(key);
  }

  denyNext(): void {
    this.#deny = true;
  }

  #checkDeny(): void {
    if (this.#deny) {
      this.#deny = false;
      throw new Error('biometric declined');
    }
  }

  #aad(ctx: ExtraWrapContext): Bytes {
    return encodeAad('extra-wrap-test', [
      Uint8Array.of(ctx.keyVersion),
      new TextEncoder().encode(canonicalUuid(ctx.userId)),
    ]);
  }

  async wrap(rawDek: Uint8Array, ctx: ExtraWrapContext): Promise<Uint8Array> {
    this.#checkDeny();
    const iv = randomBytes(IV_BYTES);
    const copy = copyBytes(rawDek);
    try {
      const ct = await getSubtle().encrypt({ name: 'AES-GCM', iv, additionalData: this.#aad(ctx) }, this.#key, copy);
      return concatBytes(iv, new Uint8Array(ct));
    } finally {
      // Honour the contract: wipe every copy of the raw key this double makes.
      zeroBytes(copy);
    }
  }

  async unwrap(blob: Uint8Array, ctx: ExtraWrapContext): Promise<Uint8Array> {
    this.#checkDeny();
    const iv = copyBytes(blob.subarray(0, IV_BYTES));
    const pt = await getSubtle().decrypt(
      { name: 'AES-GCM', iv, additionalData: this.#aad(ctx) },
      this.#key,
      copyBytes(blob.subarray(IV_BYTES)),
    );
    return new Uint8Array(pt);
  }
}
