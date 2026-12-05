/** @jest-environment node */
import { canonicalUuid, assertFieldName, encodeAad, fieldAad, wrapAad } from '../aad';
import { concatBytes, copyBytes, fromBytea, toBytea, utf8Encode } from '../bytes';
import { VaultError, vaultErrorMessage, type VaultErrorCode } from '../errors';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const R1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function expectCode(fn: () => unknown, code: VaultErrorCode) {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(VaultError);
    expect((e as VaultError).code).toBe(code);
    return;
  }
  throw new Error('expected a VaultError');
}

const eq = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

describe('bytea serialisation', () => {
  it('round trips bytes as lowercase \\x hex', () => {
    const b = Uint8Array.of(0, 1, 15, 16, 171, 255);
    const s = toBytea(b);
    expect(s).toBe('\\x00010f10abff');
    expect(eq(fromBytea(s), b)).toBe(true);
    expect(toBytea(new Uint8Array(0))).toBe('\\x');
    expect(fromBytea('\\x').length).toBe(0);
  });

  it('accepts uppercase hex', () => {
    expect(eq(fromBytea('\\xABFF'), Uint8Array.of(0xab, 0xff))).toBe(true);
  });

  it.each([['\\xZZ'], ['\\xabc'], ['abcd'], ['0xabcd'], [''], [null], [42]])(
    'rejects malformed input %p',
    (input) => expectCode(() => fromBytea(input), 'invalid_input'),
  );

  it('copies into an unshared buffer', () => {
    const src = Uint8Array.of(1, 2, 3);
    const c = copyBytes(src);
    src[0] = 9;
    expect(c[0]).toBe(1);
  });
});

describe('associated data', () => {
  it('is deterministic', () => {
    expect(eq(fieldAad(1, U1, R1, 'username'), fieldAad(1, U1, R1, 'username'))).toBe(true);
  });

  it('changes when any single part changes', () => {
    const base = fieldAad(1, U1, R1, 'username');
    expect(eq(base, fieldAad(2, U1, R1, 'username'))).toBe(false);
    expect(eq(base, fieldAad(1, U2, R1, 'username'))).toBe(false);
    expect(eq(base, fieldAad(1, U1, U2, 'username'))).toBe(false);
    expect(eq(base, fieldAad(1, U1, R1, 'password'))).toBe(false);
    expect(eq(base, fieldAad(1, R1, U1, 'username'))).toBe(false);
  });

  it('separates field and wrap purposes', () => {
    const salt = new Uint8Array(16);
    expect(eq(wrapAad(1, U1, 'pbkdf2-sha256', 600000, salt), fieldAad(1, U1, R1, 'username'))).toBe(false);
    expect(eq(wrapAad(1, U1, 'pbkdf2-sha256', 600000, salt), wrapAad(1, U1, 'pbkdf2-sha256', 600001, salt))).toBe(false);
  });

  it('length prefixes prevent concatenation collisions', () => {
    const a = encodeAad('x', [utf8Encode('ab'), utf8Encode('c')]);
    const b = encodeAad('x', [utf8Encode('a'), utf8Encode('bc')]);
    expect(eq(a, b)).toBe(false);
    expect(eq(concatBytes(utf8Encode('ab'), utf8Encode('c')), concatBytes(utf8Encode('a'), utf8Encode('bc')))).toBe(true);
  });

  it('canonicalises UUID case so the same id always binds the same', () => {
    expect(eq(fieldAad(1, U1, R1, 'username'), fieldAad(1, U1, R1.toUpperCase(), 'username'))).toBe(true);
  });

  it.each([['not-a-uuid'], [''], [null], ['11111111-1111-4111-8111-11111111111']])(
    'rejects id %p',
    (id) => expectCode(() => canonicalUuid(id), 'invalid_input'),
  );

  it.each([['email'], ['Username'], [''], [undefined]])('rejects field name %p', (f) =>
    expectCode(() => assertFieldName(f), 'invalid_input'),
  );

  it('rejects an out-of-range version', () => {
    expectCode(() => fieldAad(256, U1, R1, 'username'), 'invalid_input');
    expectCode(() => fieldAad(-1, U1, R1, 'username'), 'invalid_input');
  });
});

describe('VaultError', () => {
  it('carries a fixed message per code and no cause', () => {
    const e = new VaultError('decrypt_failed');
    expect(e.message).toBe(vaultErrorMessage('decrypt_failed'));
    expect(e.name).toBe('VaultError');
    expect(e).toBeInstanceOf(Error);
    expect('cause' in e).toBe(false);
  });
});
