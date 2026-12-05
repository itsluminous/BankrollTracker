/** @jest-environment node */
import { fromBytea, toBytea } from '../bytes';
import { VaultError } from '../errors';
import {
  changePassphrase,
  createVault,
  fromBankLoginSecretColumns,
  fromVaultKeysRow,
  keyVersionOf,
  toBankLoginSecretColumns,
  toVaultKeysRow,
  unlockVault,
  UnlockedVault as UnlockedVaultClass,
  type EncryptedField,
  type UnlockedVault,
  type VaultKeyRecord,
} from '../vault';

jest.setTimeout(120_000);

// Synthetic test data only.
const USER = '11111111-1111-4111-8111-111111111111';
const OTHER_USER = '22222222-2222-4222-8222-222222222222';
const ROW = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_ROW = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PASS = 'synthetic passphrase one';
const NEW_PASS = 'synthetic passphrase two';
const USERNAME = 'synthetic-user-42';
const PASSWORD = 'Synth3tic!Passw0rd';

async function codeOf(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
  } catch (e) {
    return e instanceof VaultError ? e.code : `not-a-vault-error: ${(e as Error)?.name}`;
  }
  return undefined;
}

function flip(b: Uint8Array, index: number): Uint8Array {
  const out = new Uint8Array(b);
  out[index] ^= 0x01;
  return out;
}

function cloneRecord(r: VaultKeyRecord): VaultKeyRecord {
  return fromVaultKeysRow(toVaultKeysRow(r));
}

let record: VaultKeyRecord;
let vault: UnlockedVault;

beforeAll(async () => {
  ({ record, vault } = await createVault(USER, PASS));
});

describe('createVault and unlockVault', () => {
  it('produces a vault_keys row in the section 5 shape', () => {
    const row = toVaultKeysRow(record);
    expect(Object.keys(row).sort()).toEqual(['iterations', 'kdf', 'salt', 'user_id', 'wrap_iv', 'wrapped_dek']);
    expect(row.user_id).toBe(USER);
    expect(row.kdf).toBe('pbkdf2-sha256');
    expect(row.iterations).toBe(600000);
    expect(row.salt).toMatch(/^\\x[0-9a-f]{32}$/);
    expect(row.wrap_iv).toMatch(/^\\x[0-9a-f]{24}$/);
    expect(fromBytea(row.wrapped_dek)[0]).toBe(1);
    // version (1) + wrapped key and tag (48) + key-check IV and tag (28)
    expect(fromBytea(row.wrapped_dek).length).toBe(77);
  });

  it('round trips through the serialised row', async () => {
    const field = await vault.encryptField(ROW, 'password', PASSWORD);
    const reopened = await unlockVault(USER, fromVaultKeysRow(toVaultKeysRow(record)), PASS);
    expect(await reopened.decryptField(ROW, 'password', field)).toBe(PASSWORD);
  });

  it('uses a fresh salt per vault', async () => {
    const other = await createVault(USER, PASS);
    expect(toBytea(other.record.salt)).not.toBe(toBytea(record.salt));
  });

  it('rejects a weak passphrase on create', async () => {
    expect(await codeOf(createVault(USER, 'short pass'))).toBe('weak_passphrase');
  });

  it('fails with the wrong passphrase', async () => {
    expect(await codeOf(unlockVault(USER, record, PASS + '!'))).toBe('unlock_failed');
  });

  it.each([
    ['wrappedDek ciphertext', 'wrappedDek', 5],
    ['wrappedDek tag', 'wrappedDek', 48],
    ['key-check IV', 'wrappedDek', 50],
    ['key-check tag', 'wrappedDek', 76],
    ['wrapIv', 'wrapIv', 0],
    ['salt', 'salt', 3],
  ] as const)('fails when one bit of the %s is flipped', async (_label, key, index) => {
    const tampered = { ...cloneRecord(record), [key]: flip(record[key], index) };
    expect(await codeOf(unlockVault(USER, tampered as VaultKeyRecord, PASS))).toBe('unlock_failed');
  });

  it('fails for another user, even with the record relabelled', async () => {
    expect(await codeOf(unlockVault(OTHER_USER, record, PASS))).toBe('unlock_failed');
    const relabelled = { ...cloneRecord(record), userId: OTHER_USER };
    expect(await codeOf(unlockVault(OTHER_USER, relabelled, PASS))).toBe('unlock_failed');
  });

  it('refuses a weakened iteration count, an unknown kdf or version', async () => {
    expect(await codeOf(unlockVault(USER, { ...cloneRecord(record), iterations: 599999 }, PASS))).toBe('unsupported_version');
    expect(await codeOf(unlockVault(USER, { ...cloneRecord(record), kdf: 'scrypt' } as unknown as VaultKeyRecord, PASS))).toBe('unsupported_version');
    const v2 = cloneRecord(record);
    v2.wrappedDek[0] = 2;
    expect(await codeOf(unlockVault(USER, v2, PASS))).toBe('unsupported_version');
    expect(() => fromVaultKeysRow({ ...toVaultKeysRow(record), iterations: 1000 })).toThrow(VaultError);
  });

  it('keeps the key and identity off the object surface and read-only', async () => {
    const v = await unlockVault(USER, record, PASS);
    expect(Object.keys(v)).toEqual([]);
    expect(JSON.stringify(v)).toBe('{}');
    expect(v.userId).toBe(USER);
    expect(v.keyVersion).toBe(1);
    const writable = v as unknown as { userId: string; keyVersion: number };
    expect(() => { writable.userId = OTHER_USER; }).toThrow(TypeError);
    expect(() => { writable.keyVersion = 2; }).toThrow(TypeError);
    expect(v.userId).toBe(USER);
    const enc = await v.encryptField(ROW, 'username', USERNAME);
    expect(await vault.decryptField(ROW, 'username', enc)).toBe(USERNAME);
  });

  it('cannot be constructed from outside the module', async () => {
    const key = await globalThis.crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const Ctor = UnlockedVaultClass as unknown as new (...a: unknown[]) => unknown;
    expect(() => new Ctor(Symbol('UnlockedVault'), USER, 1, key)).toThrow(VaultError);
  });

  it('accepts ids in any case, as Supabase may return them', async () => {
    const v = await unlockVault(USER.toUpperCase(), { ...cloneRecord(record), userId: USER.toUpperCase() }, PASS);
    const enc = await v.encryptField(ROW.toUpperCase(), 'username', USERNAME);
    expect(await vault.decryptField(ROW, 'username', enc)).toBe(USERNAME);
  });

  it('never repeats the wrap IV or salt across creates and changes', async () => {
    const ivs = new Set<string>([toBytea(record.wrapIv)]);
    const salts = new Set<string>([toBytea(record.salt)]);
    let r = record;
    for (let i = 0; i < 3; i++) {
      const c = await createVault(USER, PASS);
      ivs.add(toBytea(c.record.wrapIv));
      salts.add(toBytea(c.record.salt));
      r = await changePassphrase(USER, r, i === 0 ? PASS : NEW_PASS, NEW_PASS);
      ivs.add(toBytea(r.wrapIv));
      salts.add(toBytea(r.salt));
    }
    expect(ivs.size).toBe(7);
    expect(salts.size).toBe(7);
  });
});

describe('field encryption', () => {
  it.each([[USERNAME], [PASSWORD], [''], ['\u0928\u092e\u0938\u094d\u0924\u0947 \u{1F510}']])(
    'round trips %p',
    async (text) => {
      const enc = await vault.encryptField(ROW, 'username', text);
      expect(await vault.decryptField(ROW, 'username', enc)).toBe(text);
    },
  );

  it('writes the version header and a 12-byte IV', async () => {
    const enc = await vault.encryptField(ROW, 'password', PASSWORD);
    expect(keyVersionOf(enc.ct)).toBe(1);
    expect(enc.iv.length).toBe(12);
    expect(enc.ct.length).toBe(1 + new TextEncoder().encode(PASSWORD).length + 16);
  });

  it('round trips through bank_logins columns', async () => {
    const cols = toBankLoginSecretColumns(
      await vault.encryptField(ROW, 'username', USERNAME),
      await vault.encryptField(ROW, 'password', PASSWORD),
    );
    expect(Object.keys(cols).sort()).toEqual(['password_ct', 'password_iv', 'username_ct', 'username_iv']);
    expect(JSON.stringify(cols)).not.toContain(USERNAME);
    expect(JSON.stringify(cols)).not.toContain(PASSWORD);
    const back = fromBankLoginSecretColumns(cols);
    expect(await vault.decryptField(ROW, 'username', back.username)).toBe(USERNAME);
    expect(await vault.decryptField(ROW, 'password', back.password)).toBe(PASSWORD);
  });

  describe('tampering', () => {
    let enc: EncryptedField;
    beforeAll(async () => {
      enc = await vault.encryptField(ROW, 'password', PASSWORD);
    });

    it('fails on a flipped ciphertext byte', async () => {
      expect(await codeOf(vault.decryptField(ROW, 'password', { ...enc, ct: flip(enc.ct, 2) }))).toBe('decrypt_failed');
    });

    it('fails on a flipped tag byte', async () => {
      expect(await codeOf(vault.decryptField(ROW, 'password', { ...enc, ct: flip(enc.ct, enc.ct.length - 1) }))).toBe('decrypt_failed');
    });

    it('fails on a flipped IV byte', async () => {
      expect(await codeOf(vault.decryptField(ROW, 'password', { ...enc, iv: flip(enc.iv, 11) }))).toBe('decrypt_failed');
    });

    it('fails on a changed version byte', async () => {
      const ct = new Uint8Array(enc.ct);
      ct[0] = 2;
      expect(await codeOf(vault.decryptField(ROW, 'password', { ...enc, ct }))).toBe('unsupported_version');
      ct[0] = 0;
      expect(await codeOf(vault.decryptField(ROW, 'password', { ...enc, ct }))).toBe('unsupported_version');
    });

    it('fails on truncated input', async () => {
      expect(await codeOf(vault.decryptField(ROW, 'password', { ct: enc.ct.subarray(0, 10), iv: enc.iv }))).toBe('decrypt_failed');
      expect(await codeOf(vault.decryptField(ROW, 'password', { ct: enc.ct, iv: enc.iv.subarray(0, 8) }))).toBe('decrypt_failed');
    });
  });

  describe('ciphertext cannot be moved', () => {
    it('to another row', async () => {
      const enc = await vault.encryptField(ROW, 'password', PASSWORD);
      expect(await codeOf(vault.decryptField(OTHER_ROW, 'password', enc))).toBe('decrypt_failed');
    });

    it('to another field', async () => {
      const enc = await vault.encryptField(ROW, 'password', PASSWORD);
      expect(await codeOf(vault.decryptField(ROW, 'username', enc))).toBe('decrypt_failed');
    });

    // Fails because the other vault has its own data key. The AAD's user
    // binding itself is proven by binding.test.ts (exact AAD handed to
    // WebCrypto) together with encoding.test.ts (the AAD changes per user).
    it("to another user's vault (different data key)", async () => {
      const enc = await vault.encryptField(ROW, 'password', PASSWORD);
      const other = await createVault(OTHER_USER, PASS);
      expect(await codeOf(other.vault.decryptField(ROW, 'password', enc))).toBe('decrypt_failed');
    });
  });

  it('never repeats an IV across 10,000 encryptions', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 10_000; i++) {
      const { iv } = await vault.encryptField(ROW, 'username', 'x');
      expect(iv.length).toBe(12);
      seen.add(toBytea(iv));
    }
    expect(seen.size).toBe(10_000);
  });

  it('rejects malformed arguments', async () => {
    expect(await codeOf(vault.encryptField('not-a-uuid', 'username', 'x'))).toBe('invalid_input');
    expect(await codeOf(vault.encryptField(ROW, 'email' as never, 'x'))).toBe('invalid_input');
    expect(await codeOf(vault.encryptField(ROW, 'username', 42 as never))).toBe('invalid_input');
    expect(await codeOf(vault.decryptField(ROW, 'username', {} as never))).toBe('invalid_input');
  });

  // A lone surrogate would be silently changed to U+FFFD by UTF-8.
  it.each([['a\uD800'], ['\uDC00x'], ['\uDC00\uDC00'], ['\uD800\uD800\uDC00'], ['x\uDBFF']])(
    'rejects ill-formed text %j',
    async (bad) => {
      expect(await codeOf(vault.encryptField(ROW, 'username', bad))).toBe('invalid_input');
      expect(await codeOf(createVault(USER, `synthetic-pass-${bad}-long`))).toBe('invalid_input');
    },
  );

  it('accepts a well-formed surrogate pair', async () => {
    const enc = await vault.encryptField(ROW, 'username', '\uD83D\uDD10');
    expect(await vault.decryptField(ROW, 'username', enc)).toBe('\u{1F510}');
  });
});

describe('lock', () => {
  it('makes every operation throw locked', async () => {
    const v = await unlockVault(USER, record, PASS);
    const enc = await v.encryptField(ROW, 'username', USERNAME);
    expect(v.isLocked()).toBe(false);
    v.lock();
    expect(v.isLocked()).toBe(true);
    expect(await codeOf(v.encryptField(ROW, 'username', USERNAME))).toBe('locked');
    expect(await codeOf(v.decryptField(ROW, 'username', enc))).toBe('locked');
    v.lock(); // idempotent
    expect(v.isLocked()).toBe(true);
  });

  it('fails operations that were in flight when lock() ran', async () => {
    const v = await unlockVault(USER, record, PASS);
    const enc = await v.encryptField(ROW, 'password', PASSWORD);
    const pendingDecrypt = v.decryptField(ROW, 'password', enc);
    const pendingEncrypt = v.encryptField(ROW, 'password', PASSWORD);
    v.lock();
    // Observe both now: awaiting one first leaves the other's rejection
    // unobserved, and Jest fails the test if it settles in that window.
    const [decryptCode, encryptCode] = await Promise.all([codeOf(pendingDecrypt), codeOf(pendingEncrypt)]);
    expect(decryptCode).toBe('locked');
    expect(encryptCode).toBe('locked');
  });
});

describe('changePassphrase', () => {
  let original: VaultKeyRecord;
  let usernameField: EncryptedField;
  let passwordField: EncryptedField;
  let changed: VaultKeyRecord;

  beforeAll(async () => {
    original = cloneRecord(record);
    usernameField = await vault.encryptField(ROW, 'username', USERNAME);
    passwordField = await vault.encryptField(ROW, 'password', PASSWORD);
    changed = await changePassphrase(USER, original, PASS, NEW_PASS);
  });

  it('keeps existing fields readable under the new passphrase', async () => {
    const v = await unlockVault(USER, changed, NEW_PASS);
    expect(await v.decryptField(ROW, 'username', usernameField)).toBe(USERNAME);
    expect(await v.decryptField(ROW, 'password', passwordField)).toBe(PASSWORD);
  });

  it('stops the old passphrase opening the new record', async () => {
    expect(await codeOf(unlockVault(USER, changed, PASS))).toBe('unlock_failed');
  });

  it('changes salt, wrapped key and IV but keeps the version and parameters', () => {
    expect(toBytea(changed.salt)).not.toBe(toBytea(original.salt));
    expect(toBytea(changed.wrapIv)).not.toBe(toBytea(original.wrapIv));
    expect(toBytea(changed.wrappedDek)).not.toBe(toBytea(original.wrappedDek));
    expect(changed.wrappedDek[0]).toBe(original.wrappedDek[0]);
    expect(changed.iterations).toBe(600000);
    expect(changed.kdf).toBe('pbkdf2-sha256');
  });

  it('does not modify the input record', () => {
    expect(toVaultKeysRow(original)).toEqual(toVaultKeysRow(record));
  });

  it('rejects a weak new passphrase and leaves the record unchanged', async () => {
    const before = toVaultKeysRow(original);
    expect(await codeOf(changePassphrase(USER, original, PASS, 'too short'))).toBe('weak_passphrase');
    expect(toVaultKeysRow(original)).toEqual(before);
  });

  it('round trips the new record through the vault_keys row', async () => {
    const v = await unlockVault(USER, fromVaultKeysRow(toVaultKeysRow(changed)), NEW_PASS);
    expect(await v.decryptField(ROW, 'password', passwordField)).toBe(PASSWORD);
  });

  it('never lowers a stronger stored iteration count', async () => {
    let createStrong: typeof createVault = createVault;
    jest.isolateModules(() => {
      jest.doMock('../kdf', () => ({ ...jest.requireActual('../kdf'), PBKDF2_ITERATIONS: 700000 }));
      createStrong = require('../vault').createVault;
    });
    const strong = (await createStrong(USER, PASS)).record;
    expect(strong.iterations).toBe(700000);
    const next = await changePassphrase(USER, strong, PASS, NEW_PASS);
    expect(next.iterations).toBe(700000);
    await expect(unlockVault(USER, next, NEW_PASS)).resolves.toBeDefined();
  });

  it('refuses a weakened input record before re-wrapping', async () => {
    expect(await codeOf(changePassphrase(USER, { ...cloneRecord(original), iterations: 1000 }, PASS, NEW_PASS))).toBe('unsupported_version');
  });

  it('rejects a wrong old passphrase and leaves the record unchanged', async () => {
    const before = toVaultKeysRow(original);
    expect(await codeOf(changePassphrase(USER, original, 'wrong old passphrase', NEW_PASS))).toBe('unlock_failed');
    expect(toVaultKeysRow(original)).toEqual(before);
  });
});
