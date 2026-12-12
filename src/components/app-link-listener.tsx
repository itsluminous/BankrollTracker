"use client";

import * as React from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAppLock } from '@/components/app-lock/app-lock-context';
import { lockOpen } from '@/hooks/use-link-landing';
import { getAppLinksPlugin, type AppLinksPlugin } from '@/lib/app-links/app-links-plugin';
import { routeForLink, setArrival } from '@/lib/app-links/arrival';
import { isNativeApp } from '@/lib/platform';

export interface AppLinkListenerProps {
  signedIn: boolean;
  /** Defaults: isNativeApp() and the app's AppLinks plugin. */
  native?: boolean;
  plugin?: AppLinksPlugin;
}

/**
 * In the Android app: takes the link the app was opened with (or one that arrives while it runs)
 * from the native side, once a user is signed in and the app lock is open, and hands it to the
 * dashboard (arrival.ts), going there first if another page is open. A link that arrives while
 * signed out or locked stays with the native side until then, so it is applied after sign-in or
 * unlock, never under the lock screen. Renders nothing; does nothing in a browser.
 */
export function AppLinkListener({ signedIn, native: nativeProp, plugin: pluginProp }: AppLinkListenerProps) {
  const native = nativeProp ?? isNativeApp();
  const plugin = React.useMemo(() => (native ? (pluginProp ?? getAppLinksPlugin()) : null), [native, pluginProp]);
  const unlocked = lockOpen(useAppLock());
  const router = useRouter();
  const pathname = usePathname();
  const routerRef = React.useRef(router);
  routerRef.current = router;
  const pathRef = React.useRef(pathname);
  pathRef.current = pathname;
  const [signal, setSignal] = React.useState(0);

  React.useEffect(() => {
    if (!plugin) return;
    let live = true;
    let handle: { remove(): Promise<void> | void } | null = null;
    plugin
      .addListener('appLink', () => setSignal((n) => n + 1))
      .then((h) => {
        if (live) handle = h;
        else void h.remove();
      })
      .catch(() => undefined);
    return () => {
      live = false;
      void handle?.remove();
    };
  }, [plugin]);

  React.useEffect(() => {
    if (!plugin || !signedIn || !unlocked) return;
    plugin
      .takePending()
      .then((r) => {
        // Applied even if this component re-rendered meanwhile: the native side gave it up.
        const route = routeForLink(r?.url);
        if (route.kind === 'ignore') return;
        if (route.kind === 'settings') {
          routerRef.current.push('/settings');
          return;
        }
        setArrival(route.kind === 'day' ? { kind: 'day', raw: route.raw } : { kind: 'unknown' });
        if (!isDashboard(pathRef.current)) routerRef.current.push('/');
      })
      .catch(() => undefined);
  }, [plugin, signedIn, unlocked, signal]);

  return null;
}

/** The dashboard's path, with the trailing slash or the export's file name a static host may serve. */
function isDashboard(pathname: string | null): boolean {
  const p = (pathname ?? '/').replace(/\/+$/, '');
  return p === '' || p === '/index.html' || p === '/index';
}
