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

describe('session keys are non-extractable on every path', () => {
  async function sessionKeyFlags(run: () => Promise<unknown>): Promise<boolean[]> {
    const unwrap = jest.spyOn(subtle, 'unwrapKey');
    const imp = jest.spyOn(subtle, 'importKey');
    await run();
    const flags: boolean[] = [];
    for (const c of unwrap.mock.calls) flags.push(c[5] as boolean);
    for (const c of imp.mock.calls) if (c[2] !== 'PBKDF2') flags.push(c[3] as boolean);
    for (const r of [...unwrap.mock.results, ...imp.mock.results]) {
      if (r.type === 'return') {
        const key = await (r.value as Promise<CryptoKey>);
        if ((key.algorithm as AesKeyAlgorithm).name === 'AES-GCM' && key.usages.includes('decrypt')) {
          expect([...key.usages].sort()).toEqual(['decrypt', 'encrypt']);
        }
      }
    }
    jest.restoreAllMocks();
    return flags;
  }

  it('createVault and unlockVault', async () => {
    expect(await sessionKeyFlags(() => createVault(USER, PASS))).toEqual([false]);
    expect(await sessionKeyFlags(() => unlockVault(USER, record, PASS))).toEqual([false]);
  });

  it('unlockWithExtraWrap', async () => {
    const device = await InMemoryExtraWrap.create();
    const blob = await enrollExtraWrap(USER, record, PASS, device);
    expect(await sessionKeyFlags(() => unlockWithExtraWrap(USER, record, blob, device))).toEqual([false]);
  });

  it('only the re-wrap and enrolment paths use a transient extractable key', async () => {
    // changePassphrase: extractable unwrap of the old record, then a non-extractable proof unwrap.
    expect(await sessionKeyFlags(() => changePassphrase(USER, record, PASS, NEW_PASS))).toEqual([true, false]);
  });
});
