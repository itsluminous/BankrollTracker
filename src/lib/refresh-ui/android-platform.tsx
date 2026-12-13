'use client';

/**
 * The refresh platform of the Android app: the real bank adapters, the native
 * BankWebView host, the bank page placed inside the Refresh dialog, and SMS
 * User Consent. Only built when isRefreshAvailable() (Android app with the
 * plugin); the web app has no platform.
 */
import { useEffect, useRef, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import type { ActGuard, BankAdapter, CapturedImage, PageSnapshot, SecretRef, WaitCondition, WindowInfo } from '@/lib/refresh';
import { hdfcAdapter } from '@/lib/refresh/adapters/hdfc';
import { pnbAdapter } from '@/lib/refresh/adapters/pnb';
import {
  createRefreshHost,
  isRefreshAvailable,
  type BankRefreshHost,
  type BankViewBounds,
  type BankWebViewPlugin,
  type ViewInfo,
} from '@/lib/refresh/hosts';
import type { BankPageProps, RefreshPlatform } from './deps';
import { createScreenHolder, getScreenAwakePlugin, type ScreenAwakePlugin } from './screen-awake';
import { getDiagnosticsPlugin, listenBankPageEvents, nativeEnv, type DiagnosticsPlugin } from '@/lib/diagnostics/native';
import { getBankWebViewPlugin } from '@/lib/refresh/hosts/bank-webview-plugin';
import { intIn, oneOf } from '@/lib/diagnostics/allowlist';
import { isAppCovered, subscribeAppCovered } from '@/lib/app-lock/lock-cover';

export const ANDROID_DEVICE = 'Android app';
export const ANDROID_ADAPTERS: readonly BankAdapter[] = [pnbAdapter, hdfcAdapter];

const ignore = () => undefined;

/**
 * The run's host as the app uses it. The engine's setVisible(true) does not
 * show the native page by itself: only the Refresh dialog's bank page does,
 * once it has placed it on its box (show()). So the native page never appears
 * at its default place over the app's header, for example when the dialog was
 * closed before the bank page came up. While it is not on screen, the host
 * waits before fill, click and a guarded navigate (native refuses them).
 */
export class PlacedBankHost implements BankRefreshHost {
  private ended = false;

  constructor(private readonly inner: BankRefreshHost) {}

  snapshot(signal?: AbortSignal): Promise<PageSnapshot> {
    return this.inner.snapshot(signal);
  }
  fill(selector: string, value: string | SecretRef, guard: ActGuard, signal?: AbortSignal): Promise<void> {
    return this.inner.fill(selector, value, guard, signal);
  }
  click(selector: string, guard: ActGuard, signal?: AbortSignal): Promise<void> {
    return this.inner.click(selector, guard, signal);
  }
  navigate(url: string, guard: ActGuard | null, signal?: AbortSignal): Promise<void> {
    return this.inner.navigate(url, guard, signal);
  }
  waitFor(condition: WaitCondition, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    return this.inner.waitFor(condition, timeoutMs, signal);
  }
  captureRect(selector: string, signal?: AbortSignal): Promise<CapturedImage> {
    return this.inner.captureRect(selector, signal);
  }
  windows(signal?: AbortSignal): Promise<WindowInfo[]> {
    return this.inner.windows(signal);
  }
  focusWindow(windowId: string, signal?: AbortSignal): Promise<void> {
    return this.inner.focusWindow(windowId, signal);
  }
  /** The engine's call: hiding goes through, showing is left to the dialog's bank page. */
  async setVisible(visible: boolean): Promise<void> {
    if (!visible) await this.inner.setVisible(false);
  }
  viewInfo(): Promise<ViewInfo> {
    return this.inner.viewInfo();
  }
  setBounds(bounds: BankViewBounds | null): Promise<void> {
    return this.inner.setBounds(bounds);
  }
  setInteractive(interactive: boolean): Promise<void> {
    return this.ended ? Promise.resolve() : this.inner.setInteractive(interactive);
  }
  /** The engine's login lock goes straight through, also after the session ended: native drops it with the session (close, or the next setScope). */
  setPageLock(locked: boolean, signal?: AbortSignal): Promise<void> {
    return this.inner.setPageLock(locked, signal);
  }
  smsCode(signal?: AbortSignal): Promise<string | null> {
    return this.inner.smsCode(signal);
  }
  /** Places the native page and shows it, only once native took the place: never at an old or default place. */
  show(bounds: BankViewBounds): void {
    if (this.ended) return;
    this.inner
      .setBounds(bounds)
      .then(() => (this.ended ? undefined : this.inner.setVisible(true)))
      .catch(() => {
        if (!this.ended) this.inner.setVisible(false).catch(ignore);
      });
  }
  hide(): void {
    if (this.ended) return;
    this.inner.setVisible(false).catch(ignore);
  }
  async close(): Promise<void> {
    this.ended = true;
    await this.inner.close();
  }
}

const CLIPS = new Set(['hidden', 'clip', 'auto', 'scroll']);

/**
 * Where to show the native page: the part of `el`'s box that is on screen
 * (inside every clipping ancestor, such as the dialog's scroll area, and the
 * viewport), in CSS px of the app WebView, with `page` saying where the whole
 * box lies inside that part. Native cuts the bank page to the part instead of
 * laying it out again, so scrolling the dialog moves the bank page like any
 * content. null when no part is on screen. Native lets automation act only
 * while enough of it is on screen to watch.
 */
export function visibleRect(el: HTMLElement): BankViewBounds | null {
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  let left = Math.max(0, r.left);
  let top = Math.max(0, r.top);
  let right = Math.min(window.innerWidth, r.right);
  let bottom = Math.min(window.innerHeight, r.bottom);
  for (let p = el.parentElement; p; p = p.parentElement) {
    const cs = getComputedStyle(p);
    if (!CLIPS.has(cs.overflowX) && !CLIPS.has(cs.overflowY)) continue;
    const pr = p.getBoundingClientRect();
    left = Math.max(left, pr.left);
    top = Math.max(top, pr.top);
    right = Math.min(right, pr.right);
    bottom = Math.min(bottom, pr.bottom);
  }
  const x = Math.round(left);
  const y = Math.round(top);
  const width = Math.floor(right) - x;
  const height = Math.floor(bottom) - y;
  if (width < 1 || height < 1) return null;
  return {
    x,
    y,
    width,
    height,
    page: { offsetX: Math.min(0, Math.round(r.left) - x), offsetY: Math.min(0, Math.round(r.top) - y), width: Math.floor(r.width), height: Math.floor(r.height) },
  };
}

/**
 * The native bank page sits over the app's WebView, so this component only
 * marks where it goes: the native view is placed on the part of this box
 * that is on screen, cut to it, while the box is mounted, and hidden when no
 * part is on screen (scrolled out of the dialog, the dialog closed), so it
 * never covers the dialog's buttons.
 * `interactive` false makes it watch-only natively: touches never reach it.
 */
function makeBankPage(getHost: () => PlacedBankHost | null): ComponentType<BankPageProps> {
  function AndroidBankPage({ interactive }: BankPageProps) {
    const { t } = useTranslation();
    const ref = useRef<HTMLDivElement>(null);
    const host = getHost();

    useEffect(() => {
      getHost()?.setInteractive(interactive).catch(ignore);
    }, [interactive]);

    useEffect(() => {
      const el = ref.current;
      if (!el) return;
      let live = true;
      let raf = 0;
      let last = '';
      const place = () => {
        raf = 0;
        const h = getHost();
        if (!live || !h) return;
        // Under the app lock the native page is hidden: an HTML lock screen cannot cover it.
        const r = isAppCovered() ? null : visibleRect(el);
        const key = r ? JSON.stringify(r) : 'hidden';
        if (key === last) return;
        last = key;
        if (r) h.show(r);
        else h.hide();
      };
      const schedule = () => {
        if (live && !raf) raf = requestAnimationFrame(place);
      };
      schedule();
      // The dialog animates in with a transform, which no observer reports: poll as well.
      const timer = setInterval(schedule, 200);
      window.addEventListener('scroll', schedule, true);
      window.addEventListener('resize', schedule);
      const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
      ro?.observe(el);
      // Hidden at once when the app lock comes up, not on the next poll.
      const offCover = subscribeAppCovered(() => {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        place();
      });
      return () => {
        live = false;
        offCover();
        if (raf) cancelAnimationFrame(raf);
        clearInterval(timer);
        window.removeEventListener('scroll', schedule, true);
        window.removeEventListener('resize', schedule);
        ro?.disconnect();
        getHost()?.hide();
      };
    }, []);

    return (
      <div ref={ref} className="h-full w-full" data-testid="android-bank-page" aria-label={t('refresh.bankPage.title')}>
        {!host && <p className="p-4 text-sm text-muted-foreground">{t('refresh.bankPage.closed')}</p>}
      </div>
    );
  }
  return AndroidBankPage;
}

/** Tests pass fake plugins; the app uses the registered native ones. */
export function createAndroidRefreshPlatform(o: { plugin?: BankWebViewPlugin; screenAwake?: ScreenAwakePlugin; diagnostics?: DiagnosticsPlugin } = {}): RefreshPlatform {
  let current: PlacedBankHost | null = null;
  const getHost = () => current;
  const screen = createScreenHolder(() => o.screenAwake ?? getScreenAwakePlugin());
  return {
    device: ANDROID_DEVICE,
    adapters: ANDROID_ADAPTERS,
    createHost(secrets) {
      current = new PlacedBankHost(createRefreshHost({ adapters: ANDROID_ADAPTERS, secrets, native: true, ...(o.plugin ? { plugin: o.plugin } : {}) }));
      return current;
    },
    BankPage: makeBankPage(getHost),
    smsAutofill: {
      listen: (signal) => current?.smsCode(signal) ?? Promise.resolve(null),
    },
    showKeyboard(opts) {
      const p = o.plugin ?? getBankWebViewPlugin();
      if (typeof p.showAppKeyboard !== 'function') return;
      try {
        p.showAppKeyboard({ takeFocus: opts?.takeFocus !== false }).catch(ignore);
      } catch {
        // A plugin that throws instead of rejecting: the person taps the field.
      }
    },
    async endSession() {
      const h = current;
      current = null;
      if (h) await h.close();
    },
    holdScreenOn: () => screen.hold(),
    diagnostics: {
      async env() {
        const env = await nativeEnv(o.diagnostics ?? getDiagnosticsPlugin()).catch(() => ({}));
        // The bank view's layout and size, read natively (no script on the bank page).
        const view = await (o.plugin ?? getBankWebViewPlugin()).viewInfo().catch(() => null);
        if (!view) return env;
        const layout = oneOf(view.layout, ['mobile', 'desktop'] as const);
        const orientation = oneOf(view.orientation, ['portrait', 'landscape'] as const);
        const width = intIn(Math.round(view.width), 1, 9999);
        const height = intIn(Math.round(view.height), 1, 9999);
        return { ...env, ...(layout ? { layout } : {}), ...(orientation ? { orientation } : {}), ...(width ? { width } : {}), ...(height ? { height } : {}) };
      },
      listen(onEvent) {
        const p = o.plugin ?? getBankWebViewPlugin();
        if (typeof p.addListener !== 'function') return () => undefined;
        return listenBankPageEvents({ addListener: p.addListener.bind(p) }, onEvent);
      },
    },
  };
}

let androidPlatform: RefreshPlatform | null = null;

/**
 * The platform for where the app runs: the Android one inside the Android
 * app with the BankWebView plugin, null in a browser (the dialog then says
 * refresh runs in the Android app). One instance per app, so the bank page
 * always reaches the host of the run that is going.
 */
export function defaultRefreshPlatform(): RefreshPlatform | null {
  if (!isRefreshAvailable()) return null;
  androidPlatform ??= createAndroidRefreshPlatform();
  return androidPlatform;
}
