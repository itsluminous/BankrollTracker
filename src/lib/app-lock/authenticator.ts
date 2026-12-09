/**
 * What the app lock asks of the platform: the Android app's AppLock plugin
 * (android/app/src/main/java/com/itsluminous/bankroll/applock) or, in a browser, a platform
 * authenticator (web-authenticator.ts). Every wrapper here fails closed: only a well-formed
 * `{ ok: true }` from the platform counts as unlocked; anything else, a throw included, is a
 * failure with a reason.
 */
import { registerPlugin } from '@capacitor/core';

export type AuthFailure = 'CANCELLED' | 'LOCKOUT' | 'NO_SCREEN_LOCK' | 'ERROR';
export type AuthResult = { ok: true } | { ok: false; reason: AuthFailure };
export type Availability = { available: true } | { available: false; reason: 'NO_SCREEN_LOCK' | 'UNSUPPORTED' };

export interface PromptText {
  title: string;
  subtitle: string;
}

export interface AppLockAuthenticator {
  isAvailable(): Promise<Availability>;
  authenticate(text: PromptText): Promise<AuthResult>;
  /** Sets FLAG_SECURE on the Android window and stores it for the next launch; true when done. A browser has none: true. */
  setSecureWindow(enabled: boolean): Promise<boolean>;
}

/** The native plugin's raw shape (AppLockPlugin.java). */
export interface AppLockNativePlugin {
  isAvailable(): Promise<{ available?: unknown; reason?: unknown }>;
  authenticate(o: PromptText): Promise<{ ok?: unknown }>;
  setSecureWindow(o: { enabled: boolean }): Promise<void>;
}

const FAILURES: readonly AuthFailure[] = ['CANCELLED', 'LOCKOUT', 'NO_SCREEN_LOCK', 'ERROR'];

/** The failure for a rejection: its `code` when it is one of the plugin's, else ERROR. */
export function failureOf(e: unknown): AuthFailure {
  const code = e && typeof e === 'object' ? (e as { code?: unknown }).code : undefined;
  return typeof code === 'string' && (FAILURES as readonly string[]).includes(code) ? (code as AuthFailure) : 'ERROR';
}

/** Wraps the native plugin so that nothing but a resolved `{ ok: true }` unlocks. */
export function nativeAuthenticator(plugin: AppLockNativePlugin): AppLockAuthenticator {
  return {
    async isAvailable() {
      try {
        const r = await plugin.isAvailable();
        if (r && r.available === true) return { available: true };
        return { available: false, reason: r && r.reason === 'NO_SCREEN_LOCK' ? 'NO_SCREEN_LOCK' : 'UNSUPPORTED' };
      } catch {
        return { available: false, reason: 'UNSUPPORTED' };
      }
    },
    async authenticate(text) {
      try {
        const r = await plugin.authenticate(text);
        return r && r.ok === true ? { ok: true } : { ok: false, reason: 'ERROR' };
      } catch (e) {
        return { ok: false, reason: failureOf(e) };
      }
    },
    async setSecureWindow(enabled) {
      try {
        await plugin.setSecureWindow({ enabled });
        return true;
      } catch {
        return false;
      }
    },
  };
}

let native: AppLockAuthenticator | null = null;

/** The Android app's authenticator, registered on first use. */
export function getNativeAuthenticator(): AppLockAuthenticator {
  native ??= nativeAuthenticator(registerPlugin<AppLockNativePlugin>('AppLock'));
  return native;
}
