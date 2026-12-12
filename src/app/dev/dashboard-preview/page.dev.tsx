"use client";

/**
 * DEV-ONLY PREVIEW. Routed only under `next dev` (see next.config.ts: the
 * `dev.tsx` page extension exists only in the development phase), so it is
 * never part of `next build` or a static export. It lays out the dashboard
 * as the app does (header and 3-dot menu, the day card, the trend graph) with
 * synthetic accounts, for checking both themes. It makes no network call.
 *
 * Query: ?theme=light|dark (absent: the app's own theme wiring)
 *   &view=day|form|trend|calendar|db-unavailable
 *     day            - the daily view (default)
 *     form           - the data entry form for the day
 *     trend          - the balance trend graph over synthetic days
 *     calendar       - the date picker dialog open
 *     db-unavailable - the screen shown when the database cannot be reached
 *   &toast=success|error  - also show a toast as the app shows one
 *   &history=long         - with view=trend: about two years of synthetic days,
 *                           with skipped days and a 26-day gap, for the zoom levels
 *   &link=<date>          - the page as a link with ?date=<date> opens it: the day and the
 *                           toast use-link-landing would pick (resolveLinkDay, noticeToast),
 *                           with the synthetic days and today = 5 Dec 2026
 *   &clipboard=show       - shows the text the Copy button puts on the clipboard
 *   &badge=idle|running|needs_you|partial - the 3-dot menu's refresh badge (default partial)
 *   &fds=open             - with view=day: opens every account's FD Maturity Details
 */
import * as React from 'react';
import { useSearchParams } from 'next/navigation';
import { addDays, format } from 'date-fns';
import { DashboardHeader } from '@/components/dashboard-header';
import { HeaderMenuButton } from '@/components/header-menu';
import { DatabaseUnavailable } from '@/components/database-unavailable';
import DailyView from '@/components/daily-view';
import DataEntryForm from '@/components/data-entry-form';
import TrendGraph from '@/components/trend-graph';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useIsMobile } from '@/hooks/use-mobile';
import { useToast } from '@/hooks/use-toast';
import type { Account, DailyRecord } from '@/lib/types';
import type { RefreshBadge } from '@/hooks/use-refresh-controller';
import { applyPreviewTheme, previewTheme } from '@/lib/dev-preview/preview-theme';
import { dayToDate, resolveLinkDay } from '@/lib/app-links/link-date';
import { noticeToast } from '@/hooks/use-link-landing';
import { useTranslation } from 'react-i18next';

const DAY = new Date(2026, 11, 5);
const BADGES: readonly RefreshBadge[] = ['idle', 'running', 'needs_you', 'partial'];

const account = (n: number, bankName: string, balance: number, fds: Account['fds'] = []): Account => ({
  id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`,
  holderName: `User${n}`,
  bankName,
  accountNumber: `XXXX${String(n).repeat(4)}`,
  balance,
  fds,
});

function recordFor(date: Date, drift: number): DailyRecord {
  return {
    date: format(date, 'yyyy-MM-dd'),
    accounts: [
      account(1, 'HDFC Bank', 52000 + drift * 900, [
        { id: '00000000-0000-4000-8000-000000000201', principal: 100000, maturityDate: '2027-03-31' },
        { id: '00000000-0000-4000-8000-000000000202', principal: 50000, maturityDate: '2026-12-01' },
      ]),
      account(2, 'Punjab National Bank', 18000 - drift * 150),
      account(3, 'Others', 4200.5),
    ],
  };
}

const RECORD = recordFor(DAY, 0);
const HISTORY: DailyRecord[] = Array.from({ length: 24 }, (_, i) => recordFor(addDays(DAY, i - 23), Math.round(Math.sin(i / 3) * 6 + i / 2)));

/** About two years ending at DAY: roughly one day in five skipped, and no record 8 Jun - 3 Jul 2025. */
const LONG_HISTORY: DailyRecord[] = (() => {
  const out: DailyRecord[] = [];
  const first = new Date(2025, 0, 1);
  const gapStart = new Date(2025, 5, 8).getTime();
  const gapEnd = new Date(2025, 6, 3).getTime();
  for (let i = 0, d = first; d.getTime() <= DAY.getTime(); i += 1, d = addDays(first, i)) {
    const skipped = (i * 7919) % 11 < 2;
    if (skipped || (d.getTime() >= gapStart && d.getTime() <= gapEnd)) continue;
    out.push(recordFor(d, Math.round(Math.sin(i / 9) * 8 + i / 12)));
  }
  return out;
})();

function DashboardPreview() {
  const params = useSearchParams();
  const theme = previewTheme(params.get('theme'));
  const view = params.get('view') ?? 'day';
  const toastKind = params.get('toast');
  const history = params.get('history') === 'long' ? LONG_HISTORY : HISTORY;
  const isMobile = useIsMobile();
  const { toast } = useToast();
  const [calendarOpen, setCalendarOpen] = React.useState(view === 'calendar');
  const { t } = useTranslation();
  const linkRaw = params.get('link');
  const target = React.useMemo(
    () => (linkRaw === null ? null : resolveLinkDay({ raw: linkRaw, recordDays: HISTORY.map((r) => r.date), today: format(DAY, 'yyyy-MM-dd') })),
    [linkRaw],
  );
  const shownDay = target ? dayToDate(target.day) : DAY;
  const shownRecord = target ? (HISTORY.find((r) => r.date === target.day) ?? RECORD) : RECORD;
  const [clipboard, setClipboard] = React.useState<string | null>(null);
  const showClipboard = params.get('clipboard') === 'show';
  const badgeParam = params.get('badge');
  const badge: RefreshBadge = badgeParam !== null && (BADGES as readonly string[]).includes(badgeParam) ? (badgeParam as RefreshBadge) : 'partial';
  const openFds = params.get('fds') === 'open';

  React.useEffect(() => {
    if (!openFds || view !== 'day') return;
    // The accordion is uncontrolled; press each closed FD trigger once, as a user would.
    // shownRecord.date is a dependency because DailyView remounts (key) when the shown day changes.
    const frame = requestAnimationFrame(() => {
      document.querySelectorAll<HTMLButtonElement>('button[data-state="closed"]').forEach((b) => {
        if (b.textContent?.trim() === t('dailyView.fdMaturityDetails')) b.click();
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [openFds, view, t, shownRecord.date]);

  React.useEffect(() => {
    if (!showClipboard || !navigator.clipboard) return;
    const original = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = async (text: string) => {
      setClipboard(text);
      return original(text).catch(() => undefined);
    };
    return () => {
      navigator.clipboard.writeText = original;
    };
  }, [showClipboard]);

  React.useEffect(() => {
    if (target?.notice) toast(noticeToast(target, t));
  }, [target, toast, t]);

  React.useEffect(() => {
    applyPreviewTheme(theme);
  }, [theme]);

  React.useEffect(() => {
    // The two toast styles the app uses: success (data-entry-form, account-edit-dialog) and destructive.
    if (toastKind === 'success') toast({ title: 'Saved', description: 'The day was saved.', variant: 'success' });
    if (toastKind === 'error') toast({ variant: 'destructive', title: 'Could not save', description: 'The day was not saved. Try again.' });
  }, [toastKind, toast]);

  if (view === 'db-unavailable') return <DatabaseUnavailable />;

  const dateTitle = (
    <Button variant="ghost" className="text-xl font-semibold text-foreground p-0 h-auto underline text-blue-600 dark:text-primary dark:hover:text-accent-foreground" onClick={() => setCalendarOpen(true)}>
      {format(shownDay, 'dd MMMM yyyy')}
    </Button>
  );

  return (
    <div className="flex min-h-screen w-full flex-col bg-background">
      <DashboardHeader
        view={view === 'trend' ? 'trend' : 'dashboard'}
        onViewChange={() => undefined}
        isMobile={isMobile}
        menu={<HeaderMenuButton badge={badge} onRefresh={() => undefined} onLogout={() => undefined} />}
      />
      <main className="flex flex-1 flex-col gap-4 p-4 md:gap-8 md:p-8">
        {view === 'trend' ? (
          <Card>
            <TrendGraph title="Balance Trend" allRecords={history} />
          </Card>
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>{dateTitle}</CardTitle>
            </CardHeader>
            <CardContent>
              {view === 'form' ? (
                <DataEntryForm initialData={RECORD} selectedDate={DAY} onSave={async () => ({ ok: true })} onCancel={() => undefined} />
              ) : (
                <DailyView key={shownRecord.date} record={shownRecord} onEdit={() => undefined} onAccountUpdate={() => ({ ok: true })} />
              )}
            </CardContent>
          </Card>
        )}
        {showClipboard && (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Clipboard (dev preview only)</CardTitle>
            </CardHeader>
            <CardContent>
              <pre data-testid="preview-clipboard" className="whitespace-pre-wrap break-all text-sm font-mono text-foreground">
                {clipboard ?? 'Press Copy.'}
              </pre>
            </CardContent>
          </Card>
        )}
      </main>
      <Dialog open={calendarOpen} onOpenChange={setCalendarOpen}>
        <DialogContent className="w-auto max-w-fit">
          <DialogHeader>
            <DialogTitle>Select a date</DialogTitle>
            <DialogDescription>View or enter data for a date.</DialogDescription>
          </DialogHeader>
          <Calendar
            mode="single"
            selected={DAY}
            defaultMonth={DAY}
            modifiers={{ hasData: HISTORY.map((r) => new Date(`${r.date}T00:00:00`)) }}
            modifiersClassNames={{ hasData: 'has-data' }}
            className="p-0"
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function DashboardPreviewPage() {
  return (
    <React.Suspense fallback={null}>
      <DashboardPreview />
    </React.Suspense>
  );
}
