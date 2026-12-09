/**
 * The app lock setting, stored in this browser's (or the Android app's WebView's) localStorage
 * under `bankroll-app-lock`. A preference, not a secret. `enabled` is the Android app's switch,
 * `desktop` the web switch ("Also lock in desktop browsers", off by default); the native window
 * flag (FLAG_SECURE) mirrors `enabled` through AppLockPlugin.setSecureWindow.
 */
export const APP_LOCK_STORAGE_KEY = 'bankroll-app-lock';

/** Immediately, 1, 5 (default) and 15 minutes. */
export const TIMEOUT_CHOICES_MS = [0, 60_000, 300_000, 900_000] as const;
export const DEFAULT_TIMEOUT_MS = 300_000;

export interface AppLockSettings {
  enabled: boolean;
  timeoutMs: number;
  desktop: boolean;
}

export const DEFAULT_SETTINGS: AppLockSettings = { enabled: false, timeoutMs: DEFAULT_TIMEOUT_MS, desktop: false };

/**
 * What the lock starts as when a stored value cannot be read: on, on both platforms. A value is
 * only ever written by this module, so an unreadable one means storage was damaged; opening the
 * app unlocked then would be the fail-open case.
 */
const UNREADABLE: AppLockSettings = { enabled: true, timeoutMs: DEFAULT_TIMEOUT_MS, desktop: true };

function validTimeout(v: unknown): number {
  return typeof v === 'number' && (TIMEOUT_CHOICES_MS as readonly number[]).includes(v) ? v : DEFAULT_TIMEOUT_MS;
}

/** Off when nothing is stored; on when something is stored but cannot be read. Never throws. */
export function readSettings(storage: Pick<Storage, 'getItem'> | null | undefined): AppLockSettings {
  let raw: string | null;
  try {
    raw = storage ? storage.getItem(APP_LOCK_STORAGE_KEY) : null;
  } catch {
    // Storage that throws (blocked, quota) may still hold an "on": fail closed.
    return { ...UNREADABLE };
  }
  if (raw === null) return { ...DEFAULT_SETTINGS };
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== 'object') return { ...UNREADABLE };
    const o = v as Record<string, unknown>;
    if (typeof o.enabled !== 'boolean' || typeof o.desktop !== 'boolean') return { ...UNREADABLE };
    return { enabled: o.enabled, desktop: o.desktop, timeoutMs: validTimeout(o.timeoutMs) };
  } catch {
    return { ...UNREADABLE };
  }
}

/** True when it was saved. */
export function writeSettings(storage: Pick<Storage, 'setItem'> | null | undefined, s: AppLockSettings): boolean {
  if (!storage) return false;
  try {
    storage.setItem(APP_LOCK_STORAGE_KEY, JSON.stringify({ enabled: s.enabled, timeoutMs: validTimeout(s.timeoutMs), desktop: s.desktop }));
    return true;
  } catch {
    return false;
  }
}

/** Whether the lock applies here: the Android switch in the app, the desktop switch in a browser. */
export function lockActive(s: AppLockSettings, native: boolean): boolean {
  return native ? s.enabled : s.desktop;
}

/** The app's localStorage, or null where there is none (static build, a blocked browser). */
export function appStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}
