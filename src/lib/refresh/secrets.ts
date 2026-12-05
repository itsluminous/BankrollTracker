/**
 * Credentials never pass through the engine as plain text. The engine hands
 * the host an opaque SecretRef, and only the host resolves it, at the moment
 * it types the value into the bank page. The vault (src/lib/vault, built
 * separately) implements SecretResolver.
 */

const BRAND: unique symbol = Symbol('SecretRef');
const REDACTED = '[redacted]';

export type SecretField = 'username' | 'password';

export interface SecretRef {
  readonly [BRAND]: true;
  readonly bankLoginId: string;
  readonly field: SecretField;
  toString(): string;
  toJSON(): string;
}

export function secretRef(bankLoginId: string, field: SecretField): SecretRef {
  return Object.freeze({
    [BRAND]: true as const,
    bankLoginId,
    field,
    toString: () => REDACTED,
    toJSON: () => REDACTED,
  });
}

export function isSecretRef(value: unknown): value is SecretRef {
  return typeof value === 'object' && value !== null && (value as { [BRAND]?: unknown })[BRAND] === true;
}

/** Turns a SecretRef into the plain value. Implemented by the vault; called only by a host's fill. */
export interface SecretResolver {
  resolve(ref: SecretRef, signal?: AbortSignal): Promise<string>;
}

export { REDACTED };
