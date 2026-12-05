/**
 * A RefreshHost for tests. It serves saved HTML pages by URL and moves
 * between them by scripted rules, so an adapter and the engine run end to end
 * without a browser or a network. It never contacts any site.
 */
import type { Clock } from '../clock';
import { abortError } from '../clock';
import { PageChangedError, type ActGuard, type RefreshHost, type WaitCondition } from '../host';
import { isSecretRef, REDACTED, type SecretRef, type SecretResolver } from '../secrets';
import type { CapturedImage, PageSnapshot, WindowInfo } from '../types';

export interface FakePage {
  html: string;
  title?: string;
}

/** What a click does. `fields` holds what was filled on the page since it loaded. */
export type Transition =
  | { goto: string }
  /** `delayMs`: the tab starts on about:blank and loads later, like window.open. */
  | { openWindow: string; delayMs?: number }
  | { decide: (fields: ReadonlyMap<string, string>) => { goto: string } | { openWindow: string } | null };

export interface FakeHostConfig {
  /** URL to page. */
  pages: Record<string, FakePage>;
  /** URL to (selector to transition). Clicks with no rule change nothing. */
  clicks?: Record<string, Record<string, Transition>>;
  /** URL to final URL, for server redirects on navigate. */
  redirects?: Record<string, string>;
  secrets: SecretResolver;
  clock: Clock;
  startUrl?: string;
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
  fields: Map<string, string>;
  /** A navigation that has started but not finished, as in a real WebView after Enter. */
  pending: { url: string; at: number } | null;
}

const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

export class FakeHost implements RefreshHost {
  readonly log: LoggedAction[] = [];
  visible = false;
  private readonly cfg: FakeHostConfig;
  private wins: FakeWindow[] = [];
  private focusedId: string;
  private seq = 0;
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
    this.log.push({ op: 'snapshot', url: w.url });
    const page = this.cfg.pages[w.url];
    const base = { windowId: w.id, loadId: w.loadId, url: w.url };
    if (!page) return { ...base, title: '', html: '<html><body></body></html>' };
    return { ...base, title: page.title ?? '', html: page.html };
  }

  async fill(selector: string, value: string | SecretRef, guard: ActGuard, signal?: AbortSignal): Promise<void> {
    check(signal);
    this.requireElement(this.focused(), selector);
    const plain = isSecretRef(value) ? await this.cfg.secrets.resolve(value, signal) : value;
    // The guard is checked after the vault answered and right before typing, so a page change
    // while the secret was being resolved cannot receive it.
    const w = this.focused();
    this.checkGuard(w, guard, selector);
    this.requireElement(w, selector);
    w.fields.set(selector, plain);
    this.typed.set(`${w.id}|${selector}`, plain);
    this.log.push({ op: 'fill', url: w.url, selector, value: isSecretRef(value) ? REDACTED : '[value]' });
  }

  async click(selector: string, guard: ActGuard, signal?: AbortSignal): Promise<void> {
    check(signal);
    const w = this.focused();
    this.checkGuard(w, guard, selector);
    this.requireElement(w, selector);
    this.log.push({ op: 'click', url: w.url, selector });
    const rule = this.cfg.clicks?.[w.url]?.[selector];
    if (!rule) return;
    const outcome = 'decide' in rule ? rule.decide(w.fields) : rule;
    if (!outcome) return;
    this.apply(w, outcome);
  }

  private apply(w: FakeWindow, outcome: { goto: string } | { openWindow: string; delayMs?: number }): void {
    if ('goto' in outcome) this.load(w, outcome.goto);
    else this.pageOpensWindow(outcome.openWindow, outcome.delayMs ?? 0);
  }

  async navigate(url: string, signal?: AbortSignal): Promise<void> {
    check(signal);
    this.log.push({ op: 'navigate', url });
    this.load(this.focused(), url);
  }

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
      const left = end - this.cfg.clock.now();
      if (left <= 0) return false;
      await this.cfg.clock.sleep(Math.min(250, left), signal);
    }
  }

  async captureRect(selector: string, signal?: AbortSignal): Promise<CapturedImage> {
    check(signal);
    const w = this.focused();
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
      title: this.cfg.pages[w.url]?.title ?? '',
      focused: w.id === this.focusedId,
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

  // ---- test controls --------------------------------------------------------

  /** kupraki acting on the bank page by hand: the focused window goes to `url`. */
  userNavigate(url: string): void {
    this.load(this.focused(), url);
  }

  /**
   * kupraki pressing Enter on the bank page: a navigation to `url` starts now
   * and finishes after `delayMs`. Until then snapshots show the old page.
   */
  userSubmits(url: string, delayMs: number): void {
    const w = this.focused();
    w.pending = { url, at: this.cfg.clock.now() + delayMs };
    void this.cfg.clock.sleep(delayMs).then(() => this.settlePending(w));
  }

  /** kupraki tapping a button on the bank page (no guard: this is the person, not the engine). Returns whether it was there. */
  userClick(selector: string): boolean {
    const w = this.focused();
    if (!this.hasElement(w, selector)) return false;
    const rule = this.cfg.clicks?.[w.url]?.[selector];
    const outcome = rule ? ('decide' in rule ? rule.decide(w.fields) : rule) : null;
    if (outcome) this.apply(w, outcome);
    return true;
  }

  /** kupraki typing into a field on the bank page. */
  userType(selector: string, value: string): void {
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

  get currentUrl(): string {
    return this.focused().url;
  }

  clicks(): string[] {
    return this.log.filter((a) => a.op === 'click').map((a) => (a as { selector: string }).selector);
  }

  // ---- internals --------------------------------------------------------------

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

  private checkGuard(w: FakeWindow, guard: ActGuard, selector: string): void {
    let origin: string | null = null;
    try {
      origin = new URL(w.url).origin;
    } catch {
      origin = null;
    }
    if (w.loadId !== guard.loadId || origin !== guard.origin) {
      this.log.push({ op: 'refused', url: w.url, selector });
      throw new PageChangedError();
    }
  }

  private newWindow(url: string): FakeWindow {
    const w: FakeWindow = { id: `win-${++this.seq}`, url: 'about:blank', loadId: '', fields: new Map(), pending: null };
    this.wins.push(w);
    this.load(w, url);
    return w;
  }

  private load(w: FakeWindow, url: string): void {
    w.url = this.cfg.redirects?.[url] ?? url;
    w.loadId = `load-${++this.seq}`;
    w.fields = new Map();
  }

  private hasElement(w: FakeWindow, selector: string): boolean {
    const page = this.cfg.pages[w.url];
    if (!page) return false;
    return new DOMParser().parseFromString(page.html, 'text/html').querySelector(selector) !== null;
  }

  private requireElement(w: FakeWindow, selector: string): void {
    if (!this.hasElement(w, selector)) throw new Error('element not found');
  }
}

function check(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError();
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
