/** @jest-environment node */
/**
 * These tests check the bindings directly, so they cannot pass for an
 * unrelated reason (a different key, an early version pre-check): they
 * inspect the exact associated data and key flags handed to WebCrypto.
 */
import { fieldAad, wrapAad } from '../aad';
import { InMemoryExtraWrap } from '../testing/in-memory-extra-wrap';
import {
  changePassphrase,
  createVault,
  enrollExtraWrap,
  unlockVault,
  unlockWithExtraWrap,
  type VaultKeyRecord,
} from '../vault';

jest.setTimeout(120_000);

const USER = '11111111-1111-4111-8111-111111111111';
const ROW = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PASS = 'synthetic passphrase one';
const NEW_PASS = 'synthetic passphrase two';

const subtle = globalThis.crypto.subtle;
const hex = (b: BufferSource | undefined) =>
  b === undefined ? 'undefined' : Buffer.from(b instanceof ArrayBuffer ? new Uint8Array(b) : new Uint8Array(b.buffer, b.byteOffset, b.byteLength)).toString('hex');

let record: VaultKeyRecord;

beforeAll(async () => {
  ({ record } = await createVault(USER, PASS));
});

afterEach(() => jest.restoreAllMocks());

describe('associated data actually used', () => {
  it('field encrypt and decrypt bind version, user, row and field', async () => {
    const { vault } = await createVault(USER, PASS);
    const enc = jest.spyOn(subtle, 'encrypt');
    const dec = jest.spyOn(subtle, 'decrypt');
    const field = await vault.encryptField(ROW, 'password', 'x');
    await vault.decryptField(ROW, 'password', field);
    const expected = hex(fieldAad(1, USER, ROW, 'password'));
    expect(hex((enc.mock.calls[0][0] as AesGcmParams).additionalData)).toBe(expected);
    expect(hex((dec.mock.calls[0][0] as AesGcmParams).additionalData)).toBe(expected);
  });

  it('the data-key wrap binds version, user, kdf, iterations and salt', async () => {
    const unwrap = jest.spyOn(subtle, 'unwrapKey');
    await unlockVault(USER, record, PASS);
    const params = unwrap.mock.calls[0][3] as AesGcmParams;
    expect(hex(params.additionalData)).toBe(hex(wrapAad(1, USER, 'pbkdf2-sha256', 600000, record.salt)));
  });
});

describe('extractable flags on every path', () => {
  type Log = { generate: boolean[]; unwrap: boolean[]; import: boolean[]; exports: number };

  /** Records the extractable flag of every data-key-producing WebCrypto call. */
  async function keyLog(run: () => Promise<unknown>): Promise<Log> {
    const gen = jest.spyOn(subtle, 'generateKey');
    const unwrap = jest.spyOn(subtle, 'unwrapKey');
    const imp = jest.spyOn(subtle, 'importKey');
    const exp = jest.spyOn(subtle, 'exportKey');
    try {
      await run();
      return {
        generate: gen.mock.calls.map((c) => c[1] as boolean),
        unwrap: unwrap.mock.calls.map((c) => c[5] as boolean),
        import: imp.mock.calls.filter((c) => c[2] !== 'PBKDF2').map((c) => c[3] as boolean),
        exports: exp.mock.calls.length,
      };
    } finally {
      jest.restoreAllMocks();
    }
  }

  it('createVault: one transient extractable key to wrap, a non-extractable session key', async () => {
    expect(await keyLog(() => createVault(USER, PASS))).toEqual({ generate: [true], unwrap: [false], import: [], exports: 0 });
  });

  it('unlockVault: non-extractable only', async () => {
    expect(await keyLog(() => unlockVault(USER, record, PASS))).toEqual({ generate: [], unwrap: [false], import: [], exports: 0 });
  });

  it('unlockWithExtraWrap: non-extractable only', async () => {
    const device = await InMemoryExtraWrap.create();
    const blob = await enrollExtraWrap(USER, record, PASS, device);
    expect(await keyLog(() => unlockWithExtraWrap(USER, record, blob, device))).toEqual({ generate: [], unwrap: [], import: [false], exports: 0 });
  });

  it('changePassphrase: transient extractable key to re-wrap, then a non-extractable proof', async () => {
    expect(await keyLog(() => changePassphrase(USER, record, PASS, NEW_PASS))).toEqual({ generate: [], unwrap: [true, false], import: [], exports: 0 });
  });

  it('enrollExtraWrap: transient extractable key, exported once for the device', async () => {
    const device = await InMemoryExtraWrap.create();
    const log = await keyLog(() => enrollExtraWrap(USER, record, PASS, device));
    expect(log.unwrap).toEqual([true]);
    expect(log.exports).toBe(1);
  });
});

describe('wrapped_dek layout', () => {
  it('is version (1) || key wrap (48) || key-check IV (12) || key-check tag (16)', async () => {
    const wrap = jest.spyOn(subtle, 'wrapKey');
    const enc = jest.spyOn(subtle, 'encrypt');
    const { record: r } = await createVault(USER, PASS);
    const wrapped = new Uint8Array(await (wrap.mock.results[0].value as Promise<ArrayBuffer>));
    const checkCall = enc.mock.calls.find((c) => (c[2] as ArrayBufferView).byteLength === 0)!;
    const checkTag = new Uint8Array(await (enc.mock.results[enc.mock.calls.indexOf(checkCall)].value as Promise<ArrayBuffer>));
    const checkIv = (checkCall[0] as AesGcmParams).iv as Uint8Array;
    expect(r.wrappedDek.length).toBe(77);
    expect(r.wrappedDek[0]).toBe(1);
    expect(hex(r.wrappedDek.subarray(1, 49))).toBe(hex(wrapped));
    expect(hex(r.wrappedDek.subarray(49, 61))).toBe(hex(checkIv));
    expect(hex(r.wrappedDek.subarray(61, 77))).toBe(hex(checkTag));
  });
});
