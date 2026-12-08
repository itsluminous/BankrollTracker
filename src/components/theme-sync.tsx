'use client';

import { useEffect, useState } from 'react';
import { getAppThemePlugin } from '@/lib/app-theme-plugin';
import { isNativeApp } from '@/lib/platform';
import { startThemeSync, type ThemeState } from '@/lib/theme';

/**
 * Keeps the theme current after hydration (the inline head script set it
 * before the first paint): live system theme changes, and a manual choice
 * changed in this page or another tab. In the Android app it also tells the
 * activity the choice, so the window and the bars follow it. Renders nothing.
 */
export function ThemeSync() {
  useEffect(() => {
    const native = isNativeApp();
    return startThemeSync(window, (s) => {
      if (!native) return;
      try {
        getAppThemePlugin().setMode({ mode: s.preference }).catch(() => undefined);
      } catch {
        // No plugin: the window and bars keep following the phone, as before.
      }
    });
  }, []);
  return null;
}

/**
 * The current theme and the choice behind it ('system' when none), kept up to
 * date. Before the first effect it reports light/system, as the server render does.
 */
export function useThemeState(): ThemeState {
  const [state, setState] = useState<ThemeState>({ theme: 'light', preference: 'system' });
  useEffect(() => startThemeSync(window, setState), []);
  return state;
}
