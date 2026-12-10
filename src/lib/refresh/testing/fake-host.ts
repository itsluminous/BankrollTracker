/**
 * A RefreshHost for tests. It serves saved HTML pages by URL and moves
 * between them by scripted rules, so an adapter and the engine run end to end
 * without a browser or a network. It never contacts any site.
 */
import type { Clock } from '../clock';
import { abortError } from '../clock';
import { BankMaintenanceError, PageChangedError, TargetRefusedError, type ActGuard, type RefreshHost, type WaitCondition } from '../host';
import { isRendered, isTargetActionable } from '../dom';
import { isSecretRef, REDACTED, type SecretRef, type SecretResolver } from '../secrets';
import type { CapturedImage, PageSnapshot, WindowInfo } from '../types';

export interface FakePage {
  html: string;
  title?: string;
}

/** What a click does. `fields` holds what was filled on the page since it loaded. */
export type Transition =
  /**
   * `afterMs`: the page stays as it is (idle, like an XHR check) and then navigates. `thenMorph` (only
   * without `afterMs`): once loaded, the page changes in place after its own `afterMs` (a single-page
   * app finishing a request).
   */
  | { goto: string; afterMs?: number; thenMorph?: { page: string; afterMs: number } }
  /** `delayMs`: the tab starts on about:blank and loads later, like window.open. */
  | { openWindow: string; delayMs?: number }
  /** A single-page app changing in place: the window shows `morph`'s page, same URL and loadId. */
  | { morph: string }
  | { decide: (fields: ReadonlyMap<string, string>) => { goto: string } | { openWindow: string; delayMs?: number } | { morph: string } | null };

export interface FakeHostConfig {
  /** URL to page. */
  pages: Record<string, FakePage>;
  /** URL to (selector to transition). Clicks with no rule change nothing. */
  clicks?: Record<string, Record<string, Transition>>;
  /**
   * URL to (selector to transition) run right after a fill of that field: the page's own script
   * reacting to the field being focused and typed into (HDFC opens its password step from the
   * Customer ID field's focus). Fills with no rule change nothing.
   */
  fills?: Record<string, Record<string, Transition>>;
  /** URL to final URL, for server redirects on navigate. */
  redirects?: Record<string, string>;
  /**
   * URLs whose load the bank's server redirected to its maintenance page and the host refused (native
   * BANK_MAINTENANCE): the window is marked, windows() reports it, and every later snapshot, fill,
   * click, capture or guarded navigate there throws BankMaintenanceError. With `redirects` the window
   * also moves (about:blank: native's onPageStarted recovery); without, it keeps the URL and no page.
   */
  maintenanceRedirects?: string[];
  secrets: SecretResolver;
  clock: Clock;
  startUrl?: string;
  /**
   * A guarded navigate's request starts this long after the call returned, with the window showing
   * the old document and nothing pending meanwhile (a WebView registers the request on another
   * thread after loadUrl returns). Default 0: the page changes at once.
   */
  navigateLatencyMs?: number;
  /** Single-use links (PNB): a second load of any of `urls` lands on `expired` instead. */
  singleUse?: { urls: string[]; expired: string };
  /**
   * URL to how long a navigation to it (an unguarded navigate, or a click's `goto` without
   * `afterMs`) stays loading before its page is there (PNB's login page waits for a slow script of
   * the bank's before it draws anything). Default: at once.
   */
  slowLoadsMs?: Record<string, number>;
}

export type LoggedAction =
  | { op: 'snapshot'; url: string }
  | { op: 'fill'; url: string; selector: string; value: string }
  | { op: 'click'; url: string; selector: string }
  | { op: 'navigate'; url: string }
  | { op: 'focusWindow'; windowId: string }
  | { op: 'captureRect'; url: string; selector: string }
  | { op: 'waitFor'; url: string; kind: WaitCondition['kind'] }
  | { op: 'refused'; url: string; selector: string }
  | { op: 'setVisible'; visible: boolean };

interface FakeWindow {
  id: string;
  url: string;
  loadId: string;
  navSeq: number;
  /** Markup added to the page without a reload (an in-page modal). */
  overlay: string;
  /** The page whose markup the window shows after an in-place change; null: its own URL's page. */
  content: string | null;
  fields: Map<string, string>;
  /** A navigation that has started but not finished, as in a real WebView after Enter. */
  pending: { url: string; at: number } | null;
  /** A redirect of this window to the bank's maintenance page was refused (maintenanceRedirects). */
  maintenance: boolean;
}

const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

export class FakeHost implements RefreshHost {
  readonly log: LoggedAction[] = [];
  visible = false;
  /** Test hook: runs right after each snapshot, before the engine acts on it. */
  onSnapshot: ((snap: PageSnapshot) => void) | null = null;
  private readonly cfg: FakeHostConfig;
  private wins: FakeWindow[] = [];
  private focusedId: string;
  private seq = 0;
  /** The login lock (setPageLock): held while the engine types a login and waits for its submit. */
  pageLocked = false;
  /**
   * Each fill and click with whether the login lock was held, and each take or release of it, in
   * order. Kept apart from `log` so the action log stays as before. Never holds a value.
   */
  readonly lockLog: Array<{ op: 'fill' | 'click'; selector: string; locked: boolean } | { op: 'lock'; locked: boolean }> = [];
  /** What the person tried on the bank page while the login lock held it (native drops these). */
  personRefused = 0;
  /** Test hook: when set, taking the lock rejects with this error (the engine must then type nothing). */
  failLock: Error | null = null;
  /** Plain values that went into fields. Kept apart from the log; tests only use it via `fieldValue`. */
  private readonly typed = new Map<string, string>();

  constructor(cfg: FakeHostConfig) {
    this.cfg = cfg;
    const first = this.newWindow(cfg.startUrl ?? 'about:blank');
    this.focusedId = first.id;
  }

  // ---- RefreshHost --------------------------------------------------------

  async snapshot(signal?: AbortSignal): Promise<PageSnapshot> {
    check(signal);
    const w = this.focused();
    refuseIfMaintenance(w);
    this.log.push({ op: 'snapshot', url: w.url });
    const snap: PageSnapshot = {
      windowId: w.id,
      loadId: w.loadId,
      navSeq: w.navSeq,
      url: w.url,
      title: this.cfg.pages[w.url]?.title ?? '',
      html: this.htmlOf(w),
    };
    this.onSnapshot?.(snap);
    return snap;
  }

  async fill(selector: string, value: string | SecretRef, guard: ActGuard, signal?: AbortSignal): Promise<void> {
    check(signal);
    refuseIfMaintenance(this.focused());
    this.requireElement(this.focused(), selector);
    const plain = isSecretRef(value) ? await this.cfg.secrets.resolve(value, signal) : value;
    // The guard is checked after the vault answered and right before typing, so a page change
    // while the secret was being resolved cannot receive it.
    const w = this.focused();
    this.checkGuard(w, guard, selector);
    this.requireElement(w, selector);
    this.lockLog.push({ op: 'fill', selector, locked: this.pageLocked });
    w.fields.set(selector, plain);
    this.typed.set(`${w.id}|${selector}`, plain);
    this.log.push({ op: 'fill', url: w.url, selector, value: isSecretRef(value) ? REDACTED : '[value]' });
    const rule = this.cfg.fills?.[w.url]?.[selector];
    const outcome = rule ? ('decide' in rule ? rule.decide(w.fields) : rule) : null;
    if (outcome) this.apply(w, outcome);
  }

  async click(selector: string, guard: ActGuard, signal?: AbortSignal): Promise<void> {
    check(signal);
    const w = this.focused();
    refuseIfMaintenance(w);
    this.checkGuard(w, guard, selector);
    this.requireElement(w, selector);
    this.lockLog.push({ op: 'click', selector, locked: this.pageLocked });
    this.log.push({ op: 'click', url: w.url, selector });
    const rule = this.cfg.clicks?.[w.url]?.[selector];
    if (!rule) return;
    const outcome = 'decide' in rule ? rule.decide(w.fields) : rule;
    if (!outcome) return;
    this.apply(w, outcome);
  }

  private apply(w: FakeWindow, outcome: { goto: string; afterMs?: number; thenMorph?: { page: string; afterMs: number } } | { openWindow: string; delayMs?: number } | { morph: string }): void {
    if ('goto' in outcome && outcome.thenMorph && !outcome.afterMs) {
      const later = outcome.thenMorph;
      this.load(w, outcome.goto);
      const loaded = w.loadId;
      void this.cfg.clock.sleep(later.afterMs).then(() => {
        if (w.loadId === loaded) {
          w.content = later.page;
          w.overlay = '';
        }
      });
      return;
    }
    if ('morph' in outcome) {
      w.content = outcome.morph;
      w.overlay = '';
    } else if ('openWindow' in outcome) {
      this.pageOpensWindow(outcome.openWindow, outcome.delayMs ?? 0);
    } else if (outcome.afterMs) {
      const loadBefore = w.loadId;
      void this.cfg.clock.sleep(outcome.afterMs).then(() => {
        if (w.loadId === loadBefore) this.load(w, outcome.goto);
      });
    } else if (this.cfg.slowLoadsMs?.[outcome.goto]) {
      const slow = this.cfg.slowLoadsMs[outcome.goto];
      w.navSeq += 1;
      w.pending = { url: outcome.goto, at: this.cfg.clock.now() + slow };
      void this.cfg.clock.sleep(slow).then(() => this.settlePending(w));
    } else {
      this.load(w, outcome.goto);
    }
  }

  async navigate(url: string, guard: ActGuard | null, signal?: AbortSignal): Promise<void> {
    check(signal);
    const w = this.focused();
    if (guard) {
      refuseIfMaintenance(w);
      this.checkGuard(w, guard, url);
    }
    this.log.push({ op: 'navigate', url });
    const single = this.cfg.singleUse;
    const target = single && single.urls.includes(url) && this.loadedOnce.has(url) ? single.expired : url;
    if (single?.urls.includes(url)) this.loadedOnce.add(url);
    const latency = guard ? (this.cfg.navigateLatencyMs ?? 0) : 0;
    const slow = guard ? 0 : (this.cfg.slowLoadsMs?.[url] ?? 0);
    if (slow > 0) {
      // Loading: the window still shows what it showed, and stays busy until the page is there.
      w.navSeq += 1;
      w.pending = { url: target, at: this.cfg.clock.now() + slow };
      void this.cfg.clock.sleep(slow).then(() => this.settlePending(w));
    } else if (latency > 0) {
      void this.cfg.clock.sleep(latency).then(() => this.load(w, target));
    } else {
      this.load(w, target);
    }
  }

  /** URLs of `singleUse` already loaded once. */
  private readonly loadedOnce = new Set<string>();

  async waitFor(condition: WaitCondition, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    check(signal);
    this.log.push({ op: 'waitFor', url: this.focused().url, kind: condition.kind });
    const end = this.cfg.clock.now() + timeoutMs;
    for (;;) {
      const w = this.focused();
      if (condition.kind === 'idle') {
        if (!w.pending) return true;
        const left = end - this.cfg.clock.now();
        if (left <= 0) return false;
        await this.cfg.clock.sleep(Math.min(Math.max(0, w.pending.at - this.cfg.clock.now()), left), signal);
        this.settlePending(w);
        continue;
      }
      if (condition.kind === 'url' && condition.pattern.test(w.url)) return true;
      if (condition.kind === 'selector' && this.hasElement(w, condition.selector)) return true;
      if (condition.kind === 'filled' && (w.fields.get(condition.selector)?.length ?? 0) >= condition.minLength) return true;
      const left = end - this.cfg.clock.now();
      if (left <= 0) return false;
      await this.cfg.clock.sleep(Math.min(250, left), signal);
    }
  }

  async captureRect(selector: string, signal?: AbortSignal): Promise<CapturedImage> {
    check(signal);
    const w = this.focused();
    refuseIfMaintenance(w);
    this.requireElement(w, selector);
    this.log.push({ op: 'captureRect', url: w.url, selector });
    return { mime: 'image/png', base64: TINY_PNG, width: 1, height: 1 };
  }

  async windows(signal?: AbortSignal): Promise<WindowInfo[]> {
    check(signal);
    return this.wins.map((w) => ({
      id: w.id,
      url: w.url,
      loadId: w.loadId,
      navSeq: w.navSeq,
      title: this.cfg.pages[w.url]?.title ?? '',
      focused: w.id === this.focusedId,
      ...(w.maintenance ? { maintenance: true } : {}),
    }));
  }

  async focusWindow(windowId: string, signal?: AbortSignal): Promise<void> {
    check(signal);
    if (!this.wins.some((w) => w.id === windowId)) throw new Error('unknown window');
    this.focusedId = windowId;
    this.log.push({ op: 'focusWindow', windowId });
  }

  async setVisible(visible: boolean): Promise<void> {
    this.visible = visible;
    this.log.push({ op: 'setVisible', visible });
  }

  /** Test hook: when set, releasing the lock rejects with this error (the page stays locked). */
  failRelease: Error | null = null;

  async setPageLock(locked: boolean): Promise<void> {
    if (locked && this.failLock) throw this.failLock;
    if (!locked && this.failRelease) throw this.failRelease;
    this.pageLocked = locked;
    this.lockLog.push({ op: 'lock', locked });
  }

  // ---- test controls --------------------------------------------------------

  /** The user acting on the bank page by hand: the focused window goes to `url`. */
  userNavigate(url: string): void {
    this.load(this.focused(), url);
  }

  /**
   * The user pressing Enter on the bank page: a navigation to `url` starts now
   * and finishes after `delayMs`. Until then snapshots show the old page.
   */
  userSubmits(url: string, delayMs: number): void {
    if (this.lockedForPerson()) return;
    this.pageNavigates(url, delayMs);
  }

  /**
   * The bank page navigating by itself (its own script, a timer): like userSubmits, but the login
   * lock does not stop it, since the lock keeps out only the person.
   */
  pageNavigates(url: string, delayMs: number): void {
    const w = this.focused();
    w.navSeq += 1;
    w.pending = { url, at: this.cfg.clock.now() + delayMs };
    void this.cfg.clock.sleep(delayMs).then(() => this.settlePending(w));
  }

  /** The user tapping a button on the bank page (no guard: this is the person, not the engine). Returns whether it was there. */
  userClick(selector: string): boolean {
    if (this.lockedForPerson()) return false;
    const w = this.focused();
    if (!this.hasElement(w, selector)) return false;
    const rule = this.cfg.clicks?.[w.url]?.[selector];
    const outcome = rule ? ('decide' in rule ? rule.decide(w.fields) : rule) : null;
    if (outcome) this.apply(w, outcome);
    return true;
  }

  /**
   * The bank page's own script changing the document in place (an XHR answer drawn into it): the
   * focused window shows `pageKey`'s page, same URL and loadId. Not the person, so the login lock
   * does not stop it.
   */
  pageMorph(pageKey: string): void {
    this.apply(this.focused(), { morph: pageKey });
  }

  /** The bank drawing markup into the current page without a reload (same loadId). */
  pageOverlay(html: string): void {
    this.focused().overlay += html;
  }

  /** The user typing into a field on the bank page. */
  userType(selector: string, value: string): void {
    if (this.lockedForPerson()) return;
    const w = this.focused();
    if (this.hasElement(w, selector)) w.fields.set(selector, value);
  }

  /** Whether anything was typed into the focused page since it loaded. */
  hasFilledFields(): boolean {
    return this.focused().fields.size > 0;
  }

  /** The bank page opening a new tab by itself; with `delayMs` it sits on about:blank first. */
  pageOpensWindow(url: string, delayMs = 0): void {
    if (delayMs <= 0) {
      this.newWindow(url);
      return;
    }
    const w = this.newWindow('about:blank');
    w.pending = { url, at: this.cfg.clock.now() + delayMs };
    void this.cfg.clock.sleep(delayMs).then(() => this.settlePending(w));
  }

  /** The value last typed into a selector in the focused window, for assertions. */
  fieldValue(selector: string): string | undefined {
    return this.typed.get(`${this.focusedId}|${selector}`);
  }

  /** What a field of the focused page holds now, whoever typed it (the bank would receive this on submit). */
  pageFieldValue(selector: string): string | undefined {
    return this.focused().fields.get(selector);
  }

  get currentUrl(): string {
    return this.focused().url;
  }

  /** Whether the focused window is still loading a page (a navigation has started, its page is not there yet). */
  get loading(): boolean {
    return this.focused().pending !== null;
  }

  clicks(): string[] {
    return this.log.filter((a) => a.op === 'click').map((a) => (a as { selector: string }).selector);
  }

  // ---- internals --------------------------------------------------------------

  /** As native: while the login lock is held, nothing the person does reaches the page. */
  private lockedForPerson(): boolean {
    if (!this.pageLocked) return false;
    this.personRefused += 1;
    return true;
  }

  private focused(): FakeWindow {
    const w = this.wins.find((x) => x.id === this.focusedId);
    if (!w) throw new Error('no focused window');
    this.settlePending(w);
    return w;
  }

  private settlePending(w: FakeWindow): void {
    if (w.pending && this.cfg.clock.now() >= w.pending.at) {
      const url = w.pending.url;
      w.pending = null;
      this.load(w, url);
    }
  }

  private checkGuard(w: FakeWindow, guard: ActGuard, target: string): void {
    let origin: string | null = null;
    try {
      origin = new URL(w.url).origin;
    } catch {
      origin = null;
    }
    const doc = this.docOf(w);
    // As the phone host does: a blocker counts only while rendered (here judged on markup alone).
    const blocked = guard.blockers.some((b) => Array.from(doc.querySelectorAll(b)).some(isRendered));
    if (w.loadId !== guard.loadId || w.navSeq !== guard.navSeq || origin !== guard.origin || blocked) {
      this.log.push({ op: 'refused', url: w.url, selector: target });
      throw new PageChangedError();
    }
  }

  private htmlOf(w: FakeWindow): string {
    const page = this.cfg.pages[w.content ?? w.url];
    const html = page?.html ?? '<html><body></body></html>';
    return w.overlay ? html.replace('</body>', `${w.overlay}</body>`) : html;
  }

  /** The last markup parsed, and its document. */
  private parsed: { html: string; doc: Document } | null = null;

  /**
   * The window's markup as a document, parsed again only when the markup changed. waitFor asks
   * every 250 ms of fake time, so a wait of minutes on a real 80 KB bank page parsed it a
   * thousand times: seconds of CPU per test, which a slow CI runner turned into timeouts.
   * Callers only read the document (querySelector, attributes, inline styles), so sharing it
   * between calls cannot change an answer.
   */
  private docOf(w: FakeWindow): Document {
    const html = this.htmlOf(w);
    if (this.parsed?.html !== html) this.parsed = { html, doc: new DOMParser().parseFromString(html, 'text/html') };
    return this.parsed.doc;
  }

  private newWindow(url: string): FakeWindow {
    const w: FakeWindow = { id: `win-${++this.seq}`, url: 'about:blank', loadId: '', navSeq: 0, overlay: '', content: null, fields: new Map(), pending: null, maintenance: false };
    this.wins.push(w);
    this.load(w, url);
    return w;
  }

  private load(w: FakeWindow, url: string): void {
    // Like native: once a window's redirect to the maintenance page was refused, it stays marked.
    if (this.cfg.maintenanceRedirects?.includes(url)) w.maintenance = true;
    w.url = this.cfg.redirects?.[url] ?? url;
    w.loadId = `load-${++this.seq}`;
    w.navSeq += 1;
    w.overlay = '';
    w.content = null;
    w.fields = new Map();
  }

  private hasElement(w: FakeWindow, selector: string): boolean {
    if (!this.cfg.pages[w.content ?? w.url]) return false;
    return this.docOf(w).querySelector(selector) !== null;
  }

  /** Like a real host: the target must exist and be showing and enabled, or it is refused before acting. */
  private requireElement(w: FakeWindow, selector: string): void {
    const el = this.cfg.pages[w.content ?? w.url] ? this.docOf(w).querySelector(selector) : null;
    if (!el) throw new TargetRefusedError('NOT_FOUND');
    if (!isTargetActionable(el)) throw new TargetRefusedError('NOT_ACTIONABLE');
  }
}

function check(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
}

/** Like native: nothing more is read or done in a window sent to the bank's maintenance page. */
function refuseIfMaintenance(w: FakeWindow): void {
  if (w.maintenance) throw new BankMaintenanceError();
}

/** A SecretResolver over fixed test values. */
export function fixedSecrets(values: Record<string, { username: string; password: string }>): SecretResolver {
  return {
    async resolve(ref) {
      const v = values[ref.bankLoginId];
      if (!v) throw new Error('no secret for login');
      return v[ref.field];
    },
  };
}
