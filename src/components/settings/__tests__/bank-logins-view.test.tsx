import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createVault, type UnlockedVault } from '@/lib/vault';
import { insertBankAccounts, insertBankLogin, listBankLogins, saveVaultKey } from '@/lib/db/bank-refresh-repo';
import { FakeSupabase, allStoredText } from '@/lib/db/testing/fake-supabase';
import { VaultProvider, useVault } from '@/components/vault/vault-provider';
import { VaultCard } from '@/components/vault/vault-card';
import { BankLoginsView } from '../bank-logins-view';
import { maskUsername, useBankLogins } from '../use-bank-logins';
import { LoginPolicyContext } from '../login-mode-control';
import type { LoginPolicySource, LoginPolicyView } from '@/lib/settings/login-mode';

jest.setTimeout(60_000);
jest.mock('next/link', () => {
  const Link = ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  );
  return { __esModule: true, default: Link };
});

const USER = '11111111-2222-4333-8444-555555555555';
const PASS = 'synthetic vault passphrase one';
const HDFC_ID = 'aaaaaaaa-1111-4222-8333-000000000001';
const PNB_ID = 'aaaaaaaa-1111-4222-8333-000000000003';
const HDFC_USER = 'demo-hdfc-4821';
const PNB_USER = 'demo-pnb-0310';
const OLD_PNB_PW = 'synthetic-old-pnb-pw';
const NEW_PNB_PW = 'synthetic-new-pnb-pw';

async function addLogin(db: FakeSupabase, vault: UnlockedVault, id: string, bank: 'HDFC' | 'PNB', holder: string, user: string, pw: string) {
  const u = await vault.encryptField(id, 'username', user);
  const p = await vault.encryptField(id, 'password', pw);
  await insertBankLogin(db.client, { id, bank, holderName: holder, usernameCt: u.ct, usernameIv: u.iv, passwordCt: p.ct, passwordIv: p.iv });
}

async function seeded() {
  const db = new FakeSupabase(USER);
  const { record, vault } = await createVault(USER, PASS);
  await saveVaultKey(db.client, { iterations: record.iterations, salt: record.salt, wrappedDek: record.wrappedDek, wrapIv: record.wrapIv });
  await addLogin(db, vault, HDFC_ID, 'HDFC', 'User1', HDFC_USER, 'synthetic-hdfc-pw');
  await addLogin(db, vault, PNB_ID, 'PNB', 'User3', PNB_USER, OLD_PNB_PW);
  await insertBankAccounts(db.client, HDFC_ID, [
    { kind: 'savings', accountLast4: '1234', hasFds: true },
    { kind: 'current', accountLast4: '5678' },
  ]);
  const [pnbAcc] = await insertBankAccounts(db.client, PNB_ID, [{ kind: 'savings', accountLast4: '3456', hasFds: true }]);
  db.tables.accounts.push({ id: 'bal-pnb', user_id: USER, bank_account_id: pnbAcc.id, balance: 4200 });
  db.log.length = 0;
  return { db, vault };
}

let vaultApi: ReturnType<typeof useVault>;
function Grab() {
  vaultApi = useVault();
  return null;
}

/**
 * The Bank logins page and the Vault card side by side, as they were on one Settings screen: the
 * vault reset (on the Vault page now) must still clear the login list the Bank logins page shows.
 */
function renderLoginsAndVault(db: FakeSupabase) {
  return render(
    <VaultProvider client={db.client} userId={USER}>
      <Grab />
      <BankLoginsView />
      <VaultCard />
    </VaultProvider>,
  );
}

function renderSettings(db: FakeSupabase) {
  return render(
    <VaultProvider client={db.client} userId={USER}>
      <Grab />
      <BankLoginsView />
    </VaultProvider>,
  );
}

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function unlockViaDialog() {
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('vault.passphraseLabel'), { target: { value: PASS } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'vault.unlockButton' }));
  await waitFor(() => expect(vaultApi.status).toBe('unlocked'));
}

describe('Settings list', () => {
  it('shows one card per login with accounts; usernames only once unlocked', async () => {
    const { db } = await seeded();
    renderSettings(db);
    const pnb = await screen.findByTestId(`login-card-${PNB_ID}`);
    expect(screen.getByTestId(`login-card-${HDFC_ID}`)).toBeInTheDocument();
    expect(pnb.textContent).toContain('User3');
    expect(pnb.textContent).toContain('3456');
    expect(pnb.textContent).toContain('settings.usernameLocked');
    expect(document.body.textContent).not.toContain('0310');
    // Each card carries its bank's bundled logo.
    expect(within(pnb).getByRole('img', { name: 'PNB' })).toHaveAttribute('src', '/bank-logos/pnb.svg');
    expect(within(screen.getByTestId(`login-card-${HDFC_ID}`)).getByRole('img', { name: 'HDFC' })).toHaveAttribute('src', '/bank-logos/hdfc.svg');

    await act(async () => vaultApi.unlock(PASS, true));
    await waitFor(() => expect(pnb.textContent).toContain('settings.usernameMasked'));
    // Masked: only the last 4 characters, never the whole username.
    expect(document.body.textContent).not.toContain(PNB_USER);

    act(() => vaultApi.lock());
    await waitFor(() => expect(pnb.textContent).toContain('settings.usernameLocked'));
  });

  it('masks usernames to bullets and the last 4 characters', () => {
    expect(maskUsername('demo-pnb-0310')).toBe('\u2022\u2022\u2022\u20220310');
    expect(maskUsername('ab')).toBe('\u2022\u2022\u2022\u2022ab');
  });

  it('shows an empty state and a fixed load error with retry', async () => {
    const db = new FakeSupabase(USER);
    db.failNext('bank_logins', 'select', { message: 'relation detail leaked', code: '42P01' });
    renderSettings(db);
    expect(await screen.findByText('settings.errors.load_failed')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('relation detail');
    fireEvent.click(screen.getByRole('button', { name: 'settings.retry' }));
    expect(await screen.findByText('settings.empty')).toBeInTheDocument();
  });
});

describe('delete a login', () => {
  it('confirms, deletes the login and its accounts, and keeps the balance unlinked', async () => {
    const { db } = await seeded();
    renderSettings(db);
    const card = await screen.findByTestId(`login-card-${PNB_ID}`);
    fireEvent.click(within(card).getByRole('button', { name: 'settings.deleteNamed' }));
    const alert = await screen.findByRole('alertdialog');
    expect(alert.textContent).toContain('settings.deleteBody');
    fireEvent.click(within(alert).getByRole('button', { name: 'settings.deleteConfirm' }));
    await waitFor(() => expect(screen.queryByTestId(`login-card-${PNB_ID}`)).not.toBeInTheDocument());
    expect(db.tables.bank_logins.map((r) => r.id)).toEqual([HDFC_ID]);
    expect(db.tables.bank_accounts.every((r) => r.bank_login_id === HDFC_ID)).toBe(true);
    expect(db.tables.accounts).toEqual([{ id: 'bal-pnb', user_id: USER, bank_account_id: null, balance: 4200 }]);
  });

  it('shows a fixed error when the delete fails and keeps the card', async () => {
    const { db } = await seeded();
    renderSettings(db);
    const card = await screen.findByTestId(`login-card-${PNB_ID}`);
    db.failNext('bank_logins', 'delete', { message: 'violates foreign key detail', code: '23503' });
    fireEvent.click(within(card).getByRole('button', { name: 'settings.deleteNamed' }));
    const alert = await screen.findByRole('alertdialog');
    fireEvent.click(within(alert).getByRole('button', { name: 'settings.deleteConfirm' }));
    expect(await within(alert).findByText('settings.errors.delete_failed')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('foreign key detail');
    expect(screen.getByTestId(`login-card-${PNB_ID}`)).toBeInTheDocument();
  });
});

describe('change password (the PNB case)', () => {
  it('unlocks on demand, replaces only the password ciphertext, and the new password decrypts', async () => {
    const { db } = await seeded();
    renderSettings(db);
    const card = await screen.findByTestId(`login-card-${PNB_ID}`);
    const before = (await listBankLogins(db.client)).find((l) => l.id === PNB_ID)!;
    fireEvent.click(within(card).getByRole('button', { name: 'settings.changePassword' }));
    let dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('settings.form.newPassword'), { target: { value: NEW_PNB_PW } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.passwordSave' }));
    // The vault is locked, so the unlock dialog opens on top and the save waits for it.
    await waitFor(() => expect(screen.getAllByRole('dialog').some((d) => d.textContent?.includes('vault.unlockTitle'))).toBe(true));
    dialog = screen.getAllByRole('dialog').find((d) => d.textContent?.includes('vault.unlockTitle'))!;
    fireEvent.change(within(dialog).getByLabelText('vault.passphraseLabel'), { target: { value: PASS } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'vault.unlockButton' }));
    await waitFor(() => expect(db.log.some((c) => c.op === 'update' && c.table === 'bank_logins')).toBe(true));
    await waitFor(() => expect(screen.queryByText('settings.passwordBody')).not.toBeInTheDocument());

    const update = db.log.find((c) => c.op === 'update' && c.table === 'bank_logins')!;
    expect(Object.keys(update.payload as object).sort()).toEqual(['password_ct', 'password_iv']);
    expect(update.filters).toEqual([['id', 'eq', PNB_ID]]);
    const after = (await listBankLogins(db.client)).find((l) => l.id === PNB_ID)!;
    expect(after.usernameCt).toEqual(before.usernameCt);
    const v = vaultApi.getVault()!;
    expect(await v.decryptField(PNB_ID, 'password', { ct: after.passwordCt, iv: after.passwordIv })).toBe(NEW_PNB_PW);
    expect(allStoredText(db)).not.toContain(NEW_PNB_PW);
  });

  it('cancelling the unlock leaves the password unchanged and shows no error', async () => {
    const { db } = await seeded();
    renderSettings(db);
    const card = await screen.findByTestId(`login-card-${PNB_ID}`);
    fireEvent.click(within(card).getByRole('button', { name: 'settings.changePassword' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('settings.form.newPassword'), { target: { value: NEW_PNB_PW } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.passwordSave' }));
    const unlock = await waitFor(() => {
      const d = screen.getAllByRole('dialog').find((x) => x.textContent?.includes('vault.unlockTitle'));
      expect(d).toBeTruthy();
      return d!;
    });
    fireEvent.click(within(unlock).getByRole('button', { name: 'settings.cancel' }));
    await waitFor(() => expect(screen.queryByText('vault.unlockTitle')).not.toBeInTheDocument());
    expect(db.log.some((c) => c.op === 'update')).toBe(false);
    expect(screen.queryByText(/settings\.errors\./)).not.toBeInTheDocument();
  });
});

describe('add a login', () => {
  it('encrypts with a client-made id, stores only ciphertext, and adds its accounts', async () => {
    const { db } = await seeded();
    renderSettings(db);
    await screen.findByTestId(`login-card-${PNB_ID}`);
    await act(async () => vaultApi.unlock(PASS, true));
    fireEvent.click(screen.getByRole('button', { name: 'settings.addLogin' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('settings.form.holder'), { target: { value: 'User4' } });
    fireEvent.change(within(dialog).getByLabelText('settings.form.username'), { target: { value: 'demo-new-7777' } });
    fireEvent.change(within(dialog).getByLabelText('settings.form.password'), { target: { value: 'synthetic-new-login-pw' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.form.addAccount' }));
    fireEvent.change(within(dialog).getByLabelText('settings.form.last4'), { target: { value: '9012' } });
    fireEvent.click(within(dialog).getByRole('switch', { name: 'settings.form.fds' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.save' }));
    await waitFor(() => expect(db.tables.bank_logins).toHaveLength(3));
    const row = db.tables.bank_logins.find((r) => r.holder_name === 'User4')!;
    expect(row.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(row.bank).toBe('PNB');
    const insert = db.log.find((c) => c.op === 'insert' && c.table === 'bank_logins')!;
    expect((insert.payload as Record<string, unknown>).id).toBe(row.id);
    expect(db.tables.bank_accounts.filter((a) => a.bank_login_id === row.id)).toMatchObject([
      { kind: 'savings', account_last4: '9012', has_fds: true },
    ]);
    const stored = allStoredText(db);
    expect(stored).not.toContain('demo-new-7777');
    expect(stored).not.toContain('synthetic-new-login-pw');
    const v = vaultApi.getVault()!;
    const [login] = (await listBankLogins(db.client)).filter((l) => l.id === row.id);
    expect(await v.decryptField(row.id as string, 'username', { ct: login.usernameCt, iv: login.usernameIv })).toBe('demo-new-7777');
  });

  it('refuses a missing password and a bad last-4 before any write', async () => {
    const { db } = await seeded();
    renderSettings(db);
    await screen.findByTestId(`login-card-${PNB_ID}`);
    fireEvent.click(screen.getByRole('button', { name: 'settings.addLogin' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('settings.form.holder'), { target: { value: 'User4' } });
    fireEvent.change(within(dialog).getByLabelText('settings.form.username'), { target: { value: 'demo-new-7777' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.form.addAccount' }));
    fireEvent.change(within(dialog).getByLabelText('settings.form.last4'), { target: { value: '12' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.save' }));
    expect(await within(dialog).findByText('settings.form.passwordRequired')).toBeInTheDocument();
    expect(within(dialog).getByText('settings.form.last4Invalid')).toBeInTheDocument();
    expect(db.log.filter((c) => c.op !== 'select')).toHaveLength(0);
  });

  it('undoes the login when its accounts fail to save', async () => {
    const { db } = await seeded();
    renderSettings(db);
    await screen.findByTestId(`login-card-${PNB_ID}`);
    await act(async () => vaultApi.unlock(PASS, true));
    fireEvent.click(screen.getByRole('button', { name: 'settings.addLogin' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('settings.form.holder'), { target: { value: 'User4' } });
    fireEvent.change(within(dialog).getByLabelText('settings.form.username'), { target: { value: 'demo-new-7777' } });
    fireEvent.change(within(dialog).getByLabelText('settings.form.password'), { target: { value: 'synthetic-new-login-pw' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.form.addAccount' }));
    fireEvent.change(within(dialog).getByLabelText('settings.form.last4'), { target: { value: '9012' } });
    db.failNext('bank_accounts', 'insert');
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.save' }));
    expect(await within(dialog).findByText('settings.errors.save_failed')).toBeInTheDocument();
    expect(db.tables.bank_logins).toHaveLength(2);
    // The typed password is cleared after a failed save.
    expect((within(dialog).getByLabelText('settings.form.password') as HTMLInputElement).value).toBe('');
  });
});

describe('edit a login', () => {
  it('unlocks first, prefills the username, keeps the password when blank, and diffs accounts', async () => {
    const { db } = await seeded();
    renderSettings(db);
    const card = await screen.findByTestId(`login-card-${HDFC_ID}`);
    const before = (await listBankLogins(db.client)).find((l) => l.id === HDFC_ID)!;
    fireEvent.click(within(card).getByRole('button', { name: 'settings.edit' }));
    await unlockViaDialog();
    const dialog = await waitFor(() => {
      const d = screen.getAllByRole('dialog').find((x) => x.textContent?.includes('settings.editTitle'));
      expect(d).toBeTruthy();
      return d!;
    });
    await waitFor(() =>
      expect((within(dialog).getByLabelText('settings.form.username') as HTMLInputElement).value).toBe(HDFC_USER),
    );
    expect((within(dialog).getByLabelText('settings.form.password') as HTMLInputElement).value).toBe('');
    fireEvent.change(within(dialog).getByLabelText('settings.form.holder'), { target: { value: 'User1 Renamed' } });
    // Remove the current account (second row), keep the savings one.
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'settings.form.removeAccount' })[1]);
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.save' }));
    await waitFor(() => expect(screen.queryByText('settings.editTitle')).not.toBeInTheDocument());

    const after = (await listBankLogins(db.client)).find((l) => l.id === HDFC_ID)!;
    expect(after.holderName).toBe('User1 Renamed');
    expect(after.passwordCt).toEqual(before.passwordCt);
    expect(after.usernameCt).toEqual(before.usernameCt);
    expect(db.log.filter((c) => c.op === 'update' && c.table === 'bank_logins').map((c) => Object.keys(c.payload as object))).toEqual([
      ['bank', 'holder_name'],
    ]);
    expect(db.tables.bank_accounts.filter((a) => a.bank_login_id === HDFC_ID).map((a) => a.account_last4)).toEqual(['1234']);
  });

  async function openEditUnlocked(db: FakeSupabase, id: string, username: string) {
    renderSettings(db);
    const card = await screen.findByTestId(`login-card-${id}`);
    await act(async () => vaultApi.unlock(PASS, false));
    fireEvent.click(within(card).getByRole('button', { name: 'settings.edit' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect((within(dialog).getByLabelText('settings.form.username') as HTMLInputElement).value).toBe(username),
    );
    return dialog;
  }

  it('closes the edit dialog and drops the username when the vault locks', async () => {
    const { db } = await seeded();
    await openEditUnlocked(db, PNB_ID, PNB_USER);
    fireEvent.change(screen.getByLabelText('settings.form.password'), { target: { value: NEW_PNB_PW } });
    act(() => vaultApi.lock());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const inputs = Array.from(document.querySelectorAll('input')).map((i) => i.value);
    expect(inputs).not.toContain(PNB_USER);
    expect(inputs).not.toContain(NEW_PNB_PW);
    expect(document.body.textContent).not.toContain(PNB_USER);
  });

  it('a blank username in edit keeps the stored one', async () => {
    const { db } = await seeded();
    const before = (await listBankLogins(db.client)).find((l) => l.id === PNB_ID)!;
    const dialog = await openEditUnlocked(db, PNB_ID, PNB_USER);
    fireEvent.change(within(dialog).getByLabelText('settings.form.username'), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.save' }));
    await waitFor(() => expect(screen.queryByText('settings.editTitle')).not.toBeInTheDocument());
    const after = (await listBankLogins(db.client)).find((l) => l.id === PNB_ID)!;
    expect(after.usernameCt).toEqual(before.usernameCt);
    expect(db.log.filter((c) => c.op === 'update' && c.table === 'bank_logins')).toHaveLength(0);
  });
});

describe('double submit', () => {
  it('two quick saves of the add form create one login', async () => {
    const { db } = await seeded();
    renderSettings(db);
    await screen.findByTestId(`login-card-${PNB_ID}`);
    await act(async () => vaultApi.unlock(PASS, true));
    db.delayMs = 50;
    fireEvent.click(screen.getByRole('button', { name: 'settings.addLogin' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('settings.form.holder'), { target: { value: 'User2' } });
    fireEvent.change(within(dialog).getByLabelText('settings.form.username'), { target: { value: 'demo-user-7719' } });
    fireEvent.change(within(dialog).getByLabelText('settings.form.password'), { target: { value: 'synthetic-pw-2' } });
    // Bank secrets carry no password-manager hints either.
    for (const input of Array.from(dialog.querySelectorAll('input'))) expect(input.getAttribute('autocomplete')).toBe('off');
    const form = dialog.querySelector('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    await waitFor(() => expect(screen.queryByText('settings.addTitle')).not.toBeInTheDocument());
    expect(db.tables.bank_logins).toHaveLength(3);
  });
});

describe('secrecy', () => {
  it('no plaintext reaches storage, the URL, the console or the page after the dialogs close', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(console, m));
    const { db } = await seeded();
    renderSettings(db);
    const card = await screen.findByTestId(`login-card-${PNB_ID}`);
    await act(async () => vaultApi.unlock(PASS, true));
    fireEvent.click(within(card).getByRole('button', { name: 'settings.changePassword' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('settings.form.newPassword'), { target: { value: NEW_PNB_PW } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.passwordSave' }));
    await waitFor(() => expect(screen.queryByText('settings.passwordBody')).not.toBeInTheDocument());

    const secrets = [PASS, NEW_PNB_PW, OLD_PNB_PW, PNB_USER, HDFC_USER, 'synthetic-hdfc-pw'];
    const places = {
      database: allStoredText(db),
      localStorage: JSON.stringify({ ...window.localStorage }),
      sessionStorage: JSON.stringify({ ...window.sessionStorage }),
      url: window.location.href,
      page: document.body.innerHTML,
      console: JSON.stringify(spies.flatMap((s) => s.mock.calls)),
    };
    for (const [where, text] of Object.entries(places)) {
      for (const secret of secrets) {
        if (text.includes(secret)) throw new Error(`a synthetic secret reached ${where}`);
      }
    }
    for (const s of spies) s.mockRestore();
  });
});

describe('login mode', () => {
  const modeRow = (id: string) => screen.findByTestId(`login-mode-${id}`);
  const radios = (row: HTMLElement) => within(row).getAllByRole('radio');

  it('HDFC offers all three options, defaults to typing and shows the test note', async () => {
    const { db } = await seeded();
    renderSettings(db);
    const row = await modeRow(HDFC_ID);
    expect(radios(row).map((r) => r.getAttribute('aria-label'))).toEqual([
      'settings.loginMode.user_types',
      'settings.loginMode.autofill',
      'settings.loginMode.auto',
    ]);
    expect(within(row).getByRole('radio', { name: 'settings.loginMode.auto' })).not.toBeDisabled();
    expect(within(row).getByRole('radio', { name: 'settings.loginMode.user_types' })).toBeChecked();
    expect(row.textContent).toContain('settings.loginMode.hdfcNote');
    const pnb = await modeRow(PNB_ID);
    expect(radios(pnb)).toHaveLength(3);
    expect(pnb.textContent).not.toContain('settings.loginMode.hdfcNote');
  });

  it('switches HDFC to autofill and back without the vault, writing only login_mode', async () => {
    const { db } = await seeded();
    renderSettings(db);
    const row = await modeRow(HDFC_ID);
    expect(vaultApi.status).not.toBe('unlocked');
    fireEvent.click(within(row).getByRole('radio', { name: 'settings.loginMode.autofill' }));
    await waitFor(() => expect(db.tables.bank_logins.find((l) => l.id === HDFC_ID)!.login_mode).toBe('autofill'));
    await waitFor(() => expect(within(row).getByRole('radio', { name: 'settings.loginMode.autofill' })).toBeChecked());
    fireEvent.click(within(row).getByRole('radio', { name: 'settings.loginMode.user_types' }));
    await waitFor(() => expect(db.tables.bank_logins.find((l) => l.id === HDFC_ID)!.login_mode).toBe('user_types'));
    const updates = db.log.filter((c) => c.op === 'update' && c.table === 'bank_logins');
    expect(updates.map((c) => Object.keys(c.payload as object))).toEqual([['login_mode'], ['login_mode']]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows a fixed error and keeps the old mode when the save fails', async () => {
    const { db } = await seeded();
    renderSettings(db);
    const row = await modeRow(PNB_ID);
    db.failNext('bank_logins', 'update');
    fireEvent.click(within(row).getByRole('radio', { name: 'settings.loginMode.auto' }));
    expect(await within(row).findByText('settings.errors.save_failed')).toBeInTheDocument();
    expect(within(row).getByRole('radio', { name: 'settings.loginMode.user_types' })).toBeChecked();
    expect(db.tables.bank_logins.find((l) => l.id === PNB_ID)!.login_mode).toBe('user_types');
  });

  function stubPolicy(initial: LoginPolicyView, raiseResult: Awaited<ReturnType<LoginPolicySource['raise']>> = { ok: true }) {
    let current: LoginPolicyView | null = initial;
    const source: LoginPolicySource & { raised: string[] } = {
      raised: [],
      get: async (id) => (current && current.bankLoginId === id ? current : null),
      raise: async (id) => {
        source.raised.push(id);
        if (raiseResult.ok && current?.bankLoginId === id) current = { ...current, modeCap: null, raiseBlockedUntil: null };
        return raiseResult;
      },
    };
    return source;
  }

  function renderWithPolicy(db: FakeSupabase, source: LoginPolicySource) {
    return render(
      <LoginPolicyContext.Provider value={source}>
        <VaultProvider client={db.client} userId={USER}>
          <Grab />
          <BankLoginsView />
        </VaultProvider>
      </LoginPolicyContext.Provider>,
    );
  }

  it('shows the cap after a security prompt and lets the user lift it deliberately', async () => {
    const { db } = await seeded();
    db.tables.bank_logins.find((l) => l.id === PNB_ID)!.login_mode = 'auto';
    const promptAt = Date.UTC(2026, 11, 3, 9, 0);
    const source = stubPolicy({ bankLoginId: PNB_ID, modeCap: 'user_types', raiseBlockedUntil: null, lastSecurityPromptAt: promptAt });
    renderWithPolicy(db, source);
    const row = await modeRow(PNB_ID);
    expect(await within(row).findByText('settings.loginMode.lowered')).toBeInTheDocument();
    expect(within(row).getByRole('radio', { name: 'settings.loginMode.user_types' })).toBeChecked();
    expect(within(row).getByRole('radio', { name: 'settings.loginMode.auto' })).toBeDisabled();
    // HDFC has no cap: nothing shown there.
    expect((await modeRow(HDFC_ID)).textContent).not.toContain('settings.loginMode.lowered');

    fireEvent.click(within(row).getByRole('button', { name: 'settings.loginMode.raise' }));
    await waitFor(() => expect(within(row).queryByText('settings.loginMode.lowered')).not.toBeInTheDocument());
    expect(source.raised).toEqual([PNB_ID]);
    // Lifting the cap restores the stored choice; no mode write happened.
    expect(within(row).getByRole('radio', { name: 'settings.loginMode.auto' })).toBeChecked();
    expect(db.log.filter((c) => c.op === 'update')).toHaveLength(0);
  });

  it('inside the cool-off it says when the faster login can be allowed again', async () => {
    const { db } = await seeded();
    const until = Date.now() + 3 * 24 * 60 * 60 * 1000;
    const source = stubPolicy(
      { bankLoginId: HDFC_ID, modeCap: 'user_types', raiseBlockedUntil: until, lastSecurityPromptAt: Date.now() },
      { ok: false, reason: 'cool_off', until },
    );
    renderWithPolicy(db, source);
    const row = await modeRow(HDFC_ID);
    expect(await within(row).findByText('settings.loginMode.coolOff')).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'settings.loginMode.raise' })).not.toBeInTheDocument();
    expect(within(row).getByRole('radio', { name: 'settings.loginMode.autofill' })).toBeDisabled();
  });

  it('switches HDFC to fully automatic, writing only login_mode; a row saved as auto shows it picked', async () => {
    const { db } = await seeded();
    renderSettings(db);
    const row = await modeRow(HDFC_ID);
    fireEvent.click(within(row).getByRole('radio', { name: 'settings.loginMode.auto' }));
    await waitFor(() => expect(db.tables.bank_logins.find((l) => l.id === HDFC_ID)!.login_mode).toBe('auto'));
    await waitFor(() => expect(within(row).getByRole('radio', { name: 'settings.loginMode.auto' })).toBeChecked());
    expect(row.textContent).not.toContain('settings.loginMode.unsupported');
    const updates = db.log.filter((c) => c.op === 'update' && c.table === 'bank_logins');
    expect(updates.map((c) => Object.keys(c.payload as object))).toEqual([['login_mode']]);
  });

  it('a row whose bank this build does not know shows no option picked and says its mode is not allowed', async () => {
    const { db } = await seeded();
    const hdfc = db.tables.bank_logins.find((l) => l.id === HDFC_ID)!;
    hdfc.bank = 'XYZ' as never;
    hdfc.login_mode = 'auto';
    renderSettings(db);
    const row = await modeRow(HDFC_ID);
    expect(radios(row)).toHaveLength(1);
    expect(radios(row).filter((r) => (r as HTMLInputElement).getAttribute('aria-checked') === 'true')).toHaveLength(0);
    expect(row.textContent).toContain('settings.loginMode.unsupported');
  });

  it('moving a login saved as auto from PNB to HDFC writes typing with the bank', async () => {
    const { db } = await seeded();
    db.tables.bank_logins.find((l) => l.id === PNB_ID)!.login_mode = 'auto';
    let api: ReturnType<typeof useBankLogins>;
    function GrabLogins() {
      api = useBankLogins();
      return null;
    }
    render(
      <VaultProvider client={db.client} userId={USER}>
        <Grab />
        <GrabLogins />
      </VaultProvider>,
    );
    await waitFor(() => expect(api.items?.length).toBe(2));
    await act(async () => vaultApi.unlock(PASS, false));
    const current = api!.items!.find((it) => it.login.id === PNB_ID)!;
    await act(async () =>
      api.editLogin(PNB_ID, { bank: 'HDFC', holderName: 'User3', username: '', password: '', accounts: current.accounts.map((a) => ({ id: a.id, kind: a.kind, accountLast4: a.accountLast4, hasFds: a.hasFds })) }, current),
    );
    const row = db.tables.bank_logins.find((l) => l.id === PNB_ID)!;
    expect(row.bank).toBe('HDFC');
    expect(row.login_mode).toBe('user_types');
  });

  it('while lowered, shows the saved choice and can keep typing for good', async () => {
    const { db } = await seeded();
    db.tables.bank_logins.find((l) => l.id === PNB_ID)!.login_mode = 'auto';
    const source = stubPolicy({ bankLoginId: PNB_ID, modeCap: 'user_types', raiseBlockedUntil: null, lastSecurityPromptAt: null });
    renderWithPolicy(db, source);
    const row = await modeRow(PNB_ID);
    expect(await within(row).findByText('settings.loginMode.savedChoice')).toBeInTheDocument();
    fireEvent.click(within(row).getByRole('button', { name: 'settings.loginMode.keepCapped' }));
    await waitFor(() => expect(db.tables.bank_logins.find((l) => l.id === PNB_ID)!.login_mode).toBe('user_types'));
    // Nothing is lowered any more, but faster modes stay blocked by the cap.
    expect(await within(row).findByText('settings.loginMode.pausedNoDate')).toBeInTheDocument();
    expect(within(row).queryByText('settings.loginMode.savedChoice')).not.toBeInTheDocument();
    expect(within(row).getByRole('radio', { name: 'settings.loginMode.auto' })).toBeDisabled();
  });

  it('a disabled faster option writes nothing when clicked', async () => {
    const { db } = await seeded();
    const source = stubPolicy({ bankLoginId: PNB_ID, modeCap: 'user_types', raiseBlockedUntil: null, lastSecurityPromptAt: null });
    renderWithPolicy(db, source);
    const row = await modeRow(PNB_ID);
    expect(await within(row).findByText('settings.loginMode.pausedNoDate')).toBeInTheDocument();
    expect(within(row).queryByText('settings.loginMode.loweredNoDate')).not.toBeInTheDocument();
    fireEvent.click(within(row).getByRole('radio', { name: 'settings.loginMode.auto' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(db.log.filter((c) => c.op === 'update')).toHaveLength(0);
  });

  it('a raise refused for the cool-off shows the date; a failed raise shows an error', async () => {
    const { db } = await seeded();
    db.tables.bank_logins.find((l) => l.id === PNB_ID)!.login_mode = 'auto';
    const until = Date.now() + 2 * 24 * 60 * 60 * 1000;
    const source = stubPolicy(
      { bankLoginId: PNB_ID, modeCap: 'user_types', raiseBlockedUntil: null, lastSecurityPromptAt: null },
      { ok: false, reason: 'cool_off', until },
    );
    const raiseOnce = source.raise;
    let calls = 0;
    source.raise = async (id) => {
      calls += 1;
      if (calls === 1) throw new Error('store down');
      return raiseOnce(id);
    };
    renderWithPolicy(db, source);
    const row = await modeRow(PNB_ID);
    fireEvent.click(await within(row).findByRole('button', { name: 'settings.loginMode.raise' }));
    expect(await within(row).findByText('settings.errors.save_failed')).toBeInTheDocument();
    fireEvent.click(within(row).getByRole('button', { name: 'settings.loginMode.raise' }));
    expect(await within(row).findByText('settings.loginMode.coolOff')).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'settings.loginMode.raise' })).not.toBeInTheDocument();
    expect(within(row).getByRole('radio', { name: 'settings.loginMode.auto' })).toBeDisabled();
  });

  it('says when the cap could not be read', async () => {
    const { db } = await seeded();
    const source: LoginPolicySource = {
      get: async () => {
        throw new Error('store down');
      },
      raise: async () => ({ ok: true }),
    };
    renderWithPolicy(db, source);
    const row = await modeRow(PNB_ID);
    expect(await within(row).findByText('settings.loginMode.policyUnknown')).toBeInTheDocument();
  });
});

describe('partial failures', () => {
  it('a reset that stops after deleting the logins clears them from the list', async () => {
    const { db } = await seeded();
    renderLoginsAndVault(db);
    await screen.findByTestId(`login-card-${PNB_ID}`);
    db.failNext('vault_keys', 'delete');
    fireEvent.click(screen.getByRole('button', { name: 'vault.resetTitle' }));
    fireEvent.change(await screen.findByLabelText('vault.resetTypeLabel'), { target: { value: 'reset' } });
    fireEvent.click(screen.getByRole('button', { name: 'vault.resetButton' }));
    expect(await screen.findByText('settings.errors.reset_failed')).toBeInTheDocument();
    expect(db.tables.bank_logins).toHaveLength(0);
    await waitFor(() => expect(screen.queryByTestId(`login-card-${PNB_ID}`)).not.toBeInTheDocument());
    expect(screen.queryByTestId(`login-card-${HDFC_ID}`)).not.toBeInTheDocument();
  });

  it('an edit that fails after its first write says some changes were saved', async () => {
    const { db } = await seeded();
    renderSettings(db);
    const card = await screen.findByTestId(`login-card-${HDFC_ID}`);
    await act(async () => vaultApi.unlock(PASS, false));
    fireEvent.click(within(card).getByRole('button', { name: 'settings.edit' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect((within(dialog).getByLabelText('settings.form.username') as HTMLInputElement).value).toBe(HDFC_USER),
    );
    fireEvent.change(within(dialog).getByLabelText('settings.form.holder'), { target: { value: 'User1 Renamed' } });
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'settings.form.removeAccount' })[1]);
    db.failNext('bank_accounts', 'delete');
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.save' }));
    expect(await within(dialog).findByText('settings.errors.edit_partial')).toBeInTheDocument();
    expect(db.tables.bank_logins.find((l) => l.id === HDFC_ID)!.holder_name).toBe('User1 Renamed');
  });

  it('an edit that fails after saving the new username says some changes were saved', async () => {
    const { db } = await seeded();
    renderSettings(db);
    const card = await screen.findByTestId(`login-card-${HDFC_ID}`);
    await act(async () => vaultApi.unlock(PASS, false));
    fireEvent.click(within(card).getByRole('button', { name: 'settings.edit' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect((within(dialog).getByLabelText('settings.form.username') as HTMLInputElement).value).toBe(HDFC_USER),
    );
    const before = db.tables.bank_logins.find((l) => l.id === HDFC_ID)!.username_ct;
    fireEvent.change(within(dialog).getByLabelText('settings.form.username'), { target: { value: 'demo-hdfc-9999' } });
    fireEvent.click(within(dialog).getAllByRole('button', { name: 'settings.form.removeAccount' })[1]);
    db.failNext('bank_accounts', 'delete');
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.save' }));
    expect(await within(dialog).findByText('settings.errors.edit_partial')).toBeInTheDocument();
    expect(db.tables.bank_logins.find((l) => l.id === HDFC_ID)!.username_ct).not.toBe(before);
  });

  it('an edit whose first write fails still says nothing was changed', async () => {
    const { db } = await seeded();
    renderSettings(db);
    const card = await screen.findByTestId(`login-card-${HDFC_ID}`);
    await act(async () => vaultApi.unlock(PASS, false));
    fireEvent.click(within(card).getByRole('button', { name: 'settings.edit' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect((within(dialog).getByLabelText('settings.form.username') as HTMLInputElement).value).toBe(HDFC_USER),
    );
    fireEvent.change(within(dialog).getByLabelText('settings.form.holder'), { target: { value: 'User1 Renamed' } });
    db.failNext('bank_logins', 'update');
    fireEvent.click(within(dialog).getByRole('button', { name: 'settings.save' }));
    expect(await within(dialog).findByText('settings.errors.save_failed')).toBeInTheDocument();
    expect(db.tables.bank_logins.find((l) => l.id === HDFC_ID)!.holder_name).toBe('User1');
  });
});
