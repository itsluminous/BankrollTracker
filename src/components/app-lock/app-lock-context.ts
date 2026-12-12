"use client";

import * as React from 'react';
import type { AuthFailure, Availability } from '@/lib/app-lock/authenticator';
import type { AppLockSettings } from '@/lib/app-lock/settings';
import type { AppLockState } from '@/lib/app-lock/machine';

/** How turning the lock on or off ended. Only 'ok' changed anything. */
/** PASSWORD_NEEDED: turning off, the phone has no screen lock any more; the lock screen's password check takes over. */
export type LockChange = 'ok' | AuthFailure | 'UNAVAILABLE' | 'SAVE_FAILED' | 'BUSY' | 'PASSWORD_NEEDED';

export interface AppLockContextValue {
  /** True in the Android app, false in a browser. */
  native: boolean;
  settings: AppLockSettings;
  /** The lock applies here: the Android switch in the app, the desktop switch in a browser. */
  active: boolean;
  status: AppLockState['status'];
  /** The app is in the background, or back but the lock is not yet decided. Absent means false. */
  away?: boolean;
  /** Whether the platform can prompt; null while it is being checked. */
  availability: Availability | null;
  /** Turns this platform's switch on or off. Both need a successful prompt first. */
  setLockOn(on: boolean): Promise<LockChange>;
  /** True when it was saved. */
  setTimeoutMs(ms: number): boolean;
}

export const AppLockContext = React.createContext<AppLockContextValue | null>(null);

/** The app lock, or null outside AppLockProvider (dev previews of other screens, tests). */
export function useAppLock(): AppLockContextValue | null {
  return React.useContext(AppLockContext);
}
