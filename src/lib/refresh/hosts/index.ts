/**
 * Picks the refresh host for where the app runs: the native bank WebView in
 * the Android app, or a host that reports "Refresh needs the Android app"
 * in a browser.
 */
import { Capacitor } from '@capacitor/core';
import { isNativeApp } from '../../platform';
import type { BankAdapter } from '../adapter';
import type { Clock } from '../clock';
import type { SecretResolver } from '../secrets';
import { getBankWebViewPlugin, type BankWebViewPlugin } from './bank-webview-plugin';
import { CapacitorRefreshHost, type BankRefreshHost } from './capacitor-host';
import { UnsupportedRefreshHost } from './web-host';

export { CapacitorRefreshHost, OutOfScopeError, BankWebViewError, type BankRefreshHost, type CapacitorRefreshHostOptions } from './capacitor-host';
export { UnsupportedRefreshHost, RefreshNeedsAndroidAppError, isRefreshNeedsAndroidAppError, NEEDS_ANDROID_APP_MESSAGE } from './web-host';
export type { BankViewBounds, ViewInfo, BankWebViewPlugin } from './bank-webview-plugin';

/** True only inside the Android app with the BankWebView plugin, where a refresh can run. */
export function isRefreshAvailable(): boolean {
  if (!isNativeApp()) return false;
  try {
    return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('BankWebView');
  } catch {
    return false;
  }
}

export function createRefreshHost(o: {
  adapters: readonly BankAdapter[];
  secrets: SecretResolver;
  clock?: Clock;
  /** Tests only. */
  plugin?: BankWebViewPlugin;
  native?: boolean;
}): BankRefreshHost {
  const native = o.native ?? isRefreshAvailable();
  if (!native) return new UnsupportedRefreshHost();
  return new CapacitorRefreshHost({ plugin: o.plugin ?? getBankWebViewPlugin(), adapters: o.adapters, secrets: o.secrets, clock: o.clock });
}
