import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createVault } from '@/lib/vault';
import { insertBankLogin, saveVaultKey } from '@/lib/db/bank-refresh-repo';
import { FakeSupabase, allStoredText } from '@/lib/db/testing/fake-supabase';
import { VaultProvider, useVault } from '../vault-provider';
import { VaultCard } from '../vault-card';

jest.setTimeout(60_000);

const USER = '11111111-2222-4333-8444-555555555555';
const PASS = 'synthetic vault passphrase one';
const NEW_PASS = 'synthetic vault passphrase two';
const LOGIN_PW = 'synthetic-login-pw-1';

async function seedVault(db: FakeSupabase) {
  const { record } = await createVault(USER, PASS);
  await saveVaultKey(db.client, {
    iterations: record.iterations,
    salt: record.salt,
    wrappedDek: record.wrappedDek,
    wrapIv: record.wrapIv,
  });
}

function Status() {
  return <div data-testid="status">{useVault().status}</div>;
}

function renderCard(db: FakeSupabase) {
  return render(
    <VaultProvider client={db.client} userId={USER}>
      <Status />
      <VaultCard />
    </VaultProvider>,
  );
}

const status = () => screen.getByTestId('status').textContent;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('first-time setup dialog', () => {
  it('refuses a passphrase equal to the login password, then accepts a different one', async () => {
    const db = new FakeSupabase(USER);
    renderCard(db);
    fireEvent.click(await screen.findByRole('button', { name: 'vault.setupButton' }));
    expect(screen.getByText('vault.loginPasswordHint')).toBeInTheDocument();
    type('vault.passphraseLabel', PASS);
    type('vault.confirmLabel', PASS);
    type('vault.loginPasswordLabel', PASS);
    fireEvent.click(screen.getAllByRole('button', { name: 'vault.setupButton' }).at(-1)!);
    expect(await screen.findByText('settings.errors.same_as_login')).toBeInTheDocument();
    // The login password is dropped after the check, even on failure.
    expect((screen.getByLabelText('vault.loginPasswordLabel') as HTMLInputElement).value).toBe('');
    expect(db.tables.vault_keys).toHaveLength(0);

    type('vault.loginPasswordLabel', LOGIN_PW);
    fireEvent.click(screen.getAllByRole('button', { name: 'vault.setupButton' }).at(-1)!);
    await waitFor(() => expect(status()).toBe('unlocked'));
    expect(screen.queryByLabelText('vault.loginPasswordLabel')).not.toBeInTheDocument();
    expect(allStoredText(db)).not.toContain(LOGIN_PW);
    expect(allStoredText(db)).not.toContain(PASS);
  });

  it('shows the length rule as a fixed message', async () => {
    const db = new FakeSupabase(USER);
    renderCard(db);
    fireEvent.click(await screen.findByRole('button', { name: 'vault.setupButton' }));
    type('vault.passphraseLabel', 'too short');
    type('vault.confirmLabel', 'too short');
    type('vault.loginPasswordLabel', LOGIN_PW);
    fireEvent.click(screen.getAllByRole('button', { name: 'vault.setupButton' }).at(-1)!);
    expect(await screen.findByText('settings.errors.weak_passphrase')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('too short');
  });

  it('inputs are password fields that do not autocorrect', async () => {
    const db = new FakeSupabase(USER);
    renderCard(db);
    fireEvent.click(await screen.findByRole('button', { name: 'vault.setupButton' }));
    for (const label of ['vault.passphraseLabel', 'vault.confirmLabel', 'vault.loginPasswordLabel']) {
      const el = screen.getByLabelText(label) as HTMLInputElement;
      expect(el.type).toBe('password');
      expect(el.getAttribute('autocorrect')).toBe('off');
      expect(el.getAttribute('spellcheck')).toBe('false');
    }
  });
});

describe('unlock and lock from the card', () => {
  it('unlocks, shows a wrong passphrase as a fixed error, and locks again', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    renderCard(db);
    fireEvent.click(await screen.findByRole('button', { name: 'vault.unlockButton' }));
    type('vault.passphraseLabel', 'not the synthetic passphrase');
    fireEvent.click(screen.getAllByRole('button', { name: 'vault.unlockButton' }).at(-1)!);
    expect(await screen.findByText('settings.errors.wrong_passphrase')).toBeInTheDocument();
    expect((screen.getByLabelText('vault.passphraseLabel') as HTMLInputElement).value).toBe('');
    type('vault.passphraseLabel', PASS);
    fireEvent.click(screen.getAllByRole('button', { name: 'vault.unlockButton' }).at(-1)!);
    await waitFor(() => expect(status()).toBe('unlocked'));
    fireEvent.click(screen.getByRole('button', { name: 'vault.lockNow' }));
    expect(status()).toBe('locked');
  });

  it('explains the forgotten passphrase inside the unlock dialog', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    renderCard(db);
    fireEvent.click(await screen.findByRole('button', { name: 'vault.unlockButton' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(screen.getAllByRole('button', { name: 'vault.forgotLink' })[0]);
    expect(dialog.textContent).toContain('vault.forgotBody');
  });
});

describe('change passphrase dialog', () => {
  it('changes the passphrase and the new one unlocks', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    renderCard(db);
    fireEvent.click(await screen.findByRole('button', { name: 'vault.changeTitle' }));
    type('vault.currentPassphraseLabel', PASS);
    type('vault.newPassphraseLabel', NEW_PASS);
    type('vault.confirmLabel', NEW_PASS);
    type('vault.loginPasswordLabel', LOGIN_PW);
    fireEvent.click(screen.getByRole('button', { name: 'vault.changeButton' }));
    expect(await screen.findByText('vault.changeDone', {}, { timeout: 10000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'settings.done' }));
    fireEvent.click(screen.getByRole('button', { name: 'vault.unlockButton' }));
    type('vault.passphraseLabel', NEW_PASS);
    fireEvent.click(screen.getAllByRole('button', { name: 'vault.unlockButton' }).at(-1)!);
    await waitFor(() => expect(status()).toBe('unlocked'));
  });

  it('refuses a new passphrase equal to the login password', async () => {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    renderCard(db);
    fireEvent.click(await screen.findByRole('button', { name: 'vault.changeTitle' }));
    type('vault.currentPassphraseLabel', PASS);
    type('vault.newPassphraseLabel', NEW_PASS);
    type('vault.confirmLabel', NEW_PASS);
    type('vault.loginPasswordLabel', NEW_PASS);
    fireEvent.click(screen.getByRole('button', { name: 'vault.changeButton' }));
    expect(await screen.findByText('settings.errors.same_as_login')).toBeInTheDocument();
    expect((screen.getByLabelText('vault.loginPasswordLabel') as HTMLInputElement).value).toBe('');
    expect(db.log.filter((c) => c.op === 'update')).toHaveLength(0);
  });
});

describe('reset vault', () => {
  async function seededWithLogin() {
    const db = new FakeSupabase(USER);
    await seedVault(db);
    await insertBankLogin(db.client, {
      id: 'aaaaaaaa-1111-4222-8333-444444444444',
      bank: 'PNB',
      holderName: 'User3',
      usernameCt: new Uint8Array(20).fill(1),
      usernameIv: new Uint8Array(12).fill(2),
      passwordCt: new Uint8Array(20).fill(3),
      passwordIv: new Uint8Array(12).fill(4),
    });
    db.tables.accounts.push({ id: 'bal-1', user_id: USER, bank_account_id: null, balance: 4200 });
    return db;
  }

  it('stays disabled until the confirm word is typed, then deletes logins and key', async () => {
    const db = await seededWithLogin();
    renderCard(db);
    await waitFor(() => expect(status()).toBe('locked'));
    fireEvent.click(screen.getByRole('button', { name: 'vault.resetTitle' }));
    const confirm = screen.getByRole('button', { name: 'vault.resetButton' });
    expect(confirm).toBeDisabled();
    expect(screen.getByText('vault.resetGoes')).toBeInTheDocument();
    expect(screen.getByText('vault.resetStays')).toBeInTheDocument();
    type('vault.resetTypeLabel', 'rese');
    expect(confirm).toBeDisabled();
    type('vault.resetTypeLabel', 'reset');
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(status()).toBe('absent'));
    expect(db.tables.bank_logins).toHaveLength(0);
    expect(db.tables.vault_keys).toHaveLength(0);
    expect(db.tables.accounts).toHaveLength(1);
    expect(screen.getByText('vault.resetDone')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'vault.setupButton' })).toBeInTheDocument();
  });

  it('shows a fixed error when the reset fails and succeeds on retry', async () => {
    const db = await seededWithLogin();
    renderCard(db);
    await waitFor(() => expect(status()).toBe('locked'));
    fireEvent.click(screen.getByRole('button', { name: 'vault.resetTitle' }));
    type('vault.resetTypeLabel', 'reset');
    db.failNext('vault_keys', 'delete', { message: 'secret detail from the server', code: 'XX000' });
    fireEvent.click(screen.getByRole('button', { name: 'vault.resetButton' }));
    expect(await screen.findByText('settings.errors.reset_failed')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('secret detail');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'vault.resetButton' }));
    });
    await waitFor(() => expect(status()).toBe('absent'));
  });
});
