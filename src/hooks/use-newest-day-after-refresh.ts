"use client";

import * as React from 'react';
import type { ReadonlyURLSearchParams } from 'next/navigation';
import type { RunSummary } from '@/lib/refresh';
import { useAppLock } from '@/components/app-lock/app-lock-context';
import { lockOpen } from './use-link-landing';

/** The latest of yyyy-MM-dd days (they sort as text), or null when there are none. */
export function newestDay(days: readonly string[]): string | null {
  let best: string | null = null;
  for (const d of days) if (best === null || d > best) best = d;
  return best;
}

/** The run stored at least one account, so there is a day to show. */
export function savedAnything(summary: RunSummary): boolean {
  return summary.accounts.some((a) => a.saved);
}

interface Router {
  replace(href: string): void;
}

export interface NewestDayAfterRefreshOptions {
  /** The days that have balances, yyyy-MM-dd. */
  recordDays: readonly string[];
  /** Reloads the days; resolves once what is stored now is shown. */
  reload: () => Promise<void>;
  /** The entry form is open: a reload or a day change would drop what is being typed. */
  editing: boolean;
  pathname: string;
  searchParams: ReadonlyURLSearchParams | URLSearchParams;
  router: Router;
}

/**
 * The dashboard's answer to a closed refresh summary (DECISIONS.md D3-D5): when the run stored an
 * account, the days are reloaded and the newest day with balances is shown, whichever day was
 * open before. A run that stored nothing leaves the day as it is, and so does an open entry form.
 * The day changes only while the app lock is open, and replaces the URL (it corrects a stale day,
 * as use-link-landing corrects a page's own URL), so Back does not step to the older day.
 * Returns the function the Refresh dialog calls with the summary it closed.
 */
export function useNewestDayAfterRefresh({ recordDays, reload, editing, pathname, searchParams, router }: NewestDayAfterRefreshOptions): (summary: RunSummary) => void {
  const unlocked = lockOpen(useAppLock());
  // The latest closed summary that stored something; ready once its reload settled.
  const [pending, setPending] = React.useState<{ id: number; ready: boolean } | null>(null);
  const seq = React.useRef(0);
  const editingRef = React.useRef(editing);
  editingRef.current = editing;

  const onSummaryClosed = React.useCallback(
    (summary: RunSummary) => {
      if (!savedAnything(summary) || editingRef.current) return;
      const id = ++seq.current;
      setPending({ id, ready: false });
      const settle = () => setPending((p) => (p && p.id === id ? { id, ready: true } : p));
      reload().then(settle, settle);
    },
    [reload],
  );

  React.useEffect(() => {
    if (!pending?.ready || !unlocked) return;
    setPending(null);
    if (editing) return;
    const day = newestDay(recordDays);
    if (day === null || day === searchParams.get('date')) return;
    const params = new URLSearchParams(searchParams.toString());
    params.set('date', day);
    router.replace(`${pathname}?${params.toString()}`);
  }, [pending, unlocked, editing, recordDays, searchParams, pathname, router]);

  return onSummaryClosed;
}
