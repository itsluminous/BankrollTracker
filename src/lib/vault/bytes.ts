import { VaultError } from './errors';

/** A byte array backed by a plain ArrayBuffer, as WebCrypto expects. */
export type Bytes = Uint8Array<ArrayBuffer>;

export function getSubtle(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle || typeof c.getRandomValues !== 'function') {
    throw new VaultError('crypto_unavailable');
  }
  return c.subtle;
}

export function allocBytes(length: number): Bytes {
  return new Uint8Array(new ArrayBuffer(length));
}

/** Copies any Uint8Array (or ArrayBuffer) into a fresh, unshared buffer. */
export function copyBytes(src: Uint8Array | ArrayBuffer): Bytes {
  const view = src instanceof Uint8Array ? src : new Uint8Array(src);
  const out = allocBytes(view.length);
  out.set(view);
  return out;
}

export function concatBytes(...parts: Uint8Array[]): Bytes {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = allocBytes(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export function randomBytes(length: number): Bytes {
  getSubtle();
  const out = allocBytes(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

/** Best-effort wipe; the JS engine may still hold copies elsewhere. */
export function zeroBytes(b: unknown): void {
  if (b instanceof Uint8Array) b.fill(0);
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** Rejects strings with lone UTF-16 surrogates, which UTF-8 would silently replace. */
export function assertWellFormed(s: string): void {
  if (LONE_SURROGATE.test(s)) throw new VaultError('invalid_input');
}

export function utf8Encode(s: string): Bytes {
  return copyBytes(new TextEncoder().encode(s));
}

export function utf8Decode(b: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(b);
}

export function u32be(n: number): Bytes {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) {
    throw new VaultError('invalid_input');
  }
  const out = allocBytes(4);
  new DataView(out.buffer).setUint32(0, n, false);
  return out;
}

const HEX = '0123456789abcdef';

/** Serialises bytes to Postgres/Supabase bytea hex form: '\x' + lowercase hex. */
export function toBytea(b: Uint8Array): string {
  if (!(b instanceof Uint8Array)) throw new VaultError('invalid_input');
  let s = '\\x';
  for (let i = 0; i < b.length; i++) {
    s += HEX[b[i] >> 4] + HEX[b[i] & 0x0f];
  }
  return s;
}

/** Parses Postgres/Supabase bytea hex form ('\x' + hex). Rejects anything else. */
export function fromBytea(s: unknown): Bytes {
  if (typeof s !== 'string' || !s.startsWith('\\x')) {
    throw new VaultError('invalid_input');
  }
  const hex = s.slice(2);
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) {
    throw new VaultError('invalid_input');
  }
  const out = allocBytes(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
