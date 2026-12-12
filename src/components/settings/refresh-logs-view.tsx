"use client";

import * as React from 'react';
import { format } from 'date-fns';
import { useTranslation } from 'react-i18next';
import { Copy, Download, RefreshCw, Share2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { duration, firstFailure, formatLog, logFileName, runBanks, runOutcome, type RunOutcome } from '@/lib/diagnostics/format';
import type { LogRecord } from '@/lib/diagnostics/record';
import type { LogSharer } from '@/lib/diagnostics/share';
import { isRefreshAvailable } from '@/lib/refresh/hosts';
import { SETTINGS_PAGES, SettingsPage } from './settings-page';
import { useLogSharer, useRefreshLogs } from './refresh-log-source';

const BADGE: Record<RunOutcome, 'secondary' | 'destructive'> = {
  stopped: 'secondary',
  interrupted: 'secondary',
  failed: 'destructive',
  partial: 'destructive',
};

const whenOf = (r: LogRecord) => format(new Date(r.run.startedAt), 'EEE d MMM · HH:mm');

function useReason(r: LogRecord): string {
  const { t } = useTranslation();
  const outcome = runOutcome(r);
  if (outcome === 'stopped') return t('refreshLogs.reasonStopped', { duration: duration(r.run.startedAt, r.run.finishedAt) });
  if (outcome === 'interrupted') return t('refreshLogs.reasonInterrupted');
  const notDone = r.steps.filter((s) => s.status !== 'done').length;
  if (outcome === 'partial') return t('refreshLogs.reasonPartial', { failed: notDone, total: r.steps.length });
  const code = firstFailure(r);
  return code ? t(`refresh.error.${code}`, { defaultValue: t('refreshLogs.reasonFailed') }) : t('refreshLogs.reasonFailed');
}

function LogRow({ record, stepsOnly, onShare }: { record: LogRecord; stepsOnly: boolean; onShare: () => void }) {
  const { t } = useTranslation();
  const outcome = runOutcome(record);
  const when = whenOf(record);
  const reason = useReason(record);
  return (
    <li className="flex items-center gap-3 border-b py-3 first:pt-0 last:border-b-0" data-testid={`refresh-log-${record.run.id}`}>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2 font-semibold leading-tight">
          <span>{when}</span>
          <Badge variant={BADGE[outcome]}>{t(`refreshLogs.status.${outcome}`)}</Badge>
        </div>
        <p className="line-clamp-2 text-sm text-muted-foreground">
          {runBanks(record).join(', ')} {'\u00b7'} {reason}
          {stepsOnly ? ` \u00b7 ${t('refreshLogs.stepsOnly')}` : ''}
        </p>
      </div>
      <Button size="sm" variant="outline" onClick={onShare} aria-label={t('refreshLogs.shareNamed', { when })}>
        <Share2 className="mr-2 h-4 w-4" />
        {t('refreshLogs.share')}
      </Button>
    </li>
  );
}

/** The exact text that would leave the app, then the ways to send it. Nothing leaves before this. */
export function LogPreviewDialog({ record, sharer, onClose }: { record: LogRecord | null; sharer: LogSharer; onClose: () => void }) {
  const { t } = useTranslation();
  const [note, setNote] = React.useState<string | null>(null);
  const text = React.useMemo(() => (record ? formatLog(record) : ''), [record]);
  React.useEffect(() => setNote(null), [record]);
  const title = record ? t('refreshLogs.previewTitle', { when: format(new Date(record.run.startedAt), 'EEE d MMM, HH:mm') }) : '';

  const copy = async () => setNote((await sharer.copy(text)) ? t('refreshLogs.copied') : t('refreshLogs.copyFailed'));
  const share = async () => {
    const r = await sharer.share(title, text);
    setNote(r === 'failed' ? t('refreshLogs.shareFailed') : null);
  };
  const download = () => {
    if (record) setNote(sharer.downloadText(logFileName(record), text) ? null : t('refreshLogs.downloadFailed'));
  };
  const canShare = sharer.native || sharer.webShare;

  return (
    <Dialog open={record !== null} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent className="flex max-h-[90vh] flex-col">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t('refreshLogs.previewBody')}</DialogDescription>
        </DialogHeader>
        <pre
          data-testid="refresh-log-text"
          className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 font-mono text-xs leading-relaxed text-foreground"
          tabIndex={0}
        >
          {text}
        </pre>
        {note ? (
          <p role="status" className="text-sm text-muted-foreground">
            {note}
          </p>
        ) : null}
        <DialogFooter className="flex-row flex-wrap gap-2 sm:justify-end sm:space-x-0">
          <Button variant="outline" className="flex-1 sm:flex-none" onClick={() => void copy()}>
            <Copy className="mr-2 h-4 w-4" />
            {t('refreshLogs.copy')}
          </Button>
          {sharer.download ? (
            <Button variant="outline" className="flex-1 sm:flex-none" onClick={download}>
              <Download className="mr-2 h-4 w-4" />
              {t('refreshLogs.download')}
            </Button>
          ) : null}
          {canShare ? (
            <Button className="flex-1 sm:flex-none" onClick={() => void share()}>
              <Share2 className="mr-2 h-4 w-4" />
              {t('refreshLogs.share')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Settings > Refresh logs (mockups-v2.html, picked by kupraki, with no on/off switch): the
 * refreshes of the last 10 days that did not finish, newest first, each with Share, which opens
 * the preview of the exact text.
 */
export function RefreshLogsView() {
  const { t } = useTranslation();
  const { state, source, reload } = useRefreshLogs();
  const sharer = useLogSharer();
  const [open, setOpen] = React.useState<LogRecord | null>(null);
  const stepsOnly = source?.kind === 'database';

  return (
    <SettingsPage title={t('refreshLogs.title')} path={SETTINGS_PAGES.refreshLogs}>
      <p className="text-sm text-muted-foreground">{stepsOnly ? t('refreshLogs.introWeb') : t('refreshLogs.introDevice')}</p>
      <Card>
        <CardContent className="space-y-3 p-4">
          {(!source && isRefreshAvailable()) || (state.status === 'ready' && state.records.length === 0) ? (
            <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">{t('refreshLogs.empty')}</p>
          ) : !source || state.status === 'loading' ? (
            <div className="space-y-3">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : state.status === 'failed' ? (
            <div className="space-y-2">
              <p role="alert" className="text-sm text-destructive">
                {t('refreshLogs.loadFailed')}
              </p>
              <Button size="sm" variant="outline" onClick={reload}>
                <RefreshCw className="mr-2 h-4 w-4" />
                {t('settings.retry')}
              </Button>
            </div>
          ) : (
            <>
              <ul>
                {state.records.map((r) => (
                  <LogRow key={r.run.id} record={r} stepsOnly={stepsOnly} onShare={() => setOpen(r)} />
                ))}
              </ul>
              <p className="text-sm text-muted-foreground">{t('refreshLogs.footnote')}</p>
            </>
          )}
        </CardContent>
      </Card>
      <LogPreviewDialog record={open} sharer={sharer} onClose={() => setOpen(null)} />
    </SettingsPage>
  );
}
