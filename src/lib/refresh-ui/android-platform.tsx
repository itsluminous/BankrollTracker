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

export const ANDROID_DEVICE = 'Android app';
export const ANDROID_ADAPTERS: readonly BankAdapter[] = [pnbAdapter, hdfcAdapter];

const ignore = () => undefined;

/**
 * The run's host as the app uses it. The engine's setVisible(true) does not
 * show the native page by itself: only the Refresh dialog's bank page does,
 * once it has placed it on its box (show()). So the native page never appears
 * at its default place over the app's header, for example when the dialog was
 * closed before the bank page came up. While it is not shown, native refuses
 * fill and click (NOT_VISIBLE) and the host waits for it to be shown again.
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
  smsCode(signal?: AbortSignal): Promise<string | null> {
    return this.inner.smsCode(signal);
  }
  /** Places the native page and shows it. Both calls are issued at once: the bridge keeps their order. */
  show(bounds: BankViewBounds): void {
    if (this.ended) return;
    this.inner.setBounds(bounds).catch(ignore);
    this.inner.setVisible(true).catch(ignore);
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
/** px a clipping edge may cut into the box (its own border) and still count as fully shown. */
const EDGE_SLACK = 2;

/**
 * Where to show the native page: `el`'s box in CSS px of the app WebView, but
 * only while all of it is on screen (inside every clipping ancestor, such as
 * the dialog's scroll area, and the viewport). null otherwise: the native
 * page is a separate view that cannot be cut, and shrinking it to the visible
 * part would lay the bank page out again at every scroll.
 */
export function visibleRect(el: HTMLElement): BankViewBounds | null {
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return null;
  let left = 0;
  let top = 0;
  let right = window.innerWidth;
  let bottom = window.innerHeight;
  for (let p = el.parentElement; p; p = p.parentElement) {
    const cs = getComputedStyle(p);
    if (!CLIPS.has(cs.overflowX) && !CLIPS.has(cs.overflowY)) continue;
    const pr = p.getBoundingClientRect();
    left = Math.max(left, pr.left);
    top = Math.max(top, pr.top);
    right = Math.min(right, pr.right);
    bottom = Math.min(bottom, pr.bottom);
  }
  const inside =
    r.left >= left - EDGE_SLACK && r.top >= top - EDGE_SLACK && r.right <= right + EDGE_SLACK && r.bottom <= bottom + EDGE_SLACK;
  if (!inside) return null;
  return { x: Math.round(r.left), y: Math.round(r.top), width: Math.floor(r.width), height: Math.floor(r.height) };
}

/**
 * The native bank page sits over the app's WebView, so this component only
 * marks where it goes: the native view is placed on this box and shown while
 * the box is mounted and fully on screen, hidden otherwise (scrolled out of
 * the dialog, the dialog closed), so it never covers the dialog's buttons.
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
        const r = visibleRect(el);
        const key = r ? `${r.x},${r.y},${r.width},${r.height}` : 'hidden';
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
      return () => {
        live = false;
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

/** Tests pass a fake plugin; the app uses the registered native one. */
export function createAndroidRefreshPlatform(o: { plugin?: BankWebViewPlugin } = {}): RefreshPlatform {
  let current: PlacedBankHost | null = null;
  const getHost = () => current;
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
    async endSession() {
      const h = current;
      current = null;
      if (h) await h.close();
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
