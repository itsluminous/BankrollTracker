/**
 * RefreshHost over the native BankWebView plugin (Android app only).
 *
 * - Allowed origins: the engine opens a bank only with navigate(loginUrl,
 *   null). The host finds the adapter whose `origins` contain that URL's
 *   origin and locks the native scope to exactly those origins. A URL that
 *   matches no adapter is refused before anything reaches the plugin.
 * - Login sessions: that same setScope opens a new native login session
 *   (empty cookies and web storage, previous login's windows closed) before
 *   the login page loads, so a second login of the same bank cannot reuse
 *   the first login's bank session. Until it succeeds nothing is in scope.
 * - Credentials: a SecretRef is resolved here, after every check the host can
 *   make, and the plain value goes only into the one native fill call. It is
 *   never logged, returned or kept. Bridge logging is off in
 *   capacitor.config.ts.
 * - Errors carry only a fixed code.
 * - Not on screen: native refuses fill, click and a guarded navigate with
 *   NOT_VISIBLE, before acting, while the bank page is hidden or too small
 *   for the person to watch (the Refresh dialog closed, or the page scrolled
 *   out of it). Before each of them the host asks native onScreen() (no
 *   value crosses) and waits for the page to be shown again, so automation
 *   pauses instead of failing the step, and a credential is resolved only
 *   once the page is on screen. A refusal in the moment between the check
 *   and the call waits again. If the wait ends (visibleWaitMs) or the run is
 *   aborted during it, NotOnScreenError: nothing was sent.
 * - Missing or undrawn target: native refuses fill, click and captureRect with
 *   NOT_FOUND or NOT_ACTIONABLE before acting; the host reports TargetRefusedError.
 * - Login lock: the person may use the bank page while automation runs (the
 *   Refresh screen shares it), so nothing the app types may meet a keystroke
 *   of theirs. The engine holds the lock (setPageLock) from before the first
 *   credential, CAPTCHA or OTP it types until the page answered the submit.
 *   Every fill also takes it itself for its own length (a no-op inside the
 *   engine's), and native types only while it is held (NOT_LOCKED otherwise),
 *   so no fill can ever run on an open page. A click made while the lock is
 *   held (the submit) is marked requireLock, so native refuses it if the lock
 *   was lost in between (a session closed). Native cannot tell a submit from
 *   a read-time click by itself, so that the submit is made inside the lock
 *   rests on the engine (engine-page-lock tests); the fill is enforced natively.
 */
import type { BankAdapter } from '../adapter';
import { abortError, isAbortError, systemClock, type Clock } from '../clock';
import { BankMaintenanceError, NotOnScreenError, PageChangedError, PageDialogError, PageLockError, TargetRefusedError, type ActGuard, type RefreshHost, type WaitCondition } from '../host';
import { isSecretRef, type SecretRef, type SecretResolver } from '../secrets';
import type { CapturedImage, PageSnapshot, WindowInfo } from '../types';
import type { BankViewBounds, BankWebViewPlugin, NativeGuard, ViewInfo } from './bank-webview-plugin';

/** What the Refresh screens use on top of the engine's RefreshHost. */
export interface BankRefreshHost extends RefreshHost {
  /** Which layout the bank is likely to serve on this phone. */
  viewInfo(): Promise<ViewInfo>;
  /** Places the bank page; null restores the default (bank page above a strip of the app). */
  setBounds(bounds: BankViewBounds | null): Promise<void>;
  /** Watch-only (false) or the person's to use (true): the Refresh screen shares the page with the person. */
  setInteractive(interactive: boolean): Promise<void>;
  /** The login lock (RefreshHost.setPageLock); this host always has it. */
  setPageLock(locked: boolean, signal?: AbortSignal): Promise<void>;
  /**
   * Offers the SMS User Consent sheet. Resolves the code when the person
   * taps Allow, or null when SMS autofill is unavailable, declined, timed out
   * or aborted. Never throws for those: typing the code stays available.
   */
  smsCode(signal?: AbortSignal): Promise<string | null>;
  /** Closes every bank window and ends the login session (its cookies and web storage are cleared). */
  close(): Promise<void>;
}

export class OutOfScopeError extends Error {
  constructor() {
    super('That address is not one of the bank pages this refresh may open');
    this.name = 'OutOfScopeError';
  }
}

/** Any other native failure. The message names only the code. */
export class BankWebViewError extends Error {
  constructor(readonly code: string) {
    super(`Bank page operation failed (${code})`);
    this.name = 'BankWebViewError';
  }
}

export interface CapacitorRefreshHostOptions {
  plugin: BankWebViewPlugin;
  adapters: readonly BankAdapter[];
  secrets: SecretResolver;
  clock?: Clock;
  /** How often a URL wait re-reads the native window URL. */
  urlPollMs?: number;
  /** How long a snapshot refused mid-load waits for the load to end before reading again. */
  snapshotSettleMs?: number;
  /** How long, in total, idle waits treat a focused tab still on about:blank as loading. */
  newTabBlankMs?: number;
  /** How long fill, click and a guarded navigate wait for a hidden bank page to be shown again. */
  visibleWaitMs?: number;
  /** How often they try again while waiting. */
  visiblePollMs?: number;
}

const SMS_CODES = new Set(['SMS_UNAVAILABLE', 'SMS_DECLINED', 'SMS_TIMEOUT', 'SMS_NO_CODE', 'SMS_CANCELLED', 'BUSY']);

function codeOf(e: unknown): string {
  const c = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
  return typeof c === 'string' && /^[A-Z_]{2,40}$/.test(c) ? c : 'UNKNOWN';
}

/**
 * A native rejection as an engine error. The native message is never reused. NOT_FOUND and
 * NOT_ACTIONABLE come only from the fill, click and capture scripts, which return them before
 * touching the page: the target is missing or the real layout does not draw it (TargetRefusedError).
 */
function mapError(e: unknown): Error {
  if (isAbortError(e)) return e as Error;
  if (e instanceof PageChangedError || e instanceof OutOfScopeError || e instanceof BankWebViewError || e instanceof TargetRefusedError || e instanceof PageLockError || e instanceof PageDialogError || e instanceof BankMaintenanceError) return e;
  const code = codeOf(e);
  if (code === 'PAGE_CHANGED') return new PageChangedError();
  if (code === 'OUT_OF_SCOPE') return new OutOfScopeError();
  if (code === 'NOT_FOUND' || code === 'NOT_ACTIONABLE') return new TargetRefusedError(code);
  // Native refuses a fill or a marked submit before acting unless the login lock is held.
  if (code === 'NOT_LOCKED') return new PageLockError();
  // The page showed a dialog native did not accept (only a bank's known notice is accepted).
  if (code === 'PAGE_DIALOG') return new PageDialogError();
  // A redirect to the bank's own maintenance page was refused there: the bank's site is down.
  if (code === 'BANK_MAINTENANCE') return new BankMaintenanceError();
  return new BankWebViewError(code);
}

function check(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

/** Rejects with an AbortError as soon as `signal` aborts; the native call itself runs to its own end. */
function untilAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}

/** The https origin of a URL, or null. */
function httpsOrigin(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
}

function toNative(g: ActGuard): NativeGuard {
  return { origin: g.origin, loadId: g.loadId, navSeq: g.navSeq, blockers: [...g.blockers] };
}

export class CapacitorRefreshHost implements BankRefreshHost {
  private readonly plugin: BankWebViewPlugin;
  private readonly adapters: readonly BankAdapter[];
  private readonly secrets: SecretResolver;
  private readonly clock: Clock;
  private readonly urlPollMs: number;
  private readonly snapshotSettleMs: number;
  private readonly newTabBlankMs: number;
  private readonly visibleWaitMs: number;
  private readonly visiblePollMs: number;
  /** When each window was first seen blank by an idle wait (bounds the wait for a tab that never loads). */
  private readonly blankSince = new Map<string, number>();
  /** Origins of the bank currently open, set by navigate(url, null). */
  private scope: readonly string[] | null = null;
  /** How many holders the login lock has (the engine's section, a fill's own); native holds it while above 0. */
  private lockDepth = 0;

  constructor(o: CapacitorRefreshHostOptions) {
    this.plugin = o.plugin;
    this.adapters = o.adapters;
    this.secrets = o.secrets;
    this.clock = o.clock ?? systemClock;
    this.urlPollMs = o.urlPollMs ?? 250;
    // Both match the engine's defaults: one settleMs (15 s) to read again, and
    // the engine's own about:blank tolerance: the idle wait after focusing a
    // new tab plus three in read(), four settle waits (60 s).
    this.snapshotSettleMs = o.snapshotSettleMs ?? 15_000;
    this.newTabBlankMs = o.newTabBlankMs ?? 60_000;
    this.visibleWaitMs = o.visibleWaitMs ?? 120_000;
    this.visiblePollMs = o.visiblePollMs ?? 500;
  }

  /**
   * Runs an action once the bank page is on screen (native onScreen()),
   * waiting up to visibleWaitMs. An action native still refuses NOT_VISIBLE
   * (hidden in between; refused before acting) waits again. Every other
   * outcome returns or throws at once. NotOnScreenError when the wait ends or
   * is aborted: the action was never sent.
   */
  private async whenOnScreen(act: () => Promise<void>, signal?: AbortSignal): Promise<void> {
    const end = this.clock.now() + this.visibleWaitMs;
    const pause = async () => {
      if (this.clock.now() >= end) throw new NotOnScreenError();
      try {
        await this.clock.sleep(Math.min(this.visiblePollMs, Math.max(0, end - this.clock.now())), signal);
      } catch (e) {
        if (signal?.aborted) throw new NotOnScreenError(true);
        throw e;
      }
    };
    for (;;) {
      let on: boolean;
      try {
        on = (await this.call(() => this.plugin.onScreen(), signal)).onScreen === true;
      } catch (e) {
        if (signal?.aborted) throw new NotOnScreenError(true);
        throw e;
      }
      if (!on) {
        await pause();
        continue;
      }
      try {
        await act();
        return;
      } catch (e) {
        if (!(e instanceof BankWebViewError && e.code === 'NOT_VISIBLE')) throw e;
      }
      await pause();
    }
  }

  private async call<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    check(signal);
    try {
      return await untilAbort(fn(), signal);
    } catch (e) {
      throw mapError(e);
    }
  }

  private inScope(origin: string | null): boolean {
    return origin !== null && this.scope !== null && this.scope.includes(origin);
  }

  async snapshot(signal?: AbortSignal): Promise<PageSnapshot> {
    let s;
    try {
      s = await this.call(() => this.plugin.snapshot(), signal);
    } catch (e) {
      // Native refuses a snapshot while the focused window is loading (after
      // its own short retries). A slow bank response is not a host failure:
      // wait for the load to end, then read once more. A second refusal stands.
      if (!(e instanceof PageChangedError)) throw e;
      await this.waitFor({ kind: 'idle' }, this.snapshotSettleMs, signal);
      s = await this.call(() => this.plugin.snapshot(), signal);
    }
    return { windowId: s.windowId, loadId: s.loadId, navSeq: s.navSeq, url: s.url, title: s.title, html: s.html };
  }

  async fill(selector: string, value: string | SecretRef, guard: ActGuard, signal?: AbortSignal): Promise<void> {
    check(signal);
    if (!this.inScope(guard.origin)) throw new OutOfScopeError();
    // The page is closed to the person before the value is resolved or typed, and stays closed
    // until this fill is over (or, inside the engine's lock, until the submit was answered). A lock
    // native refuses means nothing is resolved or typed.
    try {
      await this.setPageLock(true, signal);
    } catch (e) {
      if (isAbortError(e)) throw e;
      throw e instanceof PageLockError ? e : new PageLockError(e instanceof BankWebViewError ? e.code : 'UNKNOWN');
    }
    try {
      await this.whenOnScreen(async () => {
        let plain: string | null = isSecretRef(value) ? await this.secrets.resolve(value, signal) : value;
        try {
          // Checked again after the vault answered: an abort in between never sends the value.
          check(signal);
          const v = plain;
          plain = null;
          await this.call(() => this.plugin.fill({ selector, value: v, guard: toNative(guard) }), signal);
        } finally {
          plain = null;
        }
      }, signal);
    } finally {
      await this.setPageLock(false).catch(() => undefined);
    }
  }

  async click(selector: string, guard: ActGuard, signal?: AbortSignal): Promise<void> {
    if (!this.inScope(guard.origin)) throw new OutOfScopeError();
    await this.whenOnScreen(() => {
      // Decided at the moment of the call: a click inside the lock (a login's submit) must still find it held.
      const o = this.lockDepth > 0 ? { selector, guard: toNative(guard), requireLock: true } : { selector, guard: toNative(guard) };
      return this.call(() => this.plugin.click(o), signal);
    }, signal);
  }

  /**
   * Takes (true) or releases (false) one hold of the login lock. Native is asked only on the
   * first hold and the last release. A take that native refused leaves no hold and rejects, so
   * the caller types nothing. A release native refused leaves the page locked, which errs toward
   * the person's touches not reaching it; close() ends it.
   */
  async setPageLock(locked: boolean, signal?: AbortSignal): Promise<void> {
    if (locked) {
      // An abort while native takes it leaves no hold here; native ends a lock it then took with the session.
      if (this.lockDepth === 0) await this.call(() => this.plugin.setLoginLock({ locked: true }), signal);
      this.lockDepth += 1;
      return;
    }
    if (this.lockDepth === 0) return;
    this.lockDepth -= 1;
    if (this.lockDepth === 0) await this.call(() => this.plugin.setLoginLock({ locked: false }));
  }

  async navigate(url: string, guard: ActGuard | null, signal?: AbortSignal): Promise<void> {
    check(signal);
    const origin = httpsOrigin(url);
    if (guard === null) {
      // Opening a bank: the adapter that declares this origin decides the scope.
      const adapter = origin ? this.adapters.find((a) => a.origins.includes(origin)) : undefined;
      if (!adapter) throw new OutOfScopeError();
      // The previous login's session is over from here on, even if the new one is refused. Native
      // starts the new session unlocked, so no hold carries over.
      this.scope = null;
      this.blankSince.clear();
      this.lockDepth = 0;
      const maintenancePages = adapter.maintenancePages ?? [];
      await this.call(
        () => this.plugin.setScope(maintenancePages.length > 0 ? { origins: [...adapter.origins], maintenancePages: [...maintenancePages] } : { origins: [...adapter.origins] }),
        signal,
      );
      this.scope = [...adapter.origins];
      try {
        await this.call(() => this.plugin.navigate({ url }), signal);
      } catch (e) {
        // A failed login navigate leaves nothing in scope (fail closed): native has ended the session for
        // SESSION_FAILED and CLOSED, and any other failure is a login that did not open. An abort keeps it:
        // the session setScope opened is still open, and native may still be loading the page.
        if (!isAbortError(e)) this.scope = null;
        throw e;
      }
      return;
    }
    if (!this.inScope(origin) || !this.inScope(guard.origin)) throw new OutOfScopeError();
    await this.whenOnScreen(() => this.call(() => this.plugin.navigate({ url, guard: toNative(guard) }), signal), signal);
  }

  /** A native wait that is ended natively too when `signal` aborts, so it stops polling the page. */
  private async nativeWait(fn: () => Promise<{ ok: boolean }>, signal?: AbortSignal): Promise<boolean> {
    const onAbort = () => {
      void this.plugin.cancelWaits().catch(() => undefined);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return (await this.call(fn, signal)).ok;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async waitFor(condition: WaitCondition, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    const timeout = Math.max(0, timeoutMs);
    if (condition.kind === 'idle') {
      // Native marks a window busy only once its first request is seen, so a
      // tab the bank just opened reports idle while still on about:blank. That
      // tab has a navigation started but not finished, so it is not idle (the
      // host contract): keep reading the native window URL (no script) until
      // it leaves about:blank, then wait for native idle once more. A tab that
      // stays blank (native refused its page) is waited for at most
      // newTabBlankMs in total, after which it counts as idle again.
      const end = this.clock.now() + timeout;
      let sawBlank = false;
      for (;;) {
        const left = Math.max(0, end - this.clock.now());
        if (!(await this.nativeWait(() => this.plugin.waitIdle({ timeoutMs: left }), signal))) return false;
        const focused = (await this.windows(signal)).find((w) => w.focused);
        if (!focused || focused.url !== 'about:blank') {
          if (!sawBlank) return true;
          return this.nativeWait(() => this.plugin.waitIdle({ timeoutMs: Math.max(0, end - this.clock.now()) }), signal);
        }
        sawBlank = true;
        const now = this.clock.now();
        const since = this.blankSince.get(focused.id) ?? now;
        this.blankSince.set(focused.id, since);
        const budget = since + this.newTabBlankMs - now;
        if (budget <= 0) return true;
        const rest = end - now;
        if (rest <= 0) return false;
        await this.clock.sleep(Math.min(this.urlPollMs, rest, budget), signal);
      }
    }
    if (condition.kind === 'selector') {
      return this.nativeWait(() => this.plugin.waitSelector({ selector: condition.selector, timeoutMs: timeout }), signal);
    }
    if (condition.kind === 'filled') {
      const minLength = condition.minLength;
      if (!Number.isInteger(minLength) || minLength < 1 || minLength > 64) throw new BankWebViewError('BAD_ARGUMENT');
      return this.nativeWait(() => this.plugin.waitFilled({ selector: condition.selector, minLength, timeoutMs: timeout }), signal);
    }
    // URL waits read only the native window URL (no script), so they are safe before login.
    const end = this.clock.now() + timeout;
    for (;;) {
      const wins = await this.windows(signal);
      const url = wins.find((w) => w.focused)?.url;
      condition.pattern.lastIndex = 0;
      if (url !== undefined && condition.pattern.test(url)) return true;
      const left = end - this.clock.now();
      if (left <= 0) return false;
      await this.clock.sleep(Math.min(this.urlPollMs, left), signal);
    }
  }

  async captureRect(selector: string, signal?: AbortSignal): Promise<CapturedImage> {
    const r = await this.call(() => this.plugin.captureRect({ selector }), signal);
    if (r.mime !== 'image/png' || typeof r.base64 !== 'string' || r.base64.length === 0) {
      throw new BankWebViewError('CAPTURE_FAILED');
    }
    return { mime: 'image/png', base64: r.base64, width: r.width, height: r.height };
  }

  async windows(signal?: AbortSignal): Promise<WindowInfo[]> {
    const r = await this.call(() => this.plugin.windows(), signal);
    return r.windows.map((w) => ({
      id: w.id,
      url: w.url,
      title: w.title,
      loadId: w.loadId,
      navSeq: w.navSeq,
      focused: w.focused,
      ...(w.maintenance === true ? { maintenance: true } : {}),
    }));
  }

  async focusWindow(windowId: string, signal?: AbortSignal): Promise<void> {
    await this.call(() => this.plugin.focusWindow({ windowId }), signal);
  }

  async setVisible(visible: boolean): Promise<void> {
    await this.call(() => this.plugin.setVisible({ visible }));
  }

  async viewInfo(): Promise<ViewInfo> {
    return this.call(() => this.plugin.viewInfo());
  }

  async setBounds(bounds: BankViewBounds | null): Promise<void> {
    await this.call(() => this.plugin.setBounds(bounds ?? { reset: true }));
  }

  async setInteractive(interactive: boolean): Promise<void> {
    await this.call(() => this.plugin.setInteractive({ interactive }));
  }

  async smsCode(signal?: AbortSignal): Promise<string | null> {
    if (signal?.aborted) return null;
    const onAbort = () => {
      void this.plugin.cancelSmsConsent().catch(() => undefined);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const r = await untilAbort(this.plugin.startSmsConsent(), signal);
      return typeof r.code === 'string' && /^[0-9]{4,8}$/.test(r.code) ? r.code : null;
    } catch (e) {
      if (isAbortError(e) || SMS_CODES.has(codeOf(e))) return null;
      // Anything else (no plugin, bridge failure) also leaves typing the code as the way in.
      return null;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  async close(): Promise<void> {
    this.scope = null;
    this.blankSince.clear();
    // Native ends the lock with the session.
    this.lockDepth = 0;
    await this.call(() => this.plugin.close());
  }
}
