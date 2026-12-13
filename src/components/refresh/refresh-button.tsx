'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import type { RunSummary } from '@/lib/refresh';
import type { RefreshDeps } from '@/lib/refresh-ui/deps';
import { cn } from '@/lib/utils';
import { useRefreshController, type RefreshBadge } from '@/hooks/use-refresh-controller';
import { useReportRefreshBusy } from '@/lib/app-lock/refresh-activity';
import { Button } from '@/components/ui/button';
import { RefreshDialog } from './refresh-dialog';

/** The translation key that names the refresh state: the Refresh button's and menu row's label. */
export const REFRESH_LABEL_KEY: Record<RefreshBadge, string> = {
  idle: 'refresh.button',
  running: 'refresh.buttonRunning',
  needs_you: 'refresh.buttonNeedsYou',
  partial: 'refresh.buttonPartial',
};

/** The icon alone, for the header and the dev preview. */
export function RefreshIconButton({ badge, onClick, showLabel = false }: { badge: RefreshBadge; onClick: () => void; showLabel?: boolean }) {
  const { t } = useTranslation();
  const label = t(REFRESH_LABEL_KEY[badge]);
  return (
    <Button variant="outline" onClick={onClick} aria-label={label} title={label} className="relative" data-badge={badge}>
      <RefreshCw className={cn('h-4 w-4', showLabel && 'mr-2', badge === 'running' && 'animate-spin')} aria-hidden />
      {showLabel && <span>{t('refresh.button')}</span>}
      {(badge === 'needs_you' || badge === 'partial') && (
        <span
          aria-hidden
          className={cn(
            'absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full ring-2 ring-background',
            badge === 'needs_you' ? 'bg-primary' : 'bg-destructive',
          )}
        />
      )}
    </Button>
  );
}

export interface RefreshLauncherProps {
  deps: RefreshDeps;
  /** Opens the existing data entry form for today. */
  onAddByHand: () => void;
  /** The person closed the dialog after a run finished (see RefreshDialogProps.onSummaryClosed). */
  onSummaryClosed?: (summary: RunSummary, savedThisVisit: boolean) => void;
  /** Draws whatever opens the refresh: given the badge state and the function that opens the dialog. */
  children: (refresh: { badge: RefreshBadge; openRefresh: () => void }) => ReactNode;
}

/**
 * Owns a refresh: its controller and the Refresh dialog (with the full-screen
 * run view). The control that opens it is the caller's, so the header's 3-dot
 * menu and the plain Refresh button share one refresh. The dialog sits beside
 * that control, never inside it, so a menu that unmounts when it closes leaves
 * the dialog open. The refresh keeps going when the dialog closes.
 */
export function RefreshLauncher({ deps, onAddByHand, onSummaryClosed, children }: RefreshLauncherProps) {
  const controller = useRefreshController(deps);
  const [open, setOpen] = useState(false);
  // A run that finished while the dialog was closed ends its bank login session at once; the
  // summary still shows when the dialog opens. (With the dialog open, closing it ends the session.)
  // Not after a security stop: the dialog hands that bank page over to finish by hand, so it stays
  // until the dialog that shows it is closed.
  const finishedUnseen = !open && controller.state.phase === 'finished' && !controller.state.view.securityStop;
  const platform = deps.platform;
  useEffect(() => {
    if (finishedUnseen) platform?.endSession?.().catch(() => undefined);
  }, [finishedUnseen, platform]);
  // The app lock waits while a run goes, or while a bank page is handed over to finish by hand.
  const s = controller.state;
  useReportRefreshBusy(s.phase === 'running' || (open && s.phase === 'finished' && Boolean(s.view.securityStop)));
  return (
    <>
      {children({ badge: controller.badge, openRefresh: () => setOpen(true) })}
      <RefreshDialog
        open={open}
        onOpenChange={setOpen}
        controller={controller}
        platform={deps.platform}
        clock={deps.clock}
        onAddByHand={onAddByHand}
        onSummaryClosed={onSummaryClosed}
      />
    </>
  );
}

export interface RefreshButtonProps {
  deps: RefreshDeps;
  /** Opens the existing data entry form for today. */
  onAddByHand: () => void;
  showLabel?: boolean;
}

/**
 * A Refresh icon that opens the refresh. Its dot means a refresh needs the user
 * (primary) or the last one partly failed (destructive); it spins while running.
 */
export function RefreshButton({ deps, onAddByHand, showLabel = false }: RefreshButtonProps) {
  return (
    <RefreshLauncher deps={deps} onAddByHand={onAddByHand}>
      {({ badge, openRefresh }) => <RefreshIconButton badge={badge} onClick={openRefresh} showLabel={showLabel} />}
    </RefreshLauncher>
  );
}
