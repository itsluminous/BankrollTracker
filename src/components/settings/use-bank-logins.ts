"use client";

import * as React from 'react';
import type { UnlockedVault } from '@/lib/vault';
import {
  deleteBankAccount,
  deleteBankLogin,
  insertBankAccounts,
  insertBankLogin,
  listBankAccounts,
  listBankLogins,
  updateBankAccount,
  updateBankLogin,
  updateBankLoginSecrets,
} from '@/lib/db/bank-refresh-repo';
import type { Bank, BankAccount, BankAccountKind, BankLogin, LoginMode } from '@/lib/db/bank-refresh-types';
import { SettingsError, toSettingsError } from '@/lib/settings/errors';
import { modeForBank } from '@/lib/settings/login-mode';
import { useDataClient, useVault } from '@/components/vault/vault-context';

export interface AccountDraft {
  /** Set for an existing bank_accounts row; absent for a new one. */
  id?: string;
  kind: BankAccountKind;
  accountLast4: string;
  hasFds: boolean;
}

export interface LoginDraft {
  bank: Bank;
  holderName: string;
  username: string;
  /** Required for a new login; empty in edit means keep the stored password. */
  password: string;
  accounts: AccountDraft[];
}

export interface LoginWithAccounts {
  login: BankLogin;
  accounts: BankAccount[];
}

/** Masked display of a username: bullets and the last 4 characters. */
export function maskUsername(username: string): string {
  const chars = Array.from(username);
  const tail = chars.slice(-4).join('');
  return `\u2022\u2022\u2022\u2022${tail}`;
}

/**
 * Bank logins for Settings. Every write that touches a username or password
 * asks the vault first (requestUnlock), encrypts on the device, and stores
 * only ciphertext. Decrypted usernames are kept in memory for display only
 * while the vault is unlocked, and dropped when it locks.
 */
export function useBankLogins() {
  const { client } = useDataClient();
  const vault = useVault();
  const [items, setItems] = React.useState<LoginWithAccounts[] | null>(null);
  const [loadError, setLoadError] = React.useState(false);
  const [usernames, setUsernames] = React.useState<Record<string, string>>({});
  const genRef = React.useRef(0);

  const load = React.useCallback(async () => {
    const gen = ++genRef.current;
    if (!client) return;
    setLoadError(false);
    try {
      const [logins, accounts] = await Promise.all([listBankLogins(client), listBankAccounts(client)]);
      if (gen !== genRef.current) return;
      setItems(logins.map((login) => ({ login, accounts: accounts.filter((a) => a.bankLoginId === login.id) })));
    } catch {
      if (gen === genRef.current) setLoadError(true);
    }
  }, [client]);

  const vaultStatus = vault.status;
  // Load once the vault state is known, and again after a reset (absent).
  // Locking and unlocking do not reload: the rows hold only ciphertext.
  const settled = vaultStatus !== 'loading' && vaultStatus !== 'signed_out';
  const absent = vaultStatus === 'absent';
  const loginsEpoch = vault.loginsEpoch;
  React.useEffect(() => {
    if (vaultStatus === 'signed_out') setItems(null);
  }, [vaultStatus]);
  React.useEffect(() => {
    if (settled) void load();
  }, [load, settled, absent, loginsEpoch]);

  // Decrypt usernames for display only while unlocked; drop them on lock.
  React.useEffect(() => {
    if (vaultStatus !== 'unlocked' || !items) {
      setUsernames({});
      return;
    }
    const v = vault.getVault();
    if (!v) return;
    let cancelled = false;
    void (async () => {
      const next: Record<string, string> = {};
      for (const { login } of items) {
        try {
          next[login.id] = await v.decryptField(login.id, 'username', { ct: login.usernameCt, iv: login.usernameIv });
        } catch {
          // An unreadable row shows as "username saved"; its password can still be replaced.
        }
      }
      if (!cancelled) setUsernames(next);
    })();
    return () => {
      cancelled = true;
    };
  }, [vaultStatus, items, vault]);

  const requireClient = React.useCallback(() => {
    if (!client) throw new SettingsError('signed_out');
    return client;
  }, [client]);

  const addLogin = React.useCallback(
    async (draft: LoginDraft) => {
      const c = requireClient();
      const v: UnlockedVault = await vault.requestUnlock();
      const id = crypto.randomUUID();
      let created = false;
      try {
        const username = await v.encryptField(id, 'username', draft.username);
        const password = await v.encryptField(id, 'password', draft.password);
        await insertBankLogin(c, {
          id,
          bank: draft.bank,
          holderName: draft.holderName,
          usernameCt: username.ct,
          usernameIv: username.iv,
          passwordCt: password.ct,
          passwordIv: password.iv,
          sortOrder: items?.length ?? 0,
        });
        created = true;
        await insertBankAccounts(
          c,
          id,
          draft.accounts.map((a) => ({ kind: a.kind, accountLast4: a.accountLast4, hasFds: a.hasFds })),
        );
      } catch (e) {
        if (created) {
          // Not one transaction: undo the login so no half-saved row is left.
          try {
            await deleteBankLogin(c, id);
          } catch {
            await load();
            throw new SettingsError('partial_save');
          }
        }
        throw toSettingsError(e, 'save_failed');
      } finally {
        await load();
      }
    },
    [requireClient, vault, items, load],
  );

  const editLogin = React.useCallback(
    async (id: string, draft: LoginDraft, current: LoginWithAccounts) => {
      const c = requireClient();
      const v = await vault.requestUnlock();
      // Edits are several writes; once one lands, a later failure is partial.
      let wrote = false;
      try {
        const { login } = current;
        if (draft.bank !== login.bank || draft.holderName.trim() !== login.holderName) {
          // A new bank may not allow the stored mode, or starts logins at typing (HDFC); write that with it.
          const loginMode = draft.bank !== login.bank ? modeForBank(draft.bank, login.loginMode) : undefined;
          await updateBankLogin(c, id, { bank: draft.bank, holderName: draft.holderName, ...(loginMode ? { loginMode } : {}) });
          wrote = true;
        }
        const knownUsername = usernames[id];
        const usernameChanged = knownUsername === undefined ? draft.username.length > 0 : draft.username !== knownUsername;
        const secrets: Parameters<typeof updateBankLoginSecrets>[2] = {};
        if (usernameChanged && draft.username.length > 0) secrets.username = await v.encryptField(id, 'username', draft.username);
        if (draft.password.length > 0) secrets.password = await v.encryptField(id, 'password', draft.password);
        if (secrets.username || secrets.password) {
          await updateBankLoginSecrets(c, id, secrets);
          wrote = true;
        }

        const keep = new Set(draft.accounts.filter((a) => a.id).map((a) => a.id as string));
        for (const old of current.accounts) {
          if (!keep.has(old.id)) {
            await deleteBankAccount(c, old.id);
            wrote = true;
          }
        }
        for (const a of draft.accounts) {
          const old = a.id ? current.accounts.find((x) => x.id === a.id) : undefined;
          if (old && (old.kind !== a.kind || old.accountLast4 !== a.accountLast4 || old.hasFds !== a.hasFds)) {
            await updateBankAccount(c, old.id, { kind: a.kind, accountLast4: a.accountLast4, hasFds: a.hasFds });
            wrote = true;
          }
        }
        const added = draft.accounts.filter((a) => !a.id);
        if (added.length > 0) {
          await insertBankAccounts(
            c,
            id,
            added.map((a) => ({ kind: a.kind, accountLast4: a.accountLast4, hasFds: a.hasFds })),
          );
        }
      } catch (e) {
        if (wrote) throw new SettingsError('edit_partial');
        throw toSettingsError(e, 'save_failed');
      } finally {
        await load();
      }
    },
    [requireClient, vault, usernames, load],
  );

  /** The main case: the bank asked for a new password. Only the password columns change. */
  const changePassword = React.useCallback(
    async (id: string, password: string) => {
      const c = requireClient();
      const v = await vault.requestUnlock();
      try {
        const enc = await v.encryptField(id, 'password', password);
        await updateBankLoginSecrets(c, id, { password: enc });
      } catch (e) {
        throw toSettingsError(e, 'save_failed');
      } finally {
        await load();
      }
    },
    [requireClient, vault, load],
  );

  /** How the refresh logs in. A plain column: no vault needed. */
  const setLoginMode = React.useCallback(
    async (id: string, mode: LoginMode) => {
      const c = requireClient();
      try {
        const updated = await updateBankLogin(c, id, { loginMode: mode });
        // Show the saved row now; the reload below can be superseded by another card's reload.
        setItems((prev) => prev?.map((it) => (it.login.id === id ? { ...it, login: updated } : it)) ?? prev);
      } catch (e) {
        throw toSettingsError(e, 'save_failed');
      } finally {
        await load();
      }
    },
    [requireClient, load],
  );

  const removeLogin = React.useCallback(
    async (id: string) => {
      const c = requireClient();
      try {
        await deleteBankLogin(c, id);
      } catch (e) {
        throw toSettingsError(e, 'delete_failed');
      } finally {
        await load();
      }
    },
    [requireClient, load],
  );

  return { items, loadError, usernames, reload: load, addLogin, editLogin, changePassword, setLoginMode, removeLogin };
}
