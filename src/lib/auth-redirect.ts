import { isNativeApp } from '@/lib/platform';

/**
 * Where Supabase's password-reset email should send the user.
 *
 * - NEXT_PUBLIC_APP_URL (the deployed web app) when it is set at build time.
 * - Otherwise, in a browser, the current origin (as before).
 * - Otherwise, inside the Android app, null: the app's origin is
 *   https://localhost, which would put a dead link in the email, so the
 *   caller must refuse the reset instead.
 */
export function getPasswordResetRedirect(): string | null {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) return configured;
  if (isNativeApp()) return null;
  if (typeof window === 'undefined') return null;
  return window.location.origin;
}
