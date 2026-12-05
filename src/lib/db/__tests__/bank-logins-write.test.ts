import {
  bytesToBytea,
  deleteAllBankLogins,
  deleteBankAccount,
  deleteBankLogin,
  deleteVaultKey,
  getVaultKey,
  insertBankAccounts,
  insertBankLogin,
  listBankAccounts,
  listBankLogins,
  saveVaultKey,
  updateBankAccount,
  updateBankLogin,
  updateBankLoginSecrets,
  updateVaultKey,
  VaultKeyConflictError,
} from '../bank-refresh-repo';
import { FakeSupabase } from '../testing/fake-supabase';

const USER = '11111111-2222-4333-8444-555555555555';
const LOGIN_ID = 'aaaaaaaa-1111-4222-8333-444444444444';
const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill);

const newLogin = (over: Record<string, unknown> = {}) => ({
  id: LOGIN_ID,
  bank: 'PNB' as const,
  holderName: 'Synthetic Holder',
  usernameCt: bytes(20, 1),
  usernameIv: bytes(12, 2),
  passwordCt: bytes(20, 3),
  passwordIv: bytes(12, 4),
  ...over,
});

function seeded() {
  const db = new FakeSupabase(USER);
  return db;
}

describe('insertBankLogin with a client-made id', () => {
  it('sends the given id and no user_id', async () => {
    const db = seeded();
    const login = await insertBankLogin(db.client, newLogin());
    expect(login.id).toBe(LOGIN_ID);
    const payload = db.log.find((c) => c.op === 'insert')?.payload as Record<string, unknown>;
    expect(payload.id).toBe(LOGIN_ID);
    expect(payload).not.toHaveProperty('user_id');
  });

  it.each([
    ['an upper-case id', { id: LOGIN_ID.toUpperCase() }],
    ['a non-uuid id', { id: 'login-1' }],
    ['an unknown login mode', { loginMode: 'magic' }],
    ['a fractional sort order', { sortOrder: 1.5 }],
  ])('refuses %s before any call, without echoing it', async (_l, over) => {
    const db = seeded();
    const err = await insertBankLogin(db.client, newLogin(over) as never).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    for (const v of Object.values(over)) expect(String(err.message)).not.toContain(String(v));
    expect(db.log).toHaveLength(0);
  });
});

describe('updateBankLogin', () => {
  it('changes only the given plain columns', async () => {
    const db = seeded();
    await insertBankLogin(db.client, newLogin());
    const out = await updateBankLogin(db.client, LOGIN_ID, { holderName: '  Synthetic Two ', bank: 'HDFC' });
    expect(out.holderName).toBe('Synthetic Two');
    expect(out.bank).toBe('HDFC');
    const call = db.log.find((c) => c.op === 'update');
    expect(call?.payload).toEqual({ bank: 'HDFC', holder_name: 'Synthetic Two' });
    expect(call?.filters).toEqual([['id', 'eq', LOGIN_ID]]);
  });

  it('refuses an empty update, a bad bank and a bad id', async () => {
    const db = seeded();
    await expect(updateBankLogin(db.client, LOGIN_ID, {})).rejects.toThrow('nothing to update');
    await expect(updateBankLogin(db.client, LOGIN_ID, { bank: 'SBI' as never })).rejects.toThrow();
    await expect(updateBankLogin(db.client, 'x', { holderName: 'A' })).rejects.toThrow();
    expect(db.log).toHaveLength(0);
  });
});

describe('updateBankLoginSecrets', () => {
  it('replaces only the password columns for a password change', async () => {
    const db = seeded();
    await insertBankLogin(db.client, newLogin());
    await updateBankLoginSecrets(db.client, LOGIN_ID, { password: { ct: bytes(21, 9), iv: bytes(12, 8) } });
    const payload = db.log.find((c) => c.op === 'update')?.payload as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(['password_ct', 'password_iv']);
    expect(payload.password_ct).toBe(bytesToBytea(bytes(21, 9)));
    const [stored] = await listBankLogins(db.client);
    expect(stored.usernameCt).toEqual(bytes(20, 1));
    expect(stored.passwordCt).toEqual(bytes(21, 9));
  });

  it.each([
    ['nothing', {}],
    ['a short ciphertext', { password: { ct: bytes(16, 1), iv: bytes(12, 1) } }],
    ['a wrong-size IV', { username: { ct: bytes(20, 1), iv: bytes(11, 1) } }],
    ['a shared IV', { username: { ct: bytes(20, 1), iv: bytes(12, 5) }, password: { ct: bytes(20, 2), iv: bytes(12, 5) } }],
  ])('refuses %s before any call', async (_l, update) => {
    const db = seeded();
    await expect(updateBankLoginSecrets(db.client, LOGIN_ID, update as never)).rejects.toThrow();
    expect(db.log).toHaveLength(0);
  });
});

describe('bank accounts', () => {
  it('inserts, updates and deletes accounts of a login', async () => {
    const db = seeded();
    await insertBankLogin(db.client, newLogin());
    const made = await insertBankAccounts(db.client, LOGIN_ID, [
      { kind: 'savings', accountLast4: '1234', hasFds: true },
      { kind: 'current', accountLast4: '5678' },
    ]);
    expect(made.map((a) => [a.kind, a.accountLast4, a.hasFds])).toEqual([
      ['savings', '1234', true],
      ['current', '5678', false],
    ]);
    const updated = await updateBankAccount(db.client, made[1].id, { hasFds: true });
    expect(updated.hasFds).toBe(true);
    expect(await deleteBankAccount(db.client, made[0].id)).toBe(true);
    expect((await listBankAccounts(db.client)).map((a) => a.accountLast4)).toEqual(['5678']);
  });

  it('returns [] for no accounts without a call', async () => {
    const db = seeded();
    expect(await insertBankAccounts(db.client, LOGIN_ID, [])).toEqual([]);
    expect(db.log).toHaveLength(0);
  });

  it.each([
    ['three digits', [{ kind: 'savings', accountLast4: '123' }]],
    ['letters', [{ kind: 'savings', accountLast4: '12ab' }]],
    ['an unknown kind', [{ kind: 'loan', accountLast4: '1234' }]],
  ])('refuses %s without echoing the value', async (_l, accounts) => {
    const db = seeded();
    const err = await insertBankAccounts(db.client, LOGIN_ID, accounts as never).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).not.toContain(String((accounts[0] as { accountLast4: string }).accountLast4));
    expect(db.log).toHaveLength(0);
  });
});

describe('deleting logins keeps the balances', () => {
  async function withBalance() {
    const db = seeded();
    await insertBankLogin(db.client, newLogin());
    const [acc] = await insertBankAccounts(db.client, LOGIN_ID, [{ kind: 'savings', accountLast4: '1234' }]);
    db.tables.accounts.push({ id: 'bal-1', user_id: USER, bank_account_id: acc.id, balance: 1500 });
    db.tables.refresh_steps.push({ id: 'st-1', user_id: USER, bank_login_id: LOGIN_ID });
    return db;
  }

  it('deleteBankLogin cascades to accounts and steps and unlinks the balance', async () => {
    const db = await withBalance();
    expect(await deleteBankLogin(db.client, LOGIN_ID)).toBe(true);
    expect(db.tables.bank_logins).toHaveLength(0);
    expect(db.tables.bank_accounts).toHaveLength(0);
    expect(db.tables.refresh_steps).toHaveLength(0);
    expect(db.tables.accounts).toEqual([{ id: 'bal-1', user_id: USER, bank_account_id: null, balance: 1500 }]);
    expect(await deleteBankLogin(db.client, LOGIN_ID)).toBe(false);
  });

  it('deleteAllBankLogins removes every login with a filter the API accepts', async () => {
    const db = await withBalance();
    expect(await deleteAllBankLogins(db.client)).toBe(1);
    const call = db.log.find((c) => c.op === 'delete');
    expect(call?.filters).toEqual([['id', 'not.is', null]]);
    expect(db.tables.accounts[0]).toMatchObject({ bank_account_id: null, balance: 1500 });
  });
});

describe('vault key rotation and reset', () => {
  const key = { salt: bytes(16, 9), wrappedDek: bytes(77, 8), wrapIv: bytes(12, 7) };

  it('updateVaultKey swaps only while the stored key matches', async () => {
    const db = seeded();
    await saveVaultKey(db.client, key);
    const next = { salt: bytes(16, 1), wrappedDek: bytes(77, 2), wrapIv: bytes(12, 3), iterations: 600000 };
    const saved = await updateVaultKey(db.client, key.wrappedDek, next);
    expect(saved.wrappedDek).toEqual(bytes(77, 2));
    expect(saved.rotatedAt).not.toBeNull();
    const call = db.log.find((c) => c.op === 'update');
    expect(call?.filters).toEqual([['wrapped_dek', 'eq', bytesToBytea(key.wrappedDek)]]);
    // A second swap from the old key loses: another device already rotated it.
    await expect(updateVaultKey(db.client, key.wrappedDek, next)).rejects.toBeInstanceOf(VaultKeyConflictError);
  });

  it('updateVaultKey validates the new key before any call', async () => {
    const db = seeded();
    await expect(updateVaultKey(db.client, key.wrappedDek, { ...key, wrapIv: bytes(8, 1) })).rejects.toThrow();
    await expect(updateVaultKey(db.client, bytes(3, 1), key)).rejects.toThrow();
    expect(db.log).toHaveLength(0);
  });

  it('deleteVaultKey removes the key and is safe to repeat', async () => {
    const db = seeded();
    await saveVaultKey(db.client, key);
    await deleteVaultKey(db.client);
    await deleteVaultKey(db.client);
    expect(await getVaultKey(db.client)).toBeNull();
  });

  it('passes Supabase errors through', async () => {
    const db = seeded();
    db.failNext('vault_keys', 'delete', { message: 'denied', code: '42501' });
    await expect(deleteVaultKey(db.client)).rejects.toEqual({ message: 'denied', code: '42501' });
  });
});
