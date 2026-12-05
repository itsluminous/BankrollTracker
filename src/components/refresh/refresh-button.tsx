'use client';

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import type { RefreshDeps } from '@/lib/refresh-ui/deps';
import { cn } from '@/lib/utils';
import { useRefreshController, type RefreshBadge } from '@/hooks/use-refresh-controller';
import { Button } from '@/components/ui/button';
import { RefreshDialog } from './refresh-dialog';

const LABEL_KEY: Record<RefreshBadge, string> = {
  idle: 'refresh.button',
  running: 'refresh.buttonRunning',
  needs_you: 'refresh.buttonNeedsYou',
  partial: 'refresh.buttonPartial',
};

/** The icon alone, for the header and the dev preview. */
export function RefreshIconButton({ badge, onClick, showLabel = false }: { badge: RefreshBadge; onClick: () => void; showLabel?: boolean }) {
  const { t } = useTranslation();
  const label = t(LABEL_KEY[badge]);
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

export interface RefreshButtonProps {
  deps: RefreshDeps;
  /** Opens the existing data entry form for today. */
  onAddByHand: () => void;
  showLabel?: boolean;
}

/**
 * The header's Refresh icon. Its dot means a refresh needs the user (primary)
 * or the last one partly failed (destructive); it spins while running. The
 * refresh keeps going when the dialog closes, and the icon shows it.
 */
export function RefreshButton({ deps, onAddByHand, showLabel = false }: RefreshButtonProps) {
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
  return (
    <>
      <RefreshIconButton badge={controller.badge} onClick={() => setOpen(true)} showLabel={showLabel} />
      <RefreshDialog
        open={open}
        onOpenChange={setOpen}
        controller={controller}
        platform={deps.platform}
        clock={deps.clock}
        onAddByHand={onAddByHand}
      />
    </>
  );
}
