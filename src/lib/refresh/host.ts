import type { CapturedImage, PageSnapshot, WindowInfo } from './types';
import type { SecretRef } from './secrets';

/**
 * Passed with every fill and click (and with navigate once a bank page is
 * open): the host must refuse (throw PageChangedError, without typing,
 * clicking or navigating) unless the focused window still shows this
 * document from this origin, no navigation started since the snapshot, and
 * no blocker selector matches an element that is rendered (an in-page
 * security prompt that appeared after the snapshot). Rendered means the
 * element or something inside it has a visible, non-zero box on the real
 * layout; a match that is hidden or has no box (an empty wrapper a page keeps
 * in its markup) does not refuse, and any doubt refuses. The check must be atomic with the action, inside the
 * host, and for a fill it must come after the SecretRef is resolved, right
 * before typing, so a redirect at any point before the keystrokes cannot
 * receive a credential. Fill and click must also refuse a target that is not
 * visible and enabled (computed style, not just markup), with TargetRefusedError.
 */
export interface ActGuard {
  origin: string;
  loadId: string;
  /** A navigation started since the snapshot (the user pressed Enter) also refuses the action. */
  navSeq: number;
  /** Selectors of the bank's security prompt: if any matches a rendered element at the moment of acting, refuse. */
  blockers: readonly string[];
}

export class PageChangedError extends Error {
  constructor() {
    super('The bank page changed before the action');
    this.name = 'PageChangedError';
  }
}

/**
 * The host never sent the action: the bank page was not on screen for the
 * person to watch until the host's wait ended, or the run was aborted during
 * that wait (then its name is AbortError, so it counts as the abort). For a
 * fill, no value reached the page and a SecretRef was not resolved; the
 * engine takes back a password submit it counted.
 */
export class NotOnScreenError extends Error {
  constructor(aborted = false) {
    super(aborted ? 'Aborted' : 'The bank page was not on screen');
    this.name = aborted ? 'AbortError' : 'NotOnScreenError';
  }
}

/**
 * The host refused the target itself before acting: it is not on the page (NOT_FOUND), or the real
 * layout does not draw it or it is disabled (NOT_ACTIONABLE: computed display, visibility or
 * opacity, no box). Nothing was typed, clicked or captured, and for a fill a SecretRef was not
 * typed. The engine records the step as layout_changed (the page is not what the adapter
 * expected) and takes back a password submit it counted for that fill.
 */
export class TargetRefusedError extends Error {
  constructor(readonly code: 'NOT_FOUND' | 'NOT_ACTIONABLE') {
    super(`The bank page has no such control showing (${code})`);
    this.name = 'TargetRefusedError';
  }
}

/**
 * The bank's server redirected the window to one of the adapter's maintenance pages (native
 * BANK_MAINTENANCE): the redirect was refused, the bank's site is down, and that window takes no
 * more reads or actions. The step stops as bank_maintenance.
 */
export class BankMaintenanceError extends Error {
  constructor() {
    super('The bank sent its page to its maintenance page');
    this.name = 'BankMaintenanceError';
  }
}

/**
 * The bank page showed a dialog the app does not accept by itself (native PAGE_DIALOG): it was left
 * to the person, and that window takes no more reads or actions. The login stops.
 */
export class PageDialogError extends Error {
  constructor() {
    super('The bank page showed a dialog the app does not answer');
    this.name = 'PageDialogError';
  }
}

/**
 * The host refused a fill (or a login submit) because the page lock was not held, or could not
 * be taken, at the moment of acting: nothing was typed or tapped, and a SecretRef was not typed.
 * The engine takes back a password submit it counted for that fill.
 */
export class PageLockError extends Error {
  /** The native code behind it (NOT_LOCKED, or why the lock could not be taken), for diagnosis. Never a value. */
  constructor(readonly code = 'NOT_LOCKED') {
    super(`The bank page was not locked for the login (${code})`);
    this.name = 'PageLockError';
  }
}

export type WaitCondition =
  /** No navigation in flight in the focused window. */
  | { kind: 'idle' }
  /** The focused window's URL matches. */
  | { kind: 'url'; pattern: RegExp }
  /** An element matching the selector exists in the focused window. */
  | { kind: 'selector'; selector: string }
  /**
   * The text field matching the selector holds at least `minLength` characters (the person typed a
   * CAPTCHA on the bank page). The host reads only whether it does: never the value or its length.
   */
  | { kind: 'filled'; selector: string; minLength: number };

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
 *   `selector` and `filled` waits may run script; a `filled` wait returns only
 *   true or false, never the field's value.
 * - `snapshot`, `fill`, `click`, `captureRect` and `waitFor` may run script in
 *   the page. Selectors and values are DATA: pass them as arguments (for
 *   example JSON-encoded), never by splicing them into script source.
 * - `fill` resolves a SecretRef itself, just before typing, and never returns,
 *   logs or retains the plain value. A SecretRef does not survive a bridge
 *   (it serializes to "[redacted]"): the app-side host resolves it through
 *   the vault and hands the plain value to the native typing call as its
 *   last step, with bridge-argument logging off for that call. So a
 *   SecretUnavailableError from `fill` means nothing was typed (the engine
 *   relies on this to take back a password submit it counted).
 * - Errors must not carry filled values or page HTML.
 * - All calls act on the focused window. New windows opened by the page (the
 *   bank's "open in new tab") must be reported by `windows` and must not be
 *   followed automatically; the engine decides.
 */
export interface RefreshHost {
  snapshot(signal?: AbortSignal): Promise<PageSnapshot>;
  fill(selector: string, value: string | SecretRef, guard: ActGuard, signal?: AbortSignal): Promise<void>;
  click(selector: string, guard: ActGuard, signal?: AbortSignal): Promise<void>;
  navigate(url: string, guard: ActGuard | null, signal?: AbortSignal): Promise<void>;
  /** Resolves true when the condition holds, false on timeout. */
  waitFor(condition: WaitCondition, timeoutMs: number, signal?: AbortSignal): Promise<boolean>;
  captureRect(selector: string, signal?: AbortSignal): Promise<CapturedImage>;
  /** All open bank windows, in the order they were opened. */
  windows(signal?: AbortSignal): Promise<WindowInfo[]>;
  focusWindow(windowId: string, signal?: AbortSignal): Promise<void>;
  /** Shows or hides the bank page to the user. */
  setVisible(visible: boolean): Promise<void>;
  /**
   * The login lock, on a host whose bank page the person can use while automation runs (the
   * Android app shares it). The engine takes it (true) before it types any credential, CAPTCHA or
   * OTP and keeps it until the page answered the submit, then releases it (false), also when the
   * step fails or is aborted. While it is held nothing the person does may reach the page, so no
   * keystroke of theirs can mix into a value the app types. Taking it must resolve only once the
   * page is closed to the person; when it rejects, the engine types nothing. A host whose page the
   * person never uses (the tests' fake host) may leave it out.
   */
  setPageLock?(locked: boolean, signal?: AbortSignal): Promise<void>;
}
