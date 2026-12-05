import type { CapturedImage, PageSnapshot, WindowInfo } from './types';
import type { SecretRef } from './secrets';

/**
 * Passed with every fill and click: the host must refuse (throw
 * PageChangedError, without typing or clicking) unless the focused window
 * still shows this document from this origin. The check must be atomic with
 * the action, inside the host, and for a fill it must come after the
 * SecretRef is resolved, right before typing, so a redirect at any point
 * before the keystrokes cannot receive a credential.
 */
export interface ActGuard {
  origin: string;
  loadId: string;
}

export class PageChangedError extends Error {
  constructor() {
    super('The bank page changed before the action');
    this.name = 'PageChangedError';
  }
}

export type WaitCondition =
  /** No navigation in flight in the focused window. */
  | { kind: 'idle' }
  /** The focused window's URL matches. */
  | { kind: 'url'; pattern: RegExp }
  /** An element matching the selector exists in the focused window. */
  | { kind: 'selector'; selector: string };

/**
 * The abstract browser surface the engine drives. The Android WebView plugin
 * implements it on the phone; testing/fake-host.ts implements it in tests.
 *
 * Contract for implementers:
 * - `windows`, `navigate`, `focusWindow` and `setVisible` must not inject
 *   script into the bank page. In `user_types` login mode the engine uses only
 *   these until the adapter sees a post-login URL, so the bank's login page
 *   sees an untouched browser.
 * - `waitFor` with `idle` or `url` must also be native (page-load callbacks
 *   and the WebView URL, no script). `idle` must report a navigation that has
 *   started but not finished as not idle (the accidental-Enter case). Only
 *   `selector` waits may run script.
 * - `snapshot`, `fill`, `click`, `captureRect` and `waitFor` may run script in
 *   the page. Selectors and values are DATA: pass them as arguments (for
 *   example JSON-encoded), never by splicing them into script source.
 * - `fill` resolves a SecretRef itself, just before typing, and never returns,
 *   logs or retains the plain value.
 * - Errors must not carry filled values or page HTML.
 * - All calls act on the focused window. New windows opened by the page (the
 *   bank's "open in new tab") must be reported by `windows` and must not be
 *   followed automatically; the engine decides.
 */
export interface RefreshHost {
  snapshot(signal?: AbortSignal): Promise<PageSnapshot>;
  fill(selector: string, value: string | SecretRef, guard: ActGuard, signal?: AbortSignal): Promise<void>;
  click(selector: string, guard: ActGuard, signal?: AbortSignal): Promise<void>;
  navigate(url: string, signal?: AbortSignal): Promise<void>;
  /** Resolves true when the condition holds, false on timeout. */
  waitFor(condition: WaitCondition, timeoutMs: number, signal?: AbortSignal): Promise<boolean>;
  captureRect(selector: string, signal?: AbortSignal): Promise<CapturedImage>;
  /** All open bank windows, in the order they were opened. */
  windows(signal?: AbortSignal): Promise<WindowInfo[]>;
  focusWindow(windowId: string, signal?: AbortSignal): Promise<void>;
  /** Shows or hides the bank page to kupraki. */
  setVisible(visible: boolean): Promise<void>;
}
