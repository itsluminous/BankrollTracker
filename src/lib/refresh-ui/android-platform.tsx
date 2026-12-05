'use client';

/**
 * The refresh platform of the Android app: the real bank adapters, the native
 * BankWebView host, the bank page placed inside the Refresh dialog, and SMS
 * User Consent. Only built when isRefreshAvailable() (Android app with the
 * plugin); the web app has no platform.
 */
import { useEffect, useRef, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import type { BankAdapter } from '@/lib/refresh';
import { hdfcAdapter } from '@/lib/refresh/adapters/hdfc';
import { pnbAdapter } from '@/lib/refresh/adapters/pnb';
import { createRefreshHost, isRefreshAvailable, type BankRefreshHost, type BankViewBounds, type BankWebViewPlugin } from '@/lib/refresh/hosts';
import type { BankPageProps, RefreshPlatform } from './deps';

export const ANDROID_DEVICE = 'Android app';
export const ANDROID_ADAPTERS: readonly BankAdapter[] = [pnbAdapter, hdfcAdapter];

const CLIPS = new Set(['hidden', 'clip', 'auto', 'scroll']);

/**
 * The part of `el` the person can see: its box cut by every ancestor that
 * clips (the dialog's scroll area, the page area's rounded frame) and by the
 * viewport. null when nothing of it is on screen. CSS px of the app WebView.
 */
export function visibleRect(el: HTMLElement): BankViewBounds | null {
  const r = el.getBoundingClientRect();
  let left = r.left;
  let top = r.top;
  let right = r.right;
  let bottom = r.bottom;
  for (let p = el.parentElement; p; p = p.parentElement) {
    const cs = getComputedStyle(p);
    if (!CLIPS.has(cs.overflowX) && !CLIPS.has(cs.overflowY)) continue;
    const pr = p.getBoundingClientRect();
    left = Math.max(left, pr.left);
    top = Math.max(top, pr.top);
    right = Math.min(right, pr.right);
    bottom = Math.min(bottom, pr.bottom);
  }
  left = Math.max(left, 0);
  top = Math.max(top, 0);
  right = Math.min(right, window.innerWidth);
  bottom = Math.min(bottom, window.innerHeight);
  const width = Math.floor(right - left);
  const height = Math.floor(bottom - top);
  if (width < 1 || height < 1) return null;
  return { x: Math.round(left), y: Math.round(top), width, height };
}

const ignore = () => undefined;

/**
 * The native bank page sits over the app's WebView, so this component only
 * marks where it goes: the native view is placed on this box (clipped to what
 * is on screen, so it never covers the dialog's buttons), shown while the box
 * is mounted and on screen, and hidden when it unmounts (the dialog closed).
 * `interactive` false makes it watch-only natively: touches never reach it.
 */
function makeBankPage(getHost: () => BankRefreshHost | null): ComponentType<BankPageProps> {
  function AndroidBankPage({ interactive }: BankPageProps) {
    const { t } = useTranslation();
    const ref = useRef<HTMLDivElement>(null);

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
        const host = getHost();
        if (!live || !host) return;
        const r = visibleRect(el);
        const key = r ? `${r.x},${r.y},${r.width},${r.height}` : 'hidden';
        if (key === last) return;
        last = key;
        // Issued back to back, not awaited: the bridge runs them in order, so the page
        // is placed before it shows, and a later hide is never overtaken.
        if (r) {
          host.setBounds(r).catch(ignore);
          host.setVisible(true).catch(ignore);
        } else {
          host.setVisible(false).catch(ignore);
        }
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
        getHost()?.setVisible(false).catch(ignore);
      };
    }, []);

    return <div ref={ref} className="h-full w-full" data-testid="android-bank-page" aria-label={t('refresh.bankPage.title')} />;
  }
  return AndroidBankPage;
}

/** Tests pass a fake plugin; the app uses the registered native one. */
export function createAndroidRefreshPlatform(o: { plugin?: BankWebViewPlugin } = {}): RefreshPlatform {
  let current: BankRefreshHost | null = null;
  const getHost = () => current;
  return {
    device: ANDROID_DEVICE,
    adapters: ANDROID_ADAPTERS,
    createHost(secrets) {
      current = createRefreshHost({ adapters: ANDROID_ADAPTERS, secrets, native: true, ...(o.plugin ? { plugin: o.plugin } : {}) });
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
