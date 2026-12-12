import { isNativeApp } from '@/lib/platform';

/**
 * The deployed web app. The Android app claims links to this host (App Links:
 * android/app/src/main/AndroidManifest.xml, public/.well-known/assetlinks.json,
 * AppLink.java), so it is a fixed property of the APK, not a build setting.
 */
export const PUBLIC_APP_HOST = 'my-balance-tracker.vercel.app';
export const PUBLIC_APP_ORIGIN = `https://${PUBLIC_APP_HOST}`;

/**
 * The link the Copy button shares for one day: `<origin>/?date=yyyy-MM-dd`.
 * Inside the Android app the page is served from Capacitor's local origin
 * (https://localhost), which means nothing to whoever receives the link, so the
 * public site is used. In a browser it is the site's own origin, so a local or
 * preview deployment links to itself. Only the day goes in: the dashboard's
 * other query parameters (view, editing) are not part of a shared link.
 */
export function shareLinkForDay(day: string): string {
  const origin = isNativeApp() ? PUBLIC_APP_ORIGIN : window.location.origin;
  return `${origin}/?${new URLSearchParams({ date: day }).toString()}`;
}
