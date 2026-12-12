"use client";

import * as React from 'react';
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useVault } from '@/components/vault/vault-context';
import { installSettingsBack } from './settings-back';

export const SETTINGS_PATH = '/settings';
export const SETTINGS_PAGES = {
  bankLogins: '/settings/bank-logins',
  appLock: '/settings/app-lock',
  vault: '/settings/vault',
  refreshLogs: '/settings/refresh-logs',
} as const;

/**
 * A one-shot mark that a Settings page was opened from the page its back arrow points to, through
 * an in-app link (openedFrom, on the link's click). The opened page reads it once and clears it,
 * so the arrow goes back in history only when the entry before is that page, and never on a stale
 * mark (a page loaded from the address bar, a reload, a link from elsewhere).
 */
const OPENED_FROM_KEY = 'bankroll.settings.openedFrom';

export function markOpenedFrom(from: string, to: string): void {
  try {
    window.sessionStorage.setItem(OPENED_FROM_KEY, JSON.stringify({ from, to }));
  } catch {
    // Without session storage the arrow opens its page as a link.
  }
}

function takeOpenedFrom(): { from: string; to: string } | null {
  try {
    const raw = window.sessionStorage.getItem(OPENED_FROM_KEY);
    window.sessionStorage.removeItem(OPENED_FROM_KEY);
    const v = JSON.parse(raw ?? 'null') as unknown;
    if (typeof v !== 'object' || v === null) return null;
    const { from, to } = v as { from?: unknown; to?: unknown };
    return typeof from === 'string' && typeof to === 'string' ? { from, to } : null;
  } catch {
    return null;
  }
}

/**
 * The frame of every Settings page (mockups-v3.html): a sticky header with a back arrow and the
 * page's title, "Lock now" while the vault is unlocked where `showLock`, and the page's content.
 * The arrow goes back in history when this page was opened from the page it points to (so Back
 * on Android, which also goes back, never returns to a page the arrow just left); otherwise it
 * opens that page.
 */
export function SettingsPage({
  title,
  path,
  backHref = SETTINGS_PATH,
  backLabel,
  showLock = false,
  children,
}: {
  title: string;
  /** This page's own path, as in SETTINGS_PAGES. */
  path?: string;
  backHref?: string;
  backLabel?: string;
  showLock?: boolean;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const vault = useVault();
  const cameFromBack = React.useRef<boolean | null>(null);

  React.useEffect(() => {
    // Decided once per mount (a development double effect must not read this page's own write).
    if (cameFromBack.current === null) {
      const mark = takeOpenedFrom();
      cameFromBack.current = mark !== null && mark.from === backHref && mark.to === path && window.history.length > 1;
    }
  }, [path, backHref]);

  // Android's Back asks this page first (MainActivity settingsBack): close a dialog, or hand on under the lock.
  React.useEffect(() => installSettingsBack(), []);

  const onBack = (e: React.MouseEvent) => {
    if (cameFromBack.current !== true) return;
    e.preventDefault();
    window.history.back();
  };

  return (
    <div className="flex min-h-screen w-full flex-col bg-background">
      <header className="sticky top-0 z-10 flex h-16 items-center gap-3 border-b bg-background/80 px-4 backdrop-blur-sm md:px-6">
        <Button asChild variant="ghost" size="icon" aria-label={backLabel ?? t('settings.backToSettings')}>
          <Link href={backHref} onClick={onBack}>
            <ArrowLeft className="h-5 w-5" />
          </Link>
        </Button>
        <h1 className="text-xl font-semibold text-foreground">{title}</h1>
        {showLock && vault.status === 'unlocked' ? (
          <Button variant="outline" size="sm" className="ml-auto" onClick={vault.lock}>
            <Lock className="mr-2 h-4 w-4" />
            {t('vault.lockNow')}
          </Button>
        ) : null}
      </header>
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:gap-6 md:p-8">{children}</main>
    </div>
  );
}
