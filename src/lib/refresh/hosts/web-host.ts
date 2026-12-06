/**
 * The refresh runs only in the Android app, where the bank page is a native
 * WebView. In a browser every host call fails with this error, so the UI can
 * say so plainly instead of showing a generic failure.
 */
import type { RefreshHost } from '../host';
import type { CapturedImage, PageSnapshot, WindowInfo } from '../types';
import type { BankRefreshHost } from './capacitor-host';
import type { ViewInfo } from './bank-webview-plugin';

export const NEEDS_ANDROID_APP_MESSAGE = 'Refresh needs the Android app';

export class RefreshNeedsAndroidAppError extends Error {
  constructor() {
    super(NEEDS_ANDROID_APP_MESSAGE);
    this.name = 'RefreshNeedsAndroidAppError';
  }
}

export function isRefreshNeedsAndroidAppError(e: unknown): e is RefreshNeedsAndroidAppError {
  return e instanceof Error && e.name === 'RefreshNeedsAndroidAppError';
}

const refuse = async (): Promise<never> => {
  throw new RefreshNeedsAndroidAppError();
};

/** Host for the web app: nothing can run. */
export class UnsupportedRefreshHost implements BankRefreshHost, RefreshHost {
  snapshot(): Promise<PageSnapshot> {
    return refuse();
  }
  fill(): Promise<void> {
    return refuse();
  }
  click(): Promise<void> {
    return refuse();
  }
  navigate(): Promise<void> {
    return refuse();
  }
  waitFor(): Promise<boolean> {
    return refuse();
  }
  captureRect(): Promise<CapturedImage> {
    return refuse();
  }
  windows(): Promise<WindowInfo[]> {
    return refuse();
  }
  focusWindow(): Promise<void> {
    return refuse();
  }
  setVisible(): Promise<void> {
    return refuse();
  }
  viewInfo(): Promise<ViewInfo> {
    return refuse();
  }
  setBounds(): Promise<void> {
    return refuse();
  }
  setInteractive(): Promise<void> {
    return refuse();
  }
  setPageLock(): Promise<void> {
    return refuse();
  }
  smsCode(): Promise<string | null> {
    return refuse();
  }
  close(): Promise<void> {
    return refuse();
  }
}
