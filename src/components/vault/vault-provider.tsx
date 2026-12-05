"use client";

import * as React from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  changePassphrase as vaultChangePassphrase,
  createVault,
  enrollExtraWrap,
  KDF_NAME,
  unlockVault,
  unlockWithExtraWrap,
  type UnlockedVault,
  type VaultKeyRecord,
} from '@/lib/vault';
import {
  deleteAllBankLogins,
  deleteVaultKey,
  getVaultKey,
  saveVaultKey,
  updateVaultKey,
} from '@/lib/db/bank-refresh-repo';
import type { VaultKey } from '@/lib/db/bank-refresh-types';
import { checkNewPassphrase } from '@/lib/settings/passphrase-rules';
import { SettingsError, toSettingsError } from '@/lib/settings/errors';
import { VaultPromptDialog } from './vault-dialogs';
import {
  DataClientContext,
  VaultContext,
  type DataClientValue,
  type DeviceUnlock,
  type VaultContextValue,
  type VaultStatus,
} from './vault-context';

export { useDataClient, useVault } from './vault-context';
export type { DataClientValue, DeviceUnlock, VaultContextValue, VaultStatus } from './vault-context';

/** Idle time before an unlocked vault locks itself. */
export const AUTO_LOCK_LONG_MS = 15 * 60 * 1000;
/** Idle time when "Keep unlocked for 15 minutes" is off; it also locks when the tab is hidden. */
export const AUTO_LOCK_SHORT_MS = 2 * 60 * 1000;
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

function toRecord(userId: string, key: VaultKey): VaultKeyRecord {
  return {
    userId,
    kdf: KDF_NAME,
    iterations: key.iterations,
    salt: key.salt,
    wrappedDek: key.wrappedDek,
    wrapIv: key.wrapIv,
  };
}

type Waiter = { resolve: (v: UnlockedVault) => void; reject: (e: unknown) => void };

export interface VaultProviderProps {
  client: SupabaseClient | null;
  /** The signed-in user's id; null when signed out. A change locks the vault. */
  userId: string | null;
  deviceUnlock?: DeviceUnlock;
  children: React.ReactNode;
}

export function VaultProvider({ client, userId, deviceUnlock, children }: VaultProviderProps) {
  const [status, setStatusState] = React.useState<VaultStatus>(userId && client ? 'loading' : 'signed_out');
  const [prompt, setPrompt] = React.useState<'unlock' | 'setup' | null>(null);
  const [keepUnlocked, setKeepUnlocked] = React.useState(true);
  const [deviceEnrolled, setDeviceEnrolled] = React.useState(false);

  const statusRef = React.useRef(status);
  const recordRef = React.useRef<VaultKeyRecord | null>(null);
  const vaultRef = React.useRef<UnlockedVault | null>(null);
  const waitersRef = React.useRef<Waiter[]>([]);
  const loadRef = React.useRef<Promise<void>>(Promise.resolve());
  const genRef = React.useRef(0);
  const deviceRef = React.useRef(deviceUnlock);
  deviceRef.current = deviceUnlock;

  const setStatus = React.useCallback((s: VaultStatus) => {
    statusRef.current = s;
    setStatusState(s);
  }, []);

  const dropVault = React.useCallback(() => {
    vaultRef.current?.lock();
    vaultRef.current = null;
  }, []);

  const rejectWaiters = React.useCallback((code: 'cancelled' | 'signed_out') => {
    const waiters = waitersRef.current;
    waitersRef.current = [];
    for (const w of waiters) w.reject(new SettingsError(code));
  }, []);

  const acceptVault = React.useCallback(
    (vault: UnlockedVault, keep: boolean) => {
      dropVault();
      vaultRef.current = vault;
      setKeepUnlocked(keep);
      setStatus('unlocked');
      setPrompt(null);
      const waiters = waitersRef.current;
      waitersRef.current = [];
      for (const w of waiters) w.resolve(vault);
    },
    [dropVault, setStatus],
  );

  const load = React.useCallback(async () => {
    const gen = ++genRef.current;
    dropVault();
    recordRef.current = null;
    setDeviceEnrolled(false);
    if (!client || !userId) {
      setStatus('signed_out');
      return;
    }
    setStatus('loading');
    try {
      const key = await getVaultKey(client);
      if (gen !== genRef.current) return;
      recordRef.current = key ? toRecord(userId, key) : null;
      const device = deviceRef.current;
      if (key && device) {
        try {
          const blob = await device.loadBlob(userId);
          if (gen === genRef.current) setDeviceEnrolled(blob !== null);
        } catch {
          // A device that cannot read its blob simply falls back to the passphrase.
        }
      }
      if (gen === genRef.current) setStatus(key ? 'locked' : 'absent');
    } catch {
      if (gen === genRef.current) setStatus('error');
    }
  }, [client, userId, dropVault, setStatus]);

  // A new user (or sign-out) locks the vault and reloads its record.
  React.useEffect(() => {
    rejectWaiters('signed_out');
    setPrompt(null);
    loadRef.current = load();
    const gen = genRef;
    return () => {
      // Make any read still in flight for the old user drop its result.
      gen.current++;
      dropVault();
    };
  }, [load, rejectWaiters, dropVault]);

  const lock = React.useCallback(() => {
    dropVault();
    if (statusRef.current === 'unlocked') setStatus(recordRef.current ? 'locked' : 'absent');
  }, [dropVault, setStatus]);

  // Auto-lock after inactivity; the short mode also locks when the tab is hidden.
  React.useEffect(() => {
    if (status !== 'unlocked') return;
    const ms = keepUnlocked ? AUTO_LOCK_LONG_MS : AUTO_LOCK_SHORT_MS;
    let timer = setTimeout(lock, ms);
    const bump = () => {
      clearTimeout(timer);
      timer = setTimeout(lock, ms);
    };
    const onVisibility = () => {
      if (!keepUnlocked && document.visibilityState === 'hidden') lock();
    };
    for (const ev of ACTIVITY_EVENTS) window.addEventListener(ev, bump, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimeout(timer);
      for (const ev of ACTIVITY_EVENTS) window.removeEventListener(ev, bump);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [status, keepUnlocked, lock]);

  const requireUser = React.useCallback((): { client: SupabaseClient; userId: string } => {
    if (!client || !userId) throw new SettingsError('signed_out');
    return { client, userId };
  }, [client, userId]);

  const unlock = React.useCallback(
    async (passphrase: string, keep: boolean) => {
      const { userId: uid } = requireUser();
      const record = recordRef.current;
      if (!record) throw new SettingsError('vault_missing');
      let vault: UnlockedVault;
      try {
        vault = await unlockVault(uid, record, passphrase);
      } catch (e) {
        throw toSettingsError(e, 'crypto_failed');
      }
      if (recordRef.current !== record) {
        vault.lock();
        throw new SettingsError('vault_conflict');
      }
      const device = deviceRef.current;
      if (device && !deviceEnrolled) {
        // Enrol the fingerprint unlock after the first passphrase unlock.
        // A failure here is not an unlock failure: the passphrase still works.
        try {
          const blob = await enrollExtraWrap(uid, record, passphrase, device.extra);
          await device.saveBlob(uid, blob);
          setDeviceEnrolled(true);
        } catch {
          /* fall back to passphrase-only on this device */
        }
      }
      acceptVault(vault, keep);
    },
    [requireUser, acceptVault, deviceEnrolled],
  );

  const unlockWithDevice = React.useCallback(
    async (keep: boolean) => {
      const { userId: uid } = requireUser();
      const record = recordRef.current;
      const device = deviceRef.current;
      if (!record) throw new SettingsError('vault_missing');
      if (!device) throw new SettingsError('device_failed');
      try {
        const blob = await device.loadBlob(uid);
        if (!blob) throw new SettingsError('device_failed');
        const vault = await unlockWithExtraWrap(uid, record, blob, device.extra);
        acceptVault(vault, keep);
      } catch {
        // A stale blob (after a vault reset) or a declined fingerprint ends
        // here; the passphrase still works.
        throw new SettingsError('device_failed');
      }
    },
    [requireUser, acceptVault],
  );

  const setup = React.useCallback(
    async (passphrase: string, confirm: string, loginPassword: string, keep: boolean) => {
      const { client: c, userId: uid } = requireUser();
      const problem = checkNewPassphrase(passphrase, confirm, loginPassword);
      if (problem) throw new SettingsError(problem);
      if (recordRef.current) throw new SettingsError('vault_conflict');
      let created: Awaited<ReturnType<typeof createVault>>;
      try {
        created = await createVault(uid, passphrase);
      } catch (e) {
        throw toSettingsError(e, 'crypto_failed');
      }
      try {
        const saved = await saveVaultKey(c, {
          iterations: created.record.iterations,
          salt: created.record.salt,
          wrappedDek: created.record.wrappedDek,
          wrapIv: created.record.wrapIv,
        });
        recordRef.current = toRecord(uid, saved);
      } catch {
        created.vault.lock();
        // Another device may have created a vault meanwhile; show what is stored.
        await load();
        throw new SettingsError('save_failed');
      }
      acceptVault(created.vault, keep);
    },
    [requireUser, acceptVault, load],
  );

  const changePassphrase = React.useCallback(
    async (current: string, next: string, confirm: string, loginPassword: string) => {
      const { client: c, userId: uid } = requireUser();
      const problem = checkNewPassphrase(next, confirm, loginPassword);
      if (problem) throw new SettingsError(problem);
      const record = recordRef.current;
      if (!record) throw new SettingsError('vault_missing');
      let nextRecord: VaultKeyRecord;
      try {
        nextRecord = await vaultChangePassphrase(uid, record, current, next);
      } catch (e) {
        throw toSettingsError(e, 'crypto_failed');
      }
      try {
        const saved = await updateVaultKey(c, record.wrappedDek, {
          iterations: nextRecord.iterations,
          salt: nextRecord.salt,
          wrappedDek: nextRecord.wrappedDek,
          wrapIv: nextRecord.wrapIv,
        });
        recordRef.current = toRecord(uid, saved);
      } catch (e) {
        const err = toSettingsError(e, 'save_failed');
        if (err.code === 'vault_conflict') await load();
        throw err;
      }
    },
    [requireUser, load],
  );

  const resetVault = React.useCallback(async () => {
    const { client: c, userId: uid } = requireUser();
    lock();
    // Logins first: once the key is gone their ciphertext can never be read,
    // and a key with no logins is harmless. Both steps are safe to repeat.
    try {
      await deleteAllBankLogins(c);
      await deleteVaultKey(c);
    } catch {
      throw new SettingsError('reset_failed');
    }
    const device = deviceRef.current;
    if (device) {
      try {
        await device.clearBlob(uid);
      } catch {
        /* a leftover blob fails its key check against any new vault */
      }
    }
    recordRef.current = null;
    setDeviceEnrolled(false);
    setStatus('absent');
  }, [requireUser, lock, setStatus]);

  const requestUnlock = React.useCallback(async (): Promise<UnlockedVault> => {
    await loadRef.current;
    const vault = vaultRef.current;
    if (vault && !vault.isLocked()) return vault;
    const s = statusRef.current;
    if (s === 'signed_out') throw new SettingsError('signed_out');
    if (s === 'error') throw new SettingsError('load_failed');
    return new Promise<UnlockedVault>((resolve, reject) => {
      waitersRef.current.push({ resolve, reject });
      setPrompt(recordRef.current ? 'unlock' : 'setup');
    });
  }, []);

  const openPrompt = React.useCallback(() => {
    const s = statusRef.current;
    if (s === 'locked') setPrompt('unlock');
    else if (s === 'absent') setPrompt('setup');
  }, []);

  const getVault = React.useCallback((): UnlockedVault | null => {
    const v = vaultRef.current;
    return v && !v.isLocked() ? v : null;
  }, []);

  const closePrompt = React.useCallback(() => {
    setPrompt(null);
    rejectWaiters('cancelled');
  }, [rejectWaiters]);

  const value = React.useMemo<VaultContextValue>(
    () => ({
      status,
      deviceEnrolled,
      deviceAvailable: !!deviceUnlock,
      keepUnlocked,
      requestUnlock,
      getVault,
      lock,
      unlock,
      unlockWithDevice,
      setup,
      changePassphrase,
      resetVault,
      reload: load,
      openPrompt,
    }),
    [
      status,
      deviceEnrolled,
      deviceUnlock,
      keepUnlocked,
      requestUnlock,
      getVault,
      lock,
      unlock,
      unlockWithDevice,
      setup,
      changePassphrase,
      resetVault,
      load,
      openPrompt,
    ],
  );
  const dataValue = React.useMemo<DataClientValue>(() => ({ client, userId }), [client, userId]);

  return (
    <DataClientContext.Provider value={dataValue}>
      <VaultContext.Provider value={value}>
        {children}
        <VaultPromptDialog mode={prompt} onClose={closePrompt} />
      </VaultContext.Provider>
    </DataClientContext.Provider>
  );
}
