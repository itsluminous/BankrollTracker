/**
 * A fake of the native BankWebView plugin for tests. It behaves like the
 * bridge: it rejects with `{ code, message: code }` objects, and it records
 * every call with its JSON-serialized arguments, so tests can prove what
 * crossed the bridge (and what did not). Page behaviour comes from the
 * engine's FakeHost, so engine runs work end to end.
 */
import { BankMaintenanceError, PageChangedError, TargetRefusedError, type ActGuard } from '../../host';
import type { FakeHost } from '../../testing/fake-host';
import type { BankViewBounds, BankWebViewPlugin, NativeGuard, NativeSnapshot, NativeWindow, ViewInfo } from '../bank-webview-plugin';

export interface RecordedCall {
  method: keyof BankWebViewPlugin;
  /** JSON of the arguments exactly as the bridge would carry them. */
  json: string;
}

export class NativeError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

function fromNative(g: NativeGuard): ActGuard {
  return { origin: g.origin, loadId: g.loadId, navSeq: g.navSeq, blockers: g.blockers };
}

function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

export class FakeBankWebViewPlugin implements BankWebViewPlugin {
  readonly calls: RecordedCall[] = [];
  scope: string[] = [];
  visible = false;
  bounds: BankViewBounds | { reset: true } | null = null;
  interactive = false;
  /** The login lock, as native holds it (setLoginLock; ended by close()). */
  loginLocked = false;
  /**
   * Each fill and click that reached the page, with whether a touch of the person could have
   * reached the page at that moment (native: shared and not locked). Values are never kept.
   */
  readonly acts: Array<{ method: 'fill' | 'click'; selector: string; touchesReachPage: boolean; requireLock: boolean }> = [];
  /** What onScreen() answers (native: shown and big enough to watch). */
  onScreenNow = true;
  /** How many times onScreen() was asked. Not in `calls`: it carries nothing. */
  onScreenChecks = 0;
  /** What startSmsConsent does next. */
  sms: { code: string } | { error: string } | 'hang' = { error: 'SMS_UNAVAILABLE' };
  smsCancelled = 0;
  /** Force the next call of a method to reject with a code. */
  failNext: Partial<Record<keyof BankWebViewPlugin, string>> = {};
  private smsReject: ((e: unknown) => void) | null = null;

  constructor(private readonly host: FakeHost) {}

  private rec(method: keyof BankWebViewPlugin, args?: unknown): void {
    this.calls.push({ method, json: JSON.stringify(args ?? null) });
    const code = this.failNext[method];
    if (code) {
      delete this.failNext[method];
      throw new NativeError(code);
    }
  }

  private async wrap<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof NativeError) throw e;
      if (e instanceof PageChangedError) throw new NativeError('PAGE_CHANGED');
      if (e instanceof TargetRefusedError) throw new NativeError(e.code);
      if (e instanceof BankMaintenanceError) throw new NativeError('BANK_MAINTENANCE');
      // Like the native side: only a code crosses back, never the message.
      throw new NativeError('SCRIPT_ERROR');
    }
  }

  private allowed(url: string): boolean {
    const o = originOf(url);
    return o !== null && this.scope.includes(o);
  }

  /** Login sessions opened (each setScope that succeeded). */
  sessions = 0;

  /**
   * Model native window ids: each session's windows are new WebViews, so
   * their ids are never the previous session's. FakeHost keeps its own ids;
   * this prefixes them with the session number at the bridge.
   */
  newWindowIdsPerSession = false;

  private wid(id: string): string {
    return this.newWindowIdsPerSession ? `s${this.sessions}:${id}` : id;
  }

  private hostWid(id: string): string {
    if (!this.newWindowIdsPerSession) return id;
    const p = `s${this.sessions}:`;
    return id.startsWith(p) ? id.slice(p.length) : `stale:${id}`;
  }

  /**
   * Like native: every call opens a new login session. The previous login's
   * windows close first, also when the new session is then refused.
   */
  async setScope(o: { origins: string[]; maintenancePages?: string[] }): Promise<void> {
    this.scope = [];
    this.rec('setScope', o);
    this.scope = [...o.origins];
    this.sessions++;
    // Like native: a new session starts unlocked.
    this.loginLocked = false;
  }

  async navigate(o: { url: string; guard?: NativeGuard }): Promise<void> {
    this.rec('navigate', o);
    if (!this.allowed(o.url)) throw new NativeError('OUT_OF_SCOPE');
    await this.wrap(() => this.host.navigate(o.url, o.guard ? fromNative(o.guard) : null));
  }

  /**
   * Like native (BankWebViewController.snapshotAttempt): a snapshot of a window still loading is
   * refused PAGE_CHANGED (after native's own short retries) instead of reading a half-loaded page.
   */
  refuseSnapshotWhileLoading = false;

  async snapshot(): Promise<NativeSnapshot> {
    this.rec('snapshot');
    if (this.refuseSnapshotWhileLoading && this.host.loading) throw new NativeError('PAGE_CHANGED');
    const raw = await this.wrap(() => this.host.snapshot());
    const s = { ...raw, windowId: this.wid(raw.windowId) };
    if (!this.allowed(s.url)) return { ...s, html: '<html><head></head><body></body></html>' };
    return s;
  }

  /** Native PageGate: touches, keys and Back reach the page only when it is shared and no login is typed. */
  touchesReachPage(): boolean {
    return this.interactive && !this.loginLocked;
  }

  async fill(o: { selector: string; value: string; guard: NativeGuard }): Promise<void> {
    this.rec('fill', o);
    if (typeof o.value !== 'string') throw new NativeError('BAD_ARGUMENT');
    // Like native: the app types only while the login lock is held.
    if (!this.loginLocked) throw new NativeError('NOT_LOCKED');
    this.acts.push({ method: 'fill', selector: o.selector, touchesReachPage: this.touchesReachPage(), requireLock: true });
    await this.wrap(() => this.host.fill(o.selector, o.value, fromNative(o.guard)));
  }

  async click(o: { selector: string; guard: NativeGuard; requireLock?: boolean }): Promise<void> {
    this.rec('click', o);
    if (o.requireLock === true && !this.loginLocked) throw new NativeError('NOT_LOCKED');
    this.acts.push({ method: 'click', selector: o.selector, touchesReachPage: this.touchesReachPage(), requireLock: o.requireLock === true });
    await this.wrap(() => this.host.click(o.selector, fromNative(o.guard)));
  }

  async setLoginLock(o: { locked: boolean }): Promise<void> {
    this.rec('setLoginLock', o);
    this.loginLocked = o.locked;
  }

  /**
   * Native WindowState marks a window busy only once its first request is
   * seen, so a tab the page just opened reports idle while it is still on
   * about:blank. Set this to model that instead of FakeHost's busy window.
   */
  nativeIdleOnBlank = false;

  async waitIdle(o: { timeoutMs: number }): Promise<{ ok: boolean }> {
    this.rec('waitIdle', o);
    if (this.nativeIdleOnBlank && this.host.currentUrl === 'about:blank') return { ok: true };
    return { ok: await this.wrap(() => this.host.waitFor({ kind: 'idle' }, o.timeoutMs)) };
  }

  async waitSelector(o: { selector: string; timeoutMs: number }): Promise<{ ok: boolean }> {
    this.rec('waitSelector', o);
    return { ok: await this.wrap(() => this.host.waitFor({ kind: 'selector', selector: o.selector }, o.timeoutMs)) };
  }

  async waitFilled(o: { selector: string; minLength: number; timeoutMs: number }): Promise<{ ok: boolean }> {
    this.rec('waitFilled', o);
    return { ok: await this.wrap(() => this.host.waitFor({ kind: 'filled', selector: o.selector, minLength: o.minLength }, o.timeoutMs)) };
  }

  cancelled = 0;

  async cancelWaits(): Promise<void> {
    this.rec('cancelWaits');
    this.cancelled++;
  }

  async captureRect(o: { selector: string }): Promise<{ mime: string; base64: string; width: number; height: number }> {
    this.rec('captureRect', o);
    const img = await this.wrap(() => this.host.captureRect(o.selector));
    return { mime: img.mime, base64: img.base64, width: img.width ?? 0, height: img.height ?? 0 };
  }

  async windows(): Promise<{ windows: NativeWindow[] }> {
    this.rec('windows');
    const wins = await this.wrap(() => this.host.windows());
    return { windows: wins.map((w) => ({ ...w, id: this.wid(w.id) })) };
  }

  async focusWindow(o: { windowId: string }): Promise<void> {
    this.rec('focusWindow', o);
    await this.wrap(() => this.host.focusWindow(this.hostWid(o.windowId))).catch(() => {
      throw new NativeError('NO_WINDOW');
    });
  }

  async closeWindow(o: { windowId: string }): Promise<void> {
    this.rec('closeWindow', { windowId: this.hostWid(o.windowId) });
  }

  async setVisible(o: { visible: boolean }): Promise<void> {
    this.rec('setVisible', o);
    this.visible = o.visible;
    await this.host.setVisible(o.visible);
  }

  async setBounds(o: BankViewBounds | { reset: true }): Promise<void> {
    this.rec('setBounds', o);
    this.bounds = o;
  }

  async setInteractive(o: { interactive: boolean }): Promise<void> {
    this.rec('setInteractive', o);
    this.interactive = o.interactive;
  }

  async onScreen(): Promise<{ onScreen: boolean }> {
    this.onScreenChecks += 1;
    return { onScreen: this.onScreenNow };
  }

  async viewInfo(): Promise<ViewInfo> {
    this.rec('viewInfo');
    return { layout: 'mobile', mobileUserAgent: true, width: 411, height: 640, orientation: 'portrait' };
  }

  async close(): Promise<void> {
    this.rec('close');
    this.scope = [];
    this.interactive = false;
    this.loginLocked = false;
  }

  startSmsConsent(): Promise<{ code: string }> {
    this.rec('startSmsConsent');
    const next = this.sms;
    if (next === 'hang') {
      return new Promise((_, reject) => {
        this.smsReject = reject;
      });
    }
    if ('error' in next) return Promise.reject(new NativeError(next.error));
    return Promise.resolve({ code: next.code });
  }

  async cancelSmsConsent(): Promise<void> {
    this.rec('cancelSmsConsent');
    this.smsCancelled++;
    this.smsReject?.(new NativeError('SMS_CANCELLED'));
    this.smsReject = null;
  }

  /** Every recorded call except fill, as one string. */
  nonFillJson(): string {
    return this.calls.filter((c) => c.method !== 'fill').map((c) => c.json).join('\n');
  }
}
