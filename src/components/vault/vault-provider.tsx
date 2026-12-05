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
  const [loginsEpoch, setLoginsEpoch] = React.useState(0);
  const [deviceEnrolled, setDeviceEnrolled] = React.useState(false);

  const statusRef = React.useRef(status);
  const recordRef = React.useRef<VaultKeyRecord | null>(null);
  const vaultRef = React.useRef<UnlockedVault | null>(null);
  const waitersRef = React.useRef<Waiter[]>([]);
  const loadRef = React.useRef<Promise<void>>(Promise.resolve());
  const genRef = React.useRef(0);
  /** Unlock or setup calls in flight; the prompt cannot be dismissed while > 0. */
  const busyRef = React.useRef(0);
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

  const runLoad = React.useCallback((): Promise<void> => {
    const p = load();
    loadRef.current = p;
    return p;
  }, [load]);

  // A new user (or sign-out) locks the vault and reloads its record.
  React.useEffect(() => {
    rejectWaiters('signed_out');
    setPrompt(null);
    runLoad();
    const gen = genRef;
    return () => {
      // Make any read still in flight for the old user drop its result.
      gen.current++;
      dropVault();
    };
  }, [runLoad, rejectWaiters, dropVault]);

  const lock = React.useCallback(() => {
    dropVault();
    if (statusRef.current === 'unlocked') setStatus(recordRef.current ? 'locked' : 'absent');
  }, [dropVault, setStatus]);

  // Auto-lock after inactivity; the short mode also locks when the tab is hidden.
  React.useEffect(() => {
    if (status !== 'unlocked') return;
    const ms = keepUnlocked ? AUTO_LOCK_LONG_MS : AUTO_LOCK_SHORT_MS;
    // Timers can be frozen while the page is in the background (mobile
    // browsers, the Android WebView, a sleeping laptop), so the timer is only a
    // fast path: on return to the page the idle time is checked by the clock.
    let lastActivity = Date.now();
    const lockIfIdle = () => {
      if (Date.now() - lastActivity >= ms) lock();
    };
    let timer = setTimeout(lock, ms);
    const bump = () => {
      lastActivity = Date.now();
      clearTimeout(timer);
      timer = setTimeout(lock, ms);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (!keepUnlocked) lock();
      } else {
        lockIfIdle();
      }
    };
    for (const ev of ACTIVITY_EVENTS) window.addEventListener(ev, bump, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', lockIfIdle);
    window.addEventListener('pageshow', lockIfIdle);
    return () => {
      clearTimeout(timer);
      for (const ev of ACTIVITY_EVENTS) window.removeEventListener(ev, bump);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', lockIfIdle);
      window.removeEventListener('pageshow', lockIfIdle);
    };
  }, [status, keepUnlocked, lock]);

  const requireUser = React.useCallback((): { client: SupabaseClient; userId: string } => {
    if (!client || !userId) throw new SettingsError('signed_out');
    return { client, userId };
  }, [client, userId]);

  /** Throws vault_conflict (after locking `vault`) when the user or record changed meanwhile. */
  const assertCurrent = React.useCallback((gen: number, vault?: UnlockedVault) => {
    if (gen !== genRef.current) {
      vault?.lock();
      throw new SettingsError('vault_conflict');
    }
  }, []);

  const unlock = React.useCallback(
    async (passphrase: string, keep: boolean) => {
      const { userId: uid } = requireUser();
      const gen = genRef.current;
      const record = recordRef.current;
      if (!record) throw new SettingsError('vault_missing');
      busyRef.current++;
      try {
        let vault: UnlockedVault;
        try {
          vault = await unlockVault(uid, record, passphrase);
        } catch (e) {
          throw toSettingsError(e, 'crypto_failed');
        }
        assertCurrent(gen, vault);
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
        assertCurrent(gen, vault);
        acceptVault(vault, keep);
      } finally {
        busyRef.current--;
      }
    },
    [requireUser, acceptVault, assertCurrent, deviceEnrolled],
  );

  const unlockWithDevice = React.useCallback(
    async (keep: boolean) => {
      const { userId: uid } = requireUser();
      const record = recordRef.current;
      const device = deviceRef.current;
      if (!record) throw new SettingsError('vault_missing');
      if (!device) throw new SettingsError('device_failed');
      const gen = genRef.current;
      busyRef.current++;
      let vault: UnlockedVault;
      try {
        const blob = await device.loadBlob(uid);
        if (!blob) throw new SettingsError('device_failed');
        vault = await unlockWithExtraWrap(uid, record, blob, device.extra);
      } catch {
        // A stale blob (after a vault reset) or a declined fingerprint ends
        // here; the passphrase still works, and the next passphrase unlock
        // enrols a fresh blob in place of the stale one.
        busyRef.current--;
        if (gen === genRef.current) setDeviceEnrolled(false);
        throw new SettingsError('device_failed');
      }
      try {
        assertCurrent(gen, vault);
        acceptVault(vault, keep);
      } finally {
        busyRef.current--;
      }
    },
    [requireUser, acceptVault, assertCurrent],
  );

  const setup = React.useCallback(
    async (passphrase: string, confirm: string, loginPassword: string, keep: boolean) => {
      const { client: c, userId: uid } = requireUser();
      const problem = checkNewPassphrase(passphrase, confirm, loginPassword);
      if (problem) throw new SettingsError(problem);
      if (recordRef.current) throw new SettingsError('vault_conflict');
      const gen = genRef.current;
      busyRef.current++;
      try {
        let created: Awaited<ReturnType<typeof createVault>>;
        try {
          created = await createVault(uid, passphrase);
        } catch (e) {
          throw toSettingsError(e, 'crypto_failed');
        }
        // A different user must never save this user's key under their session.
        assertCurrent(gen, created.vault);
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
          // Another device may have created a vault meanwhile; show what is stored,
          // and switch an open prompt to unlock if a vault now exists.
          await runLoad();
          setPrompt((p) => (p === null ? p : recordRef.current ? 'unlock' : 'setup'));
          throw new SettingsError('save_failed');
        }
        assertCurrent(gen, created.vault);
        acceptVault(created.vault, keep);
      } finally {
        busyRef.current--;
      }
    },
    [requireUser, acceptVault, assertCurrent, runLoad],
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
        if (err.code === 'vault_conflict') await runLoad();
        throw err;
      }
    },
    [requireUser, runLoad],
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
    } finally {
      // Some logins may be gone even when a later step failed.
      setLoginsEpoch((n) => n + 1);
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
    // Escape or a click outside while an unlock runs would cancel waiters that
    // the unlock is about to satisfy; ignore it until the call settles.
    if (busyRef.current > 0) return;
    setPrompt(null);
    rejectWaiters('cancelled');
  }, [rejectWaiters]);

  const value = React.useMemo<VaultContextValue>(
    () => ({
      status,
      deviceEnrolled,
      deviceAvailable: !!deviceUnlock,
      keepUnlocked,
      loginsEpoch,
      requestUnlock,
      getVault,
      lock,
      unlock,
      unlockWithDevice,
      setup,
      changePassphrase,
      resetVault,
      reload: runLoad,
      openPrompt,
    }),
    [
      status,
      deviceEnrolled,
      deviceUnlock,
      keepUnlocked,
      loginsEpoch,
      requestUnlock,
      getVault,
      lock,
      unlock,
      unlockWithDevice,
      setup,
      changePassphrase,
      resetVault,
      runLoad,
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
