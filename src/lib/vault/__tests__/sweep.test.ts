/** @jest-environment node */
import * as fs from 'fs';
import * as path from 'path';
import {
  VaultError,
  changePassphrase,
  createVault,
  enrollExtraWrap,
  fromBankLoginSecretColumns,
  fromBytea,
  fromVaultKeysRow,
  toBankLoginSecretColumns,
  toVaultKeysRow,
  unlockVault,
  unlockWithExtraWrap,
  type ExtraKeyWrap,
  type VaultKeyRecord,
} from '@/lib/vault';
import * as publicApi from '@/lib/vault';
import * as vaultModule from '../vault';
import { InMemoryExtraWrap } from '../testing/in-memory-extra-wrap';

jest.setTimeout(120_000);

// Synthetic secrets, chosen to be distinctive so any leak is detectable.
const USER = '11111111-1111-4111-8111-111111111111';
const OTHER_USER = '22222222-2222-4222-8222-222222222222';
const ROW = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PASS = 'SWEEP-passphrase-zq7kx';
const NEW_PASS = 'SWEEP-new-passphrase-v9w';
const WRONG_PASS = 'SWEEP-wrong-passphrase-m3';
const WEAK_PASS = 'SWEEP-weak';
const USERNAME = 'SWEEP-user-r8t';
const PASSWORD = 'SWEEP-pw-Lq2!x';

async function capture(p: Promise<unknown> | (() => unknown)): Promise<unknown> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    return e;
  }
  throw new Error('expected a throw');
}

function surfaces(e: unknown): string {
  const err = e as Error & Record<string, unknown>;
  const own = Object.getOwnPropertyNames(err).map((k) => `${k}=${String(err[k])}`);
  return [err.message, String(err.stack), String(err), JSON.stringify(err), ...own].join('\n');
}

let record: VaultKeyRecord;
let rawDekHex = '';
let rawDekB64 = '';
const errors: unknown[] = [];

beforeAll(async () => {
  const created = await createVault(USER, PASS);
  record = created.record;
  const vault = created.vault;

  // Test-only: capture the raw data key so the sweep can look for it.
  const device = await InMemoryExtraWrap.create();
  const capturing: ExtraKeyWrap = {
    wrap: async (raw, ctx) => {
      rawDekHex = Buffer.from(raw).toString('hex');
      rawDekB64 = Buffer.from(raw).toString('base64');
      return device.wrap(raw, ctx);
    },
    unwrap: (b, ctx) => device.unwrap(b, ctx),
  };
  const blob = await enrollExtraWrap(USER, record, PASS, capturing);
  const enc = await vault.encryptField(ROW, 'password', PASSWORD);
  const tampered = { ...enc, ct: new Uint8Array(enc.ct) };
  tampered.ct[3] ^= 1;

  errors.push(
    await capture(createVault(USER, WEAK_PASS)),
    await capture(unlockVault(USER, record, WRONG_PASS)),
    await capture(unlockVault(OTHER_USER, record, PASS)),
    await capture(unlockVault(USER, { ...record, iterations: 1 }, PASS)),
    await capture(changePassphrase(USER, record, PASS, WEAK_PASS)),
    await capture(changePassphrase(USER, record, WRONG_PASS, NEW_PASS)),
    await capture(vault.decryptField(ROW, 'password', tampered)),
    await capture(vault.decryptField(ROW, 'username', enc)),
    await capture(vault.encryptField('bad-id', 'username', USERNAME)),
    await capture(() => fromBytea(PASSWORD)),
    await capture(() => fromVaultKeysRow({ ...toVaultKeysRow(record), salt: PASSWORD })),
    await capture(() => fromBankLoginSecretColumns({ username_ct: USERNAME, username_iv: '\\x', password_ct: PASSWORD, password_iv: '\\x' })),
    await capture(enrollExtraWrap(USER, record, WRONG_PASS, device)),
    await capture(unlockWithExtraWrap(USER, record, blob.subarray(0, 5), device)),
  );
  device.denyNext();
  errors.push(await capture(unlockWithExtraWrap(USER, record, blob, device)));
  vault.lock();
  errors.push(await capture(vault.encryptField(ROW, 'username', USERNAME)));
  errors.push(await capture(vault.decryptField(ROW, 'password', enc)));
});

describe('secrecy sweep', () => {
  it('captured the data key and every error is a VaultError', () => {
    expect(rawDekHex).toHaveLength(64);
    expect(errors.length).toBeGreaterThanOrEqual(17);
    for (const e of errors) expect(e).toBeInstanceOf(VaultError);
  });

  it('no error exposes a passphrase, plaintext or the data key', () => {
    const secrets = [PASS, NEW_PASS, WRONG_PASS, WEAK_PASS, USERNAME, PASSWORD, rawDekHex, rawDekB64];
    for (const e of errors) {
      const text = surfaces(e);
      for (const s of secrets) expect(text).not.toContain(s);
      expect('cause' in (e as object)).toBe(false);
    }
  });

  it('stored rows hold no plaintext or key bytes', async () => {
    const { record: r, vault: v } = await createVault(USER, PASS);
    const cols = toBankLoginSecretColumns(
      await v.encryptField(ROW, 'username', USERNAME),
      await v.encryptField(ROW, 'password', PASSWORD),
    );
    const stored = JSON.stringify([toVaultKeysRow(r), cols]);
    for (const s of [PASS, USERNAME, PASSWORD, Buffer.from(USERNAME).toString('hex'), Buffer.from(PASSWORD).toString('hex')]) {
      expect(stored).not.toContain(s);
    }
  });

  // enrollExtraWrap hands the raw key to the ExtraKeyWrap it is given, so a
  // passphrase holder can recover the key (as they could with PBKDF2 anyway).
  it('exports no way to obtain a data key without the passphrase', () => {
    // The index exports exactly this runtime surface; the test double is not in it.
    expect(Object.keys(publicApi).sort()).toEqual([
      'FIELD_NAMES', 'KDF_NAME', 'KEY_VERSION', 'MIN_PASSPHRASE_CODE_POINTS', 'PBKDF2_ITERATIONS',
      'VaultError', 'changePassphrase', 'createVault', 'enrollExtraWrap', 'fromBankLoginSecretColumns',
      'fromBytea', 'fromVaultKeysRow', 'keyVersionOf', 'toBankLoginSecretColumns', 'toBytea',
      'toVaultKeysRow', 'unlockVault', 'unlockWithExtraWrap',
    ]);
    // Neither does the implementation module: every function there that opens
    // a record either returns a non-extractable session or only a wrapped blob.
    expect(Object.keys(vaultModule).sort()).toEqual([
      'UnlockedVault', 'changePassphrase', 'createVault', 'enrollExtraWrap', 'fromBankLoginSecretColumns',
      'fromVaultKeysRow', 'keyVersionOf', 'toBankLoginSecretColumns', 'toVaultKeysRow', 'unlockVault',
      'unlockWithExtraWrap',
    ]);
  });

  it('over-long passphrases and missing WebCrypto fail without leaking', async () => {
    const long = 'SWEEP-' + 'x'.repeat(2000);
    const e1 = await capture(createVault(USER, long));
    expect((e1 as VaultError).code).toBe('invalid_input');
    expect(surfaces(e1)).not.toContain('x'.repeat(40));
    const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    expect(original?.configurable).toBe(true);
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
    try {
      const e2 = await capture(createVault(USER, PASS));
      expect((e2 as VaultError).code).toBe('crypto_unavailable');
      expect(surfaces(e2)).not.toContain(PASS);
    } finally {
      Object.defineProperty(globalThis, 'crypto', original as PropertyDescriptor);
    }
    expect(globalThis.crypto.subtle).toBeDefined();
  });

  it('vault sources never log or use browser storage', () => {
    const dir = path.join(__dirname, '..');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const p = path.join(d, ent.name);
        if (ent.isDirectory()) {
          if (ent.name !== '__tests__') walk(p);
        } else if (/\.tsx?$/.test(ent.name)) files.push(p);
      }
    };
    walk(dir);
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      expect(src).not.toMatch(/\bconsole\.|localStorage|sessionStorage|indexedDB|document\.cookie/);
    }
  });
});
