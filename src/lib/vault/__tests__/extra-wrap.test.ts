/** @jest-environment node */
import { VaultError } from '../errors';
import type { ExtraKeyWrap, ExtraWrapContext } from '../extra-wrap';
import { InMemoryExtraWrap } from '../testing/in-memory-extra-wrap';
import {
  createVault,
  enrollExtraWrap,
  fromVaultKeysRow,
  toVaultKeysRow,
  unlockWithExtraWrap,
  type UnlockedVault,
  type VaultKeyRecord,
} from '../vault';

jest.setTimeout(120_000);

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER_USER = '22222222-2222-4222-8222-222222222222';
const ROW = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PASS = 'synthetic passphrase one';
const PASSWORD = 'Synth3tic!Passw0rd';

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return e instanceof VaultError ? e.code : 'not-a-vault-error';
  }
  return undefined;
}

/** Records the arrays crossing the interface so the test can check they were wiped. */
class SpyWrap implements ExtraKeyWrap {
  wrapInputs: Uint8Array[] = [];
  unwrapOutputs: Uint8Array[] = [];
  constructor(private inner: ExtraKeyWrap) {}
  async wrap(raw: Uint8Array, ctx: ExtraWrapContext) {
    this.wrapInputs.push(raw);
    return this.inner.wrap(raw, ctx);
  }
  async unwrap(blob: Uint8Array, ctx: ExtraWrapContext) {
    const out = await this.inner.unwrap(blob, ctx);
    this.unwrapOutputs.push(out);
    return out;
  }
}

let record: VaultKeyRecord;
let vault: UnlockedVault;
let device: InMemoryExtraWrap;
let spy: SpyWrap;
let blob: Uint8Array;

beforeAll(async () => {
  ({ record, vault } = await createVault(USER, PASS));
  device = await InMemoryExtraWrap.create();
  spy = new SpyWrap(device);
  blob = await enrollExtraWrap(USER, record, PASS, spy);
});

describe('extra wrap', () => {
  it('unlocks without the passphrase and reads existing fields', async () => {
    const enc = await vault.encryptField(ROW, 'password', PASSWORD);
    const v = await unlockWithExtraWrap(USER, record, blob, spy);
    expect(await v.decryptField(ROW, 'password', enc)).toBe(PASSWORD);
    const back = await v.encryptField(ROW, 'password', PASSWORD);
    expect(await vault.decryptField(ROW, 'password', back)).toBe(PASSWORD);
  });

  it('zeroes the raw data key bytes after wrap and after import', async () => {
    expect(spy.wrapInputs.length).toBeGreaterThan(0);
    for (const raw of spy.wrapInputs) expect(raw.every((b) => b === 0)).toBe(true);
    await unlockWithExtraWrap(USER, record, blob, spy);
    expect(spy.unwrapOutputs.length).toBeGreaterThan(0);
    for (const raw of spy.unwrapOutputs) expect(raw.every((b) => b === 0)).toBe(true);
  });

  it('fails when the biometric prompt is declined', async () => {
    device.denyNext();
    expect(await codeOf(unlockWithExtraWrap(USER, record, blob, device))).toBe('unlock_failed');
    device.denyNext();
    expect(await codeOf(enrollExtraWrap(USER, record, PASS, device))).toBe('extra_wrap_failed');
  });

  it('fails on a tampered blob', async () => {
    const t = new Uint8Array(blob);
    t[t.length - 1] ^= 1;
    expect(await codeOf(unlockWithExtraWrap(USER, record, t, device))).toBe('unlock_failed');
  });

  it("fails for another user's context", async () => {
    const other = { ...fromVaultKeysRow(toVaultKeysRow(record)), userId: OTHER_USER };
    expect(await codeOf(unlockWithExtraWrap(OTHER_USER, other, blob, device))).toBe('unlock_failed');
  });

  it('fails for another key version context', async () => {
    const ctxV2: ExtraKeyWrap = {
      wrap: (raw, ctx) => device.wrap(raw, ctx),
      unwrap: (b, ctx) => device.unwrap(b, { ...ctx, keyVersion: 2 }),
    };
    expect(await codeOf(unlockWithExtraWrap(USER, record, blob, ctxV2))).toBe('unlock_failed');
  });

  it('rejects an unwrap result of the wrong length', async () => {
    const bad: ExtraKeyWrap = { wrap: async () => new Uint8Array(1), unwrap: async () => new Uint8Array(16) };
    expect(await codeOf(unlockWithExtraWrap(USER, record, blob, bad))).toBe('unlock_failed');
  });

  it('rejects a device key that is not this vault\'s data key', async () => {
    const wrongKey: ExtraKeyWrap = {
      wrap: async () => new Uint8Array(1),
      unwrap: async () => globalThis.crypto.getRandomValues(new Uint8Array(32)),
    };
    expect(await codeOf(unlockWithExtraWrap(USER, record, blob, wrongKey))).toBe('unlock_failed');
    // A real data key, but from another vault (a stale enrolment).
    const other = await createVault(USER, PASS);
    const otherBlob = await enrollExtraWrap(USER, other.record, PASS, device);
    expect(await codeOf(unlockWithExtraWrap(USER, record, otherBlob, device))).toBe('unlock_failed');
  });

  it('fails cleanly when the device returns a non-byte value', async () => {
    for (const value of [new ArrayBuffer(32), 'AAAA', null, 42]) {
      const odd: ExtraKeyWrap = { wrap: async () => new Uint8Array(1), unwrap: async () => value as never };
      const e = await unlockWithExtraWrap(USER, record, blob, odd).catch((x) => x);
      expect(e).toBeInstanceOf(VaultError);
      expect((e as VaultError).code).toBe('unlock_failed');
    }
  });

  it('the test double wipes its own copy of the raw key', async () => {
    const encSpy = jest.spyOn(globalThis.crypto.subtle, 'encrypt');
    try {
      await enrollExtraWrap(USER, record, PASS, device);
      const inputs = encSpy.mock.calls.map((c) => c[2] as Uint8Array).filter((b) => b.byteLength === 32);
      expect(inputs.length).toBe(1);
      expect(new Uint8Array(inputs[0] as Uint8Array).every((b) => b === 0)).toBe(true);
    } finally {
      encSpy.mockRestore();
    }
  });

  it('needs the right passphrase to enrol', async () => {
    expect(await codeOf(enrollExtraWrap(USER, record, PASS + 'x', device))).toBe('unlock_failed');
  });
});
