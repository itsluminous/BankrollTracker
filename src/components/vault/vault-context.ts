"use client";

import * as React from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ExtraKeyWrap, UnlockedVault } from '@/lib/vault';

export type VaultStatus = 'signed_out' | 'loading' | 'error' | 'absent' | 'locked' | 'unlocked';

/**
 * Seam for the Android biometric unlock. The native plugin will implement it
 * with an Android Keystore key that needs a fingerprint; only an in-memory
 * test double exists now. The blob is opaque and stays on the device.
 */
export interface DeviceUnlock {
  extra: ExtraKeyWrap;
  loadBlob(userId: string): Promise<Uint8Array | null>;
  saveBlob(userId: string, blob: Uint8Array): Promise<void>;
  clearBlob(userId: string): Promise<void>;
}

export interface VaultContextValue {
  status: VaultStatus;
  /** True when a device unlock (fingerprint) is enrolled on this device. */
  deviceEnrolled: boolean;
  deviceAvailable: boolean;
  keepUnlocked: boolean;
  /** Bumped after every reset attempt, so login lists reload even when a reset stops part way. */
  loginsEpoch: number;
  /**
   * The one call the refresh dialog needs: resolves with an unlocked vault,
   * showing the unlock (or first-time setup) dialog when needed. Rejects with
   * SettingsError('cancelled') if the dialog is closed, or 'signed_out'.
   */
  requestUnlock(): Promise<UnlockedVault>;
  /** The vault if it is unlocked now, else null. Never prompts. */
  getVault(): UnlockedVault | null;
  lock(): void;
  unlock(passphrase: string, keepUnlocked: boolean): Promise<void>;
  unlockWithDevice(keepUnlocked: boolean): Promise<void>;
  setup(passphrase: string, confirm: string, loginPassword: string, keepUnlocked: boolean): Promise<void>;
  changePassphrase(current: string, next: string, confirm: string, loginPassword: string): Promise<void>;
  /** Forgotten passphrase: delete every bank login, then the vault key. Balances stay. */
  resetVault(): Promise<void>;
  reload(): Promise<void>;
  /** Open the setup or unlock dialog without waiting for it. */
  openPrompt(): void;
}

export interface DataClientValue {
  client: SupabaseClient | null;
  userId: string | null;
}

export const VaultContext = React.createContext<VaultContextValue | null>(null);
export const DataClientContext = React.createContext<DataClientValue>({ client: null, userId: null });

export function useVault(): VaultContextValue {
  const v = React.useContext(VaultContext);
  if (!v) throw new Error('useVault must be used inside VaultProvider');
  return v;
}

/** The Supabase client and signed-in user id the vault and Settings use. */
export function useDataClient(): DataClientValue {
  return React.useContext(DataClientContext);
}

