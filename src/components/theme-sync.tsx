'use client';

import { useEffect } from 'react';
import { SystemBars, SystemBarsStyle } from '@capacitor/core';
import { isNativeApp } from '@/lib/platform';
import { startThemeSync, type ThemeState } from '@/lib/theme';

/**
 * The Android status and navigation bar icons for a theme. Following the
 * system, the bars are left to Android (DEFAULT follows the phone's dark
 * theme, also when it changes); a manual choice sets them explicitly.
 */
export function systemBarsStyleFor(s: ThemeState): SystemBarsStyle {
  if (s.preference === 'system') return SystemBarsStyle.Default;
  return s.theme === 'dark' ? SystemBarsStyle.Dark : SystemBarsStyle.Light;
}

/**
 * Keeps the theme current after hydration (the inline head script set it
 * before the first paint): live system theme changes, and a stored manual
 * choice changed in this page or another tab. Renders nothing.
 */
export function ThemeSync() {
  useEffect(() => {
    const native = isNativeApp();
    return startThemeSync(window, (s) => {
      if (!native) return;
      SystemBars.setStyle({ style: systemBarsStyleFor(s) }).catch(() => undefined);
    });
  }, []);
  return null;
}
