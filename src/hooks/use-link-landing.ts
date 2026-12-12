"use client";

import * as React from 'react';
import { format } from 'date-fns';
import { useTranslation } from 'react-i18next';
import type { ReadonlyURLSearchParams } from 'next/navigation';
import { useToast } from '@/hooks/use-toast';
import { useAppLock } from '@/components/app-lock/app-lock-context';
import type { AppLockContextValue } from '@/components/app-lock/app-lock-context';
import { dayToDate, parseDayParam, resolveLinkDay, type LinkTarget } from '@/lib/app-links/link-date';
import { subscribeArrival, takeArrival, takeUnknownLink, type Arrival } from '@/lib/app-links/arrival';

/**
 * The app lock is open (or there is none): a link may be applied and its notice shown. While the
 * app is away (in the background, the lock not yet decided on its return) it is not open either.
 */
export function lockOpen(lock: AppLockContextValue | null): boolean {
  return lock === null || (lock.status !== 'locked' && lock.status !== 'pending-lock' && lock.away !== true);
}

/**
 * The URL the page was loaded with is checked once per page load, not once per mount: coming back
 * to the dashboard (Back from Settings) must not treat a day picked in the app as a link.
 */
let urlChecked = false;

/** Tests only: forget that the page's URL was checked. */
export function resetLinkLandingForTests(): void {
  urlChecked = false;
}

interface Router {
  push(href: string): void;
  replace(href: string): void;
}

export interface LinkLandingOptions {
  /** The day records are still loading. */
  loading: boolean;
  /** The days that have balances, yyyy-MM-dd. */
  recordDays: readonly string[];
  pathname: string;
  searchParams: ReadonlyURLSearchParams | URLSearchParams;
  router: Router;
  /** Today, yyyy-MM-dd; injectable for tests. */
  today?: () => string;
}

/**
 * Applies links to the dashboard (DECISIONS.md D3): the URL the page was loaded with, a link the
 * Android app was opened with (arrival.ts), and the not-found page's hand-over. Each is resolved by
 * resolveLinkDay; when the link's own day is not shown, a toast says why and which day is shown.
 * Nothing happens until the day records are loaded and the app lock is open, so a link never shows
 * a day, or a notice, over or before the lock screen. In-app navigation is not checked, except that
 * a missing or unreadable date still falls back to the latest day silently (as before).
 */
export function useLinkLanding({ loading, recordDays, pathname, searchParams, router, today = todayLocal }: LinkLandingOptions): void {
  const { t } = useTranslation();
  const { toast } = useToast();
  const unlocked = lockOpen(useAppLock());
  const [arrivals, setArrivals] = React.useState(0);

  React.useEffect(() => subscribeArrival(() => setArrivals((n) => n + 1)), []);

  React.useEffect(() => {
    if (loading || !unlocked) return;
    // The password reset's callback (/?code=...) is ProtectedRoute's to redirect; rewriting the URL
    // here would drop the code it reads. Any other auth-looking value is junk, corrected as usual.
    if ((pathname.replace(/\/+$/, '') || '/') === '/' && searchParams.get('code')) return;
    const first = !urlChecked;
    urlChecked = true;

    let arrival: Arrival | null = takeArrival();
    // The URL's own view and form state, kept only when the URL itself is the link.
    let fromUrl = false;
    if (first) {
      const unknown = takeUnknownLink();
      if (!arrival) {
        arrival = unknown ? { kind: 'unknown' } : { kind: 'day', raw: searchParams.get('date') };
        fromUrl = true;
      }
    }
    let quiet = false;
    if (!arrival) {
      const raw = searchParams.get('date');
      if (parseDayParam(raw) !== null) return;
      arrival = { kind: 'day', raw };
      fromUrl = true;
      quiet = true;
    }

    const editing = fromUrl && searchParams.get('editing') === 'true';
    const target = resolveLinkDay({
      raw: arrival.kind === 'day' ? arrival.raw : null,
      recordDays,
      today: today(),
      editing,
      unknownLink: arrival.kind === 'unknown',
    });

    const params = new URLSearchParams();
    params.set('date', target.day);
    if (fromUrl && searchParams.get('view') === 'trend') params.set('view', 'trend');
    if (editing && target.notice === null) params.set('editing', 'true');
    const base = fromUrl ? pathname : '/';
    const next = `${base}?${params.toString()}`;
    if (next !== `${pathname}?${searchParams.toString()}`) {
      // The page's own URL is corrected in place; a link that arrived later is a step back can undo.
      if (first || fromUrl) router.replace(next);
      else router.push(next);
    }
    if (target.notice && !quiet) toast(noticeToast(target, t));
  }, [loading, unlocked, arrivals, recordDays, pathname, searchParams, router, today, t, toast]);
}

function todayLocal(): string {
  return format(new Date(), 'yyyy-MM-dd');
}

const shown = (day: string) => format(dayToDate(day), 'dd MMM yyyy');

export function noticeToast(target: LinkTarget, t: (key: string, o?: Record<string, string>) => string): { title: string; description: string } {
  const day = shown(target.day);
  const asked = target.asked ? shown(target.asked) : '';
  const description =
    target.notice === 'noRecord'
      ? t('appLinks.showingNearest', { day })
      : target.dayHasRecord
        ? t('appLinks.showingLatest', { day })
        : t('appLinks.showingToday');
  return { title: t(`appLinks.${target.notice}`, { asked }), description };
}
