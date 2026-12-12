import { PUBLIC_APP_HOST } from './share-link';

/**
 * A link that opened the app or this page, waiting for the dashboard to apply it once the data is
 * loaded and the app lock is open. Module state: it survives soft navigations (a sign-in), not a
 * full reload, which the native side covers by keeping the link until it is taken.
 */
export type Arrival = { kind: 'day'; raw: string | null } | { kind: 'unknown' };

/**
 * Query keys of a Supabase auth redirect (the same list as AppLink.java). A share link carries
 * only date; a URL with one of these belongs to the sign-in flow, not to the link handling.
 */
export const AUTH_QUERY_KEYS = ['code', 'error', 'error_code', 'error_description', 'token_hash', 'access_token', 'refresh_token'] as const;

let pending: Arrival | null = null;
const listeners = new Set<() => void>();

export function setArrival(a: Arrival): void {
  pending = a;
  for (const l of Array.from(listeners)) l();
}

/** The waiting arrival, removed. */
export function takeArrival(): Arrival | null {
  const a = pending;
  pending = null;
  return a;
}

export function subscribeArrival(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** What a link the app was opened with asks for. */
export type LinkRoute = { kind: 'day'; raw: string | null } | { kind: 'settings' } | { kind: 'unknown' } | { kind: 'ignore' };

/**
 * Reads a link handed over by the Android app (AppLinksPlugin): only https links to the public
 * site, and from them only the path and the `date` value. Nothing else in the link (other query
 * values, the fragment) is used, and the app never loads the link itself, so a link cannot send the
 * WebView anywhere. The native side has already sent sign-in links to the browser.
 */
export function routeForLink(url: unknown): LinkRoute {
  if (typeof url !== 'string' || url.length > 4096) return { kind: 'ignore' };
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { kind: 'ignore' };
  }
  if (u.protocol !== 'https:' || u.hostname !== PUBLIC_APP_HOST || u.port !== '' || u.username !== '' || u.password !== '') {
    return { kind: 'ignore' };
  }
  const path = u.pathname.replace(/\/+$/, '');
  if (path === '' || path === '/index.html' || path === '/index') return { kind: 'day', raw: u.searchParams.get('date') };
  if (path === '/settings' || path === '/settings.html') return { kind: 'settings' };
  return { kind: 'unknown' };
}

const NOTICE_KEY = 'bankroll.linkNotice';

/** Set by the web's not-found page before it sends the visitor to the dashboard. */
export function rememberUnknownLink(storage: Storage | null = sessionStorageOrNull()): void {
  try {
    storage?.setItem(NOTICE_KEY, 'unknownLink');
  } catch {
    /* storage refused: the dashboard just opens without the notice */
  }
}

/** True once, after the not-found page sent the visitor here. */
export function takeUnknownLink(storage: Storage | null = sessionStorageOrNull()): boolean {
  try {
    if (storage?.getItem(NOTICE_KEY) !== 'unknownLink') return false;
    storage.removeItem(NOTICE_KEY);
    return true;
  } catch {
    return false;
  }
}

function sessionStorageOrNull(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}
