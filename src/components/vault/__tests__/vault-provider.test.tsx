import * as React from 'react';
import { act, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { createVault, KDF_NAME, enrollExtraWrap } from '@/lib/vault';
import { InMemoryExtraWrap } from '@/lib/vault/testing/in-memory-extra-wrap';
import { saveVaultKey, insertBankLogin, insertBankAccounts, getVaultKey } from '@/lib/db/bank-refresh-repo';
import { FakeSupabase, allStoredText } from '@/lib/db/testing/fake-supabase';
import { SettingsError } from '@/lib/settings/errors';
import {
  AUTO_LOCK_LONG_MS,
  AUTO_LOCK_SHORT_MS,
  VaultProvider,
  useVault,
  type DeviceUnlock,
  type VaultContextValue,
} from '../vault-provider';

jest.setTimeout(60_000);

const USER = '11111111-2222-4333-8444-555555555555';
const OTHER_USER = '99999999-2222-4333-8444-555555555555';
const PASS = 'synthetic vault passphrase one';
const NEW_PASS = 'synthetic vault passphrase two';
const LOGIN_PW = 'synthetic-login-pw-1';

let ctx: VaultContextValue;
function Probe() {
  ctx = useVault();
  return <div data-testid="status">{ctx.status}</div>;
}

async function seedVault(db: FakeSupabase, pass = PASS) {
  const { record, vault } = await createVault(USER, pass);
  await saveVaultKey(db.client, {
    iterations: record.iterations,
    salt: record.salt,
    wrappedDek: record.wrappedDek,
    wrapIv: record.wrapIv,
  });
  return { record, vault };
}

function renderWith(db: FakeSupabase, props: { userId?: string | null; deviceUnlock?: DeviceUnlock } = {}) {
  const userId = props.userId === undefined ? USER : props.userId;
  const utils = render(
    <VaultProvider client={db.client} userId={userId} deviceUnlock={props.deviceUnlock}>
      <Probe />
    </VaultProvider>,
  );
  return {
    ...utils,
    rerenderUser: (uid: string | null) =>
      utils.rerender(
        <VaultProvider client={db.client} userId={uid} deviceUnlock={props.deviceUnlock}>
          <Probe />
        </VaultProvider>,
      ),
  };
}

const status = () => screen.getByTestId('status').textContent;

describe('VaultProvider states', () => {
  it('is absent when no vault key exists and signed_out without a user', async () => {
    const db = new FakeSupabase(USER);
    renderWith(db);
    await waitFor(() => expect(status()).toBe('absent'));
    const db2 = new FakeSupabase(USER);
    renderWith(db2, { userId: null });
    expect(screen.getAllByTestId('status')[1].textContent).toBe('signed_out');
  });

  it('shows error when the key cannot be read, and reload recovers', async () => {
    const db = new FakeSupabase(USER);
    db.failNext('vault_keys', 'select');
    renderWith(db);
    await waitFor(() => expect(status()).toBe('error'));
    await expect(ctx.requestUnlock()).rejects.toMatchObject({ code: 'load_failed' });
    await act(async () => ctx.reload());
    expect(status()).toBe('absent');
  });

  it('sets up a vault, storing only the wrapped key', async () => {
    const db = new FakeSupabase(USER);
    renderWith(db);
    await waitFor(() => expect(status()).toBe('absent'));
    await act(async () => ctx.setup(PASS, PASS, LOGIN_PW, true));
    expect(status()).toBe('unlocked');
    const key = await getVaultKey(db.client);
    expect(key?.wrappedDek.length).toBe(77);
    const stored = allStoredText(db);
    expect(stored).not.toContain(PASS);
    expect(stored).not.toContain(LOGIN_PW);
    expect(ctx.getVault()?.userId).toBe(USER);
  });

  it('unlocks with the passphrase and refuses a wrong one with a fixed error', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    renderWith(db);
    await waitFor(() => expect(status()).toBe('locked'));
    const err = await ctx.unlock('wrong synthetic passphrase', true).catch((e) => e);
    expect(err).toBeInstanceOf(SettingsError);
    expect(err.code).toBe('wrong_passphrase');
    expect(err.message).not.toContain('wrong synthetic');
    await act(async () => ctx.unlock(PASS, true));
    expect(status()).toBe('unlocked');
  });

  it('lock() wipes the key, so a reference kept by a caller stops working', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    renderWith(db);
    await waitFor(() => expect(status()).toBe('locked'));
    await act(async () => ctx.unlock(PASS, true));
    const held = ctx.getVault()!;
    act(() => ctx.lock());
    expect(status()).toBe('locked');
    expect(ctx.getVault()).toBeNull();
    expect(held.isLocked()).toBe(true);
    await expect(held.encryptField('aaaaaaaa-1111-4222-8333-444444444444', 'password', 'x')).rejects.toMatchObject({
      code: 'locked',
    });
  });

  it('locks when the user signs out or changes', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    const r = renderWith(db);
    await waitFor(() => expect(status()).toBe('locked'));
    await act(async () => ctx.unlock(PASS, true));
    const held = ctx.getVault()!;
    r.rerenderUser(OTHER_USER);
    // The vault is wiped at once and the record is read again for the new user.
    expect(held.isLocked()).toBe(true);
    expect(ctx.getVault()).toBeNull();
    await waitFor(() => expect(status()).toBe('locked'));
    r.rerenderUser(null);
    await waitFor(() => expect(status()).toBe('signed_out'));
  });

  it('does not save a key when the user changes while setup derives it', async () => {
    const db = new FakeSupabase(USER);
    const r = renderWith(db);
    await waitFor(() => expect(status()).toBe('absent'));
    const setupForA = ctx.setup(PASS, PASS, LOGIN_PW, true);
    r.rerenderUser(OTHER_USER);
    await act(async () => {
      await expect(setupForA).rejects.toMatchObject({ code: 'vault_conflict' });
    });
    expect(db.tables.vault_keys).toHaveLength(0);
    expect(ctx.getVault()).toBeNull();
  });

  it('drops an unlock that finishes after the user changed', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    const r = renderWith(db);
    await waitFor(() => expect(status()).toBe('locked'));
    const unlockForA = ctx.unlock(PASS, true);
    r.rerenderUser(OTHER_USER);
    await act(async () => {
      await expect(unlockForA).rejects.toMatchObject({ code: 'vault_conflict' });
    });
    await waitFor(() => expect(status()).toBe('locked'));
    expect(ctx.getVault()).toBeNull();
  });
});

describe('the passphrase must differ from the login password (on the device)', () => {
  it.each([
    ['the same as the login password', PASS, PASS, PASS, 'same_as_login'],
    ['the same after NFC normalisation', 'caf\u00e9 synthetic vault', 'caf\u00e9 synthetic vault', 'cafe\u0301 synthetic vault', 'same_as_login'],
    ['missing the login password', PASS, PASS, '', 'login_password_required'],
    ['not matching its confirmation', PASS, PASS + 'x', LOGIN_PW, 'passphrase_mismatch'],
    ['shorter than 14 characters', 'short pass', 'short pass', LOGIN_PW, 'weak_passphrase'],
  ])('refuses a passphrase %s', async (_l, pass, confirm, login, code) => {
    const db = new FakeSupabase(USER);
    renderWith(db);
    await waitFor(() => expect(status()).toBe('absent'));
    await expect(ctx.setup(pass, confirm, login, true)).rejects.toMatchObject({ code });
    expect(db.log.filter((c) => c.op !== 'select')).toHaveLength(0);
  });

  it('treats a case difference as different, as the login does', async () => {
    const db = new FakeSupabase(USER);
    renderWith(db);
    await waitFor(() => expect(status()).toBe('absent'));
    await act(async () => ctx.setup('Synthetic Vault Pass', 'Synthetic Vault Pass', 'synthetic vault pass', true));
    expect(status()).toBe('unlocked');
  });

  it('applies on passphrase change too', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    renderWith(db);
    await waitFor(() => expect(status()).toBe('locked'));
    await expect(ctx.changePassphrase(PASS, NEW_PASS, NEW_PASS, NEW_PASS)).rejects.toMatchObject({ code: 'same_as_login' });
  });
});

describe('passphrase change', () => {
  it('re-wraps the key so existing ciphertext stays readable with the new passphrase', async () => {
    const db = new FakeSupabase(USER);
    const { vault } = await seedVault(db);
    const rowId = 'aaaaaaaa-1111-4222-8333-444444444444';
    const enc = await vault.encryptField(rowId, 'password', 'synthetic-bank-pw');
    renderWith(db);
    await waitFor(() => expect(status()).toBe('locked'));
    await act(async () => ctx.changePassphrase(PASS, NEW_PASS, NEW_PASS, LOGIN_PW));
    expect((await getVaultKey(db.client))?.rotatedAt).not.toBeNull();
    await expect(ctx.unlock(PASS, true)).rejects.toMatchObject({ code: 'wrong_passphrase' });
    await act(async () => ctx.unlock(NEW_PASS, true));
    expect(await ctx.getVault()!.decryptField(rowId, 'password', enc)).toBe('synthetic-bank-pw');
  });

  it('refuses to overwrite a rotation made on another device', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    renderWith(db);
    await waitFor(() => expect(status()).toBe('locked'));
    // Another device rotates the stored key after this one read it.
    (db.tables.vault_keys[0] as Record<string, unknown>).wrapped_dek = '\\x' + '01'.repeat(77);
    await act(async () => {
      await expect(ctx.changePassphrase(PASS, NEW_PASS, NEW_PASS, LOGIN_PW)).rejects.toMatchObject({
        code: 'vault_conflict',
      });
    });
  });
});

describe('requestUnlock', () => {
  function Requester({ onResult }: { onResult: (r: string) => void }) {
    const v = useVault();
    return (
      <button
        onClick={() =>
          v.requestUnlock().then(
            (vault) => onResult(`ok:${vault.userId}`),
            (e) => onResult(`err:${e.code}`),
          )
        }
      >
        need-vault
      </button>
    );
  }

  function renderRequester(db: FakeSupabase) {
    const results: string[] = [];
    render(
      <VaultProvider client={db.client} userId={USER}>
        <Probe />
        <Requester onResult={(r) => results.push(r)} />
      </VaultProvider>,
    );
    return results;
  }

  it('opens the unlock dialog and resolves after unlock', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    const results = renderRequester(db);
    await waitFor(() => expect(status()).toBe('locked'));
    fireEvent.click(screen.getByText('need-vault'));
    expect(await screen.findByText('vault.unlockTitle')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('vault.passphraseLabel'), { target: { value: PASS } });
    fireEvent.click(screen.getByRole('button', { name: 'vault.unlockButton' }));
    await waitFor(() => expect(results).toEqual([`ok:${USER}`]));
    expect(screen.queryByText('vault.unlockTitle')).not.toBeInTheDocument();
  });

  it('opens setup when there is no vault yet', async () => {
    const db = new FakeSupabase(USER);
    renderRequester(db);
    await waitFor(() => expect(status()).toBe('absent'));
    fireEvent.click(screen.getByText('need-vault'));
    expect(await screen.findByText('vault.setupTitle')).toBeInTheDocument();
    // No password-manager hints: a browser must not offer to store the vault
    // passphrase in place of the login password.
    const inputs = Array.from(screen.getByRole('dialog').querySelectorAll('input'));
    expect(inputs.length).toBeGreaterThanOrEqual(3);
    for (const input of inputs) expect(input.getAttribute('autocomplete')).toBe('off');
  });

  it('rejects with cancelled when the dialog is closed', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    const results = renderRequester(db);
    await waitFor(() => expect(status()).toBe('locked'));
    fireEvent.click(screen.getByText('need-vault'));
    fireEvent.click(await screen.findByRole('button', { name: 'settings.cancel' }));
    await waitFor(() => expect(results).toEqual(['err:cancelled']));
  });

  it('ignores Escape while an unlock is running, so the waiter still gets the vault', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    const results = renderRequester(db);
    await waitFor(() => expect(status()).toBe('locked'));
    fireEvent.click(screen.getByText('need-vault'));
    const dialog = await screen.findByRole('dialog');
    let running!: Promise<void>;
    act(() => {
      running = ctx.unlock(PASS, true);
    });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await act(async () => running);
    await waitFor(() => expect(results).toEqual([`ok:${USER}`]));
    expect(status()).toBe('unlocked');
  });

  it('resolves at once when already unlocked', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    renderWith(db);
    await waitFor(() => expect(status()).toBe('locked'));
    await act(async () => ctx.unlock(PASS, true));
    const v = await ctx.requestUnlock();
    expect(v).toBe(ctx.getVault());
  });
});

describe('auto-lock', () => {
  afterEach(() => jest.useRealTimers());

  async function unlockedWithFakeTimers(keep: boolean) {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    const db = new FakeSupabase(USER);
    await seedVault(db);
    renderWith(db);
    await act(async () => {
      await Promise.resolve();
    });
    await waitFor(() => expect(status()).toBe('locked'));
    await act(async () => ctx.unlock(PASS, keep));
    expect(status()).toBe('unlocked');
  }

  it('locks after 15 idle minutes when kept unlocked, and activity extends it', async () => {
    await unlockedWithFakeTimers(true);
    act(() => jest.advanceTimersByTime(AUTO_LOCK_LONG_MS - 1000));
    fireEvent.keyDown(window, { key: 'a' });
    act(() => jest.advanceTimersByTime(AUTO_LOCK_LONG_MS - 1000));
    expect(status()).toBe('unlocked');
    act(() => jest.advanceTimersByTime(2000));
    expect(status()).toBe('locked');
  });

  it('locks after 2 idle minutes and when the tab is hidden in short mode', async () => {
    await unlockedWithFakeTimers(false);
    act(() => jest.advanceTimersByTime(AUTO_LOCK_SHORT_MS + 10));
    expect(status()).toBe('locked');
    await act(async () => ctx.unlock(PASS, false));
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(status()).toBe('locked');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  });

  it('locks on return when the idle time passed while timers were frozen', async () => {
    await unlockedWithFakeTimers(true);
    // Move the clock without firing timers, as a frozen background page would.
    jest.setSystemTime(Date.now() + AUTO_LOCK_LONG_MS + 1000);
    expect(status()).toBe('unlocked');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(status()).toBe('locked');
  });

  it('a return before the idle time keeps the vault unlocked', async () => {
    await unlockedWithFakeTimers(true);
    jest.setSystemTime(Date.now() + AUTO_LOCK_LONG_MS - 60_000);
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(status()).toBe('unlocked');
  });

  it('does not lock on a hidden tab when kept unlocked', async () => {
    await unlockedWithFakeTimers(true);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(status()).toBe('unlocked');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  });
});

describe('forgotten-passphrase reset', () => {
  async function seededWithLogin() {
    const db = new FakeSupabase(USER);
    const { vault } = await seedVault(db);
    const id = 'aaaaaaaa-1111-4222-8333-444444444444';
    const u = await vault.encryptField(id, 'username', 'synthetic-user');
    const p = await vault.encryptField(id, 'password', 'synthetic-pw');
    await insertBankLogin(db.client, {
      id,
      bank: 'PNB',
      holderName: 'User3',
      usernameCt: u.ct,
      usernameIv: u.iv,
      passwordCt: p.ct,
      passwordIv: p.iv,
    });
    const [acc] = await insertBankAccounts(db.client, id, [{ kind: 'savings', accountLast4: '3456' }]);
    db.tables.accounts.push({ id: 'bal-1', user_id: USER, bank_account_id: acc.id, balance: 4200 });
    db.log.length = 0;
    return db;
  }

  it('deletes logins first, then the key, keeps balances, and offers setup', async () => {
    const db = await seededWithLogin();
    renderWith(db);
    await waitFor(() => expect(status()).toBe('locked'));
    await act(async () => ctx.resetVault());
    expect(status()).toBe('absent');
    const deletes = db.log.filter((c) => c.op === 'delete').map((c) => c.table);
    expect(deletes).toEqual(['bank_logins', 'vault_keys']);
    expect(db.tables.bank_logins).toHaveLength(0);
    expect(db.tables.vault_keys).toHaveLength(0);
    expect(db.tables.accounts).toEqual([{ id: 'bal-1', user_id: USER, bank_account_id: null, balance: 4200 }]);
  });

  it('can be retried when deleting the key fails', async () => {
    const db = await seededWithLogin();
    renderWith(db);
    await waitFor(() => expect(status()).toBe('locked'));
    db.failNext('vault_keys', 'delete');
    await act(async () => {
      await expect(ctx.resetVault()).rejects.toMatchObject({ code: 'reset_failed' });
    });
    expect(db.tables.bank_logins).toHaveLength(0);
    expect(db.tables.vault_keys).toHaveLength(1);
    await act(async () => ctx.resetVault());
    expect(db.tables.vault_keys).toHaveLength(0);
    expect(status()).toBe('absent');
  });
});

describe('device unlock seam', () => {
  function memoryDevice(extra: InMemoryExtraWrap) {
    let blob: Uint8Array | null = null;
    const device: DeviceUnlock = {
      extra,
      loadBlob: async () => blob,
      saveBlob: async (_u, b) => {
        blob = b;
      },
      clearBlob: async () => {
        blob = null;
      },
    };
    return { device, setBlob: (b: Uint8Array | null) => (blob = b), getBlob: () => blob };
  }

  it('enrols after a passphrase unlock and then unlocks without the passphrase', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    const mem = memoryDevice(await InMemoryExtraWrap.create());
    renderWith(db, { deviceUnlock: mem.device });
    await waitFor(() => expect(status()).toBe('locked'));
    await act(async () => ctx.unlock(PASS, true));
    expect(mem.getBlob()).not.toBeNull();
    act(() => ctx.lock());
    await act(async () => ctx.unlockWithDevice(true));
    expect(status()).toBe('unlocked');
    // The blob stays on the device; nothing was sent to the database.
    expect(db.log.some((c) => JSON.stringify(c.payload ?? '').includes('blob'))).toBe(false);
  });

  it('a blob from before a reset fails, and the passphrase still works', async () => {
    const db = new FakeSupabase(USER);
    const old = await seedVault(db);
    const extra = await InMemoryExtraWrap.create();
    const staleBlob = await enrollExtraWrap(USER, old.record, PASS, extra);
    // Reset and set up a new vault with a new data key.
    db.tables.vault_keys.length = 0;
    await seedVault(db, NEW_PASS);
    const mem = memoryDevice(extra);
    mem.setBlob(staleBlob);
    renderWith(db, { deviceUnlock: mem.device });
    await waitFor(() => expect(status()).toBe('locked'));
    expect(ctx.deviceEnrolled).toBe(true);
    await act(async () => {
      await expect(ctx.unlockWithDevice(true)).rejects.toMatchObject({ code: 'device_failed' });
    });
    expect(ctx.deviceEnrolled).toBe(false);
    await act(async () => ctx.unlock(NEW_PASS, true));
    expect(status()).toBe('unlocked');
    // The passphrase unlock enrolled a fresh blob, so the fingerprint works again.
    expect(mem.getBlob()).not.toBeNull();
    expect(mem.getBlob()).not.toBe(staleBlob);
    act(() => ctx.lock());
    await act(async () => ctx.unlockWithDevice(true));
    expect(status()).toBe('unlocked');
  });

  it('a declined fingerprint is a fixed device error', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    const extra = await InMemoryExtraWrap.create();
    const mem = memoryDevice(extra);
    renderWith(db, { deviceUnlock: mem.device });
    await waitFor(() => expect(status()).toBe('locked'));
    await act(async () => ctx.unlock(PASS, true));
    act(() => ctx.lock());
    extra.denyNext();
    await act(async () => {
      await expect(ctx.unlockWithDevice(true)).rejects.toMatchObject({ code: 'device_failed' });
    });
  });
});

it('uses the vault KDF name for records', () => {
  expect(KDF_NAME).toBe('pbkdf2-sha256');
});
