import { isNativeApp } from '@/lib/platform';

/**
 * Where Supabase's password-reset email should send the user, or null when a
 * reset cannot complete from here and the caller must refuse it.
 *
 * - Inside the Android app: always null. The client uses PKCE, so the reset's
 *   code verifier is stored in the app WebView's storage, while the email link
 *   opens in the phone's browser, which cannot exchange the code. A reset
 *   started here would send an email whose link never works.
 * - In a browser: NEXT_PUBLIC_APP_URL (the deployed web app) when set at build
 *   time, otherwise the current origin (as before).
 */
export function getPasswordResetRedirect(): string | null {
  if (isNativeApp()) return null;
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) return configured;
  if (typeof window === 'undefined') return null;
  return window.location.origin;
}
