import { Capacitor } from '@capacitor/core';

/**
 * True when the code runs inside the Capacitor Android app (the bundled
 * static export), false in a normal browser, during the static build and in
 * tests. Never throws.
 */
export function isNativeApp(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}
