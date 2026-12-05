/**
 * vaultCredentialResolver and vaultUnlocker on their own: the real vault
 * (WebCrypto) over an in-memory Supabase stand-in with synthetic rows.
 */
import { secretRef, SecretUnavailableError } from '@/lib/refresh';
import { createVault, toBankLoginSecretColumns, VaultError, type UnlockedVault } from '@/lib/vault';
import { blockNetwork } from '@/lib/refresh/testing/network-guard';
import { fakeSupabase, type FakeSupabase } from '../testing/fake-supabase';
import { noCredentials, vaultCredentialResolver, vaultUnlocker } from '../vault-resolver';

blockNetwork();

const USER = '0f0e0d0c-0b0a-4908-8706-050403020101';
const ID = 'aaaaaaaa-3333-4333-8333-00000000000a';
const CREDS = { username: 'SYNTH-UNIT-USER-1', password: 'SYNTH-UNIT-PASS-1' };

let vault: UnlockedVault;
let unlock: () => Promise<UnlockedVault>;

beforeAll(async () => {
  const created = await createVault(USER, 'synthetic unit vault passphrase');
  vault = created.vault;
  const { unlockVault } = await import('@/lib/vault');
  unlock = () => unlockVault(USER, created.record, 'synthetic unit vault passphrase');
});

async function seeded(mode: 'auto' | 'autofill' | 'user_types' = 'auto'): Promise<FakeSupabase> {
  const sb = fakeSupabase();
  const u = await vault.encryptField(ID, 'username', CREDS.username);
  const p = await vault.encryptField(ID, 'password', CREDS.password);
  sb.tables.bank_logins.push({ id: ID, bank: 'PNB', holder_name: 'H', ...toBankLoginSecretColumns(u, p), login_mode: mode, sort_order: 0 });
  return sb;
}

const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    return e instanceof SecretUnavailableError ? e.code : e instanceof Error ? `${e.name}:${e.message}` : 'other';
  }
};

describe('vaultCredentialResolver', () => {
  it('returns each field of the asked login only', async () => {
    const r = vaultCredentialResolver((await seeded()).client, await unlock());
    expect(await r.resolve(secretRef(ID, 'username'))).toBe(CREDS.username);
    expect(await r.resolve(secretRef(ID, 'password'))).toBe(CREDS.password);
    expect(r.isLocked?.()).toBe(false);
  });

  it('reads only the asked field from the row', async () => {
    const sb = await seeded();
    const selects: string[] = [];
    const from = sb.client.from.bind(sb.client);
    (sb.client as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      const b = from(t) as unknown as { select: (c: string) => unknown };
      const sel = b.select.bind(b);
      b.select = (c: string) => (selects.push(c), sel(c));
      return b;
    };
    await vaultCredentialResolver(sb.client, await unlock()).resolve(secretRef(ID, 'password'));
    expect(selects).toEqual(['id,login_mode,password_ct,password_iv']);
  });

  it('a locked vault: vault_locked, and the row is not even read', async () => {
    const sb = await seeded();
    const v = await unlock();
    v.lock();
    let reads = 0;
    const from = sb.client.from.bind(sb.client);
    (sb.client as unknown as { from: (t: string) => unknown }).from = (t: string) => (reads++, from(t));
    expect(await code(vaultCredentialResolver(sb.client, v).resolve(secretRef(ID, 'username')))).toBe('vault_locked');
    expect(reads).toBe(0);
  });

  it('a vault locked while the row is read: vault_locked, nothing decrypted', async () => {
    const sb = await seeded();
    const v = await unlock();
    const decrypt = jest.spyOn(v, 'decryptField');
    const from = sb.client.from.bind(sb.client);
    (sb.client as unknown as { from: (t: string) => unknown }).from = (t: string) => {
      v.lock();
      return from(t);
    };
    expect(await code(vaultCredentialResolver(sb.client, v).resolve(secretRef(ID, 'password')))).toBe('vault_locked');
    expect(decrypt).not.toHaveBeenCalled();
  });

  it('a user_types row is never decrypted', async () => {
    const v = await unlock();
    const decrypt = jest.spyOn(v, 'decryptField');
    const out = await code(vaultCredentialResolver((await seeded('user_types')).client, v).resolve(secretRef(ID, 'password')));
    expect(out).not.toBe('resolved');
    expect(out).not.toContain(CREDS.password);
    expect(decrypt).not.toHaveBeenCalled();
  });

  it('no such row, a malformed row or a malformed ref: credentials_unreadable', async () => {
    const v = await unlock();
    const sb = await seeded();
    const r = vaultCredentialResolver(sb.client, v);
    expect(await code(r.resolve(secretRef('aaaaaaaa-3333-4333-8333-0000000000ff', 'password')))).toBe('credentials_unreadable');
    expect(await code(r.resolve(secretRef('not-a-uuid', 'password')))).toBe('credentials_unreadable');
    expect(await code(r.resolve({ bankLoginId: ID, field: 'password' } as never))).toBe('credentials_unreadable');
    sb.tables.bank_logins[0].password_iv = 'zz';
    expect(await code(r.resolve(secretRef(ID, 'password')))).toBe('credentials_unreadable');
  });

  it('a vault of another user (AAD bound to the user): credentials_unreadable', async () => {
    const other = await createVault('0f0e0d0c-0b0a-4908-8706-0504030201ff', 'another synthetic passphrase');
    expect(await code(vaultCredentialResolver((await seeded()).client, other.vault).resolve(secretRef(ID, 'password')))).toBe('credentials_unreadable');
  });

  it('a failed read is a plain error (host_error), never a value', async () => {
    const sb = await seeded();
    sb.failNext('bank_logins');
    const out = await code(vaultCredentialResolver(sb.client, await unlock()).resolve(secretRef(ID, 'password')));
    expect(out).toMatch(/^Error:/);
  });

  it('an aborted fill gets no value', async () => {
    const ac = new AbortController();
    ac.abort();
    const out = await code(vaultCredentialResolver((await seeded()).client, await unlock()).resolve(secretRef(ID, 'password'), ac.signal));
    expect(out).toMatch(/Abort/);
  });

  it('error messages are fixed text', () => {
    for (const c of ['vault_locked', 'credentials_unreadable'] as const) {
      const e = new SecretUnavailableError(c);
      expect(e.message).not.toMatch(/SYNTH|\\x/);
      expect(JSON.stringify(e)).not.toMatch(/SYNTH/);
    }
    expect(new VaultError('decrypt_failed').message).toBe('Encrypted field could not be decrypted.');
  });
});

describe('vaultUnlocker and noCredentials', () => {
  it('returns a resolver once the prompt unlocks, null when it is closed or the vault is already locked', async () => {
    const client = (await seeded()).client;
    expect(await vaultUnlocker(client, { requestUnlock: unlock })()).not.toBeNull();
    expect(await vaultUnlocker(client, { requestUnlock: () => Promise.reject(new Error('cancelled')) })()).toBeNull();
    const locked = await unlock();
    locked.lock();
    expect(await vaultUnlocker(client, { requestUnlock: async () => locked })()).toBeNull();
  });

  it('noCredentials decrypts nothing', async () => {
    expect(await code(noCredentials.resolve(secretRef(ID, 'password')))).toBe('vault_locked');
    expect(noCredentials.isLocked?.()).toBe(false);
  });
});
