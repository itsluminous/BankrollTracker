/**
 * The native BankWebView Capacitor plugin (android/app/src/main/java/com/
 * itsluminous/bankroll/bankwebview). Only CapacitorRefreshHost talks to it.
 *
 * Every rejection carries a fixed `code` (see NativeErrorCode) and a message
 * equal to the code, never a value, URL or page text.
 */
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export type NativeErrorCode =
  | 'PAGE_CHANGED'
  | 'OUT_OF_SCOPE'
  | 'NOT_FOUND'
  | 'NOT_ACTIONABLE'
  | 'BAD_SELECTOR'
  | 'BAD_ARGUMENT'
  | 'NO_WINDOW'
  | 'NOT_VISIBLE'
  | 'TOO_LARGE'
  | 'CAPTURE_FAILED'
  | 'SCRIPT_ERROR'
  | 'BUSY'
  | 'CLOSED'
  | 'NOT_LOCKED'
  | 'ISOLATION_UNAVAILABLE'
  | 'SESSION_FAILED'
  // The page showed an alert, confirm or prompt the app did not accept (only a bank's known notice is
  // accepted); every later read or action in that window is refused, and the engine records page_dialog and stops the login.
  | 'PAGE_DIALOG'
  // The window's page was redirected to one of the session's maintenance pages (setScope) and the
  // redirect was refused: the bank's site is down. Every later read or action there is refused.
  | 'BANK_MAINTENANCE'
  | 'SMS_UNAVAILABLE'
  | 'SMS_DECLINED'
  | 'SMS_TIMEOUT'
  | 'SMS_NO_CODE'
  | 'SMS_CANCELLED';

export interface NativeGuard {
  origin: string;
  loadId: string;
  navSeq: number;
  blockers: string[];
}

export interface NativeSnapshot {
  windowId: string;
  loadId: string;
  navSeq: number;
  url: string;
  title: string;
  html: string;
}

export interface NativeWindow {
  id: string;
  url: string;
  title: string;
  loadId: string;
  navSeq: number;
  focused: boolean;
  /** Present (true) only for a window whose redirect to a maintenance page was refused. */
  maintenance?: boolean;
}

/** Native facts about the bank view: which layout the bank is likely to serve. */
export interface ViewInfo {
  layout: 'mobile' | 'desktop';
  mobileUserAgent: boolean;
  /** CSS px of the bank view. */
  width: number;
  height: number;
  orientation: 'portrait' | 'landscape';
}

/**
 * A rectangle in CSS px of the app's own WebView. With `page`, the rectangle
 * is only the visible part of the bank page, which keeps its full size at
 * offset (offsetX, offsetY) inside it (0 or less: the part cut off above or
 * left): the bank page is cut, not laid out again.
 */
export interface BankViewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  page?: { offsetX: number; offsetY: number; width: number; height: number };
}

export interface BankWebViewPlugin {
  /**
   * Opens a new login session limited to the adapter's exact https origins.
   * Every call destroys the previous session's windows and requests the clear
   * of its cookies and web storage. Each session has its own WebView profile,
   * created new, and the call resolves only once it is ready, so the first
   * navigation sees nothing of an earlier login. The app's own WebView is never touched.
   * Rejects, with no bank open, ISOLATION_UNAVAILABLE when the phone's
   * WebView cannot keep sessions apart, or SESSION_FAILED when the new
   * session could not be created. `maintenancePages` (https URLs, at most 8, outside `origins`):
   * the bank's own maintenance pages; a refused redirect to one (same origin and path) marks its
   * window (NativeWindow.maintenance) and every later read or action there fails BANK_MAINTENANCE.
   * Rejected BAD_ARGUMENT when an entry is not such a URL.
   */
  setScope(o: { origins: string[]; maintenancePages?: string[] }): Promise<void>;
  navigate(o: { url: string; guard?: NativeGuard }): Promise<void>;
  snapshot(): Promise<NativeSnapshot>;
  /** Refused NOT_LOCKED, before anything is typed, unless the login lock is held (setLoginLock). */
  fill(o: { selector: string; value: string; guard: NativeGuard }): Promise<void>;
  /** With requireLock (a login's submit), refused NOT_LOCKED, before tapping, unless the login lock is held. */
  click(o: { selector: string; guard: NativeGuard; requireLock?: boolean }): Promise<void>;
  waitIdle(o: { timeoutMs: number }): Promise<{ ok: boolean }>;
  waitSelector(o: { selector: string; timeoutMs: number }): Promise<{ ok: boolean }>;
  /** Until the text field holds at least minLength (1-64) characters; only ok crosses, never the value. */
  waitFilled(o: { selector: string; minLength: number; timeoutMs: number }): Promise<{ ok: boolean }>;
  /** Ends every running idle, selector or filled wait (each resolves {ok:false}), so an aborted wait stops scripting the page. */
  cancelWaits(): Promise<void>;
  /**
   * The element's part of the bank page as drawn on screen, as a PNG. Refused CAPTURE_FAILED when
   * the copy is all one colour (nothing of the picture was drawn there), so it is never shown as a
   * blank box; the engine then has the person read the CAPTCHA on the page.
   */
  captureRect(o: { selector: string }): Promise<{ mime: string; base64: string; width: number; height: number }>;
  windows(): Promise<{ windows: NativeWindow[] }>;
  focusWindow(o: { windowId: string }): Promise<void>;
  closeWindow(o: { windowId: string }): Promise<void>;
  setVisible(o: { visible: boolean }): Promise<void>;
  setBounds(o: BankViewBounds | { reset: true }): Promise<void>;
  /**
   * Watch-only (false): touches stop at the bank page and it cannot take
   * focus. true lets the person use it. Script fill and click are unaffected.
   * Watch-only is the default, and again after close().
   */
  setInteractive(o: { interactive: boolean }): Promise<void>;
  /**
   * The login lock. While it is held no touch, key or Back reaches the bank page, whatever
   * setInteractive says (a touch in progress is cancelled, a bank field loses focus and the
   * keyboard closes), and only while it is held does fill type. Taking it resolves once the page
   * is closed to the person, after the keyboard's last text landed. Released by false and by close().
   */
  setLoginLock(o: { locked: boolean }): Promise<void>;
  viewInfo(): Promise<ViewInfo>;
  /**
   * Whether fill, click and a guarded navigate would act now: the bank page is
   * shown and big enough on screen to watch. Carries no value; the host asks
   * before it resolves a credential.
   */
  onScreen(): Promise<{ onScreen: boolean }>;
  /** Closes every bank window and ends the login session (its cookies and web storage are cleared). */
  close(): Promise<void>;
  /**
   * The app's own page took the focus for an in-app OTP or CAPTCHA box: the app WebView takes the
   * input focus (a bank field that had it loses it) and the soft keyboard opens on the app's field.
   * Carries no value. takeFocus false: only when the app WebView still has the input focus.
   * Optional: the fakes in tests leave it out.
   */
  showAppKeyboard?(opts: { takeFocus: boolean }): Promise<void>;
  /** Resolves with the code after the person taps Allow on the SMS consent sheet. */
  startSmsConsent(): Promise<{ code: string }>;
  cancelSmsConsent(): Promise<void>;
  /**
   * Native events of the bank windows (windowId, plus for the refresh log: navigationBlocked's
   * maintenance flag and netError's WebViewClient ERROR_* code). Never a URL or page content.
   */
  addListener?(event: string, fn: (data: Record<string, unknown>) => void): Promise<PluginListenerHandle>;
}

let plugin: BankWebViewPlugin | null = null;

/** The native plugin, registered on first use. */
export function getBankWebViewPlugin(): BankWebViewPlugin {
  plugin ??= registerPlugin<BankWebViewPlugin>('BankWebView');
  return plugin;
}
