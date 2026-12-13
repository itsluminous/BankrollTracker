'use client';

import { useEffect, useRef, useState } from 'react';
import { format } from 'date-fns';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Lock } from 'lucide-react';
import type { Clock, RunSummary } from '@/lib/refresh';
import type { RefreshPlatform } from '@/lib/refresh-ui/deps';
import { securityHalter, stepReasonKey } from '@/lib/refresh-ui/view-state';
import type { RefreshChoice, RefreshController } from '@/hooks/use-refresh-controller';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { RunSummaryView } from './run-panel';
import { RunScreen } from './run-screen';
import { describeStoredStep } from './step-text';
import { LoginBlockNotice } from './login-block-notice';
import { WebRefreshPanel } from './web-refresh-panel';

export interface RefreshDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  controller: RefreshController;
  platform: RefreshPlatform | null;
  clock: Clock;
  /** Opens the existing data entry form for today. */
  onAddByHand: () => void;
  /**
   * The person closed the dialog after a run finished in this visit: on its summary, or on a screen
   * a later "Retry failed only" left (a locked vault). Gets the summary on screen, else the last one
   * that stored an account. savedThisVisit: a run since the dialog last started fresh stored one.
   */
  onSummaryClosed?: (summary: RunSummary, savedThisVisit: boolean) => void;
}

function OfferChoice({ controller, choice, setChoice }: { controller: RefreshController; choice: RefreshChoice; setChoice: (c: RefreshChoice) => void }) {
  const { t } = useTranslation();
  const s = controller.state;
  if (s.phase !== 'ready' || !s.offer) return null;
  const offer = s.offer;
  const halter = securityHalter(offer.unfinished);
  return (
    <div className="space-y-3">
      <Alert data-testid="offer">
        <AlertTriangle className="h-4 w-4" aria-hidden />
        <AlertTitle>{t('refresh.offer.title')}</AlertTitle>
        <AlertDescription>
          <p>
            {t('refresh.offer.when', { time: format(new Date(offer.startedAt), 'HH:mm') })} ·{' '}
            {t('refresh.offer.detail', { count: offer.unfinished.length })}
          </p>
          <ul className="mt-1 list-disc pl-5">
            {offer.unfinished.map((st) => {
              const d = describeStoredStep(t, st, controller.logins);
              return (
                <li key={st.id}>
                  {d.label ? `${d.label} · ` : ''}
                  {d.step}
                  {st.errorCode ? ` (${t(stepReasonKey(st.errorCode, st.bankLoginId, halter))})` : ''}
                </li>
              );
            })}
          </ul>
        </AlertDescription>
      </Alert>
      <RadioGroup value={choice} onValueChange={(v) => setChoice(v as RefreshChoice)} className="gap-3">
        {(['retry', 'full'] as const).map((c) => (
          <Label
            key={c}
            htmlFor={`choice-${c}`}
            className="flex cursor-pointer items-start gap-3 rounded-md border p-3 font-normal has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/5"
          >
            <RadioGroupItem id={`choice-${c}`} value={c} className="mt-0.5" />
            <span className="space-y-1">
              <span className="block font-medium">{t(c === 'retry' ? 'refresh.offer.retry' : 'refresh.offer.full')}</span>
              <span className="block text-sm text-muted-foreground">{t(c === 'retry' ? 'refresh.offer.retryDetail' : 'refresh.offer.fullDetail')}</span>
            </span>
          </Label>
        ))}
      </RadioGroup>
    </div>
  );
}

export function RefreshDialog({ open, onOpenChange, controller, platform, clock, onAddByHand, onSummaryClosed }: RefreshDialogProps) {
  const { t } = useTranslation();
  const s = controller.state;
  const [choice, setChoice] = useState<RefreshChoice>('retry');
  const { open: load } = controller;

  useEffect(() => {
    if (open && s.phase === 'idle') void load();
  }, [open, s.phase, load]);

  // "Retry failed only" is the default each time the offer appears.
  const offerRunId = s.phase === 'ready' ? (s.offer?.runId ?? null) : null;
  useEffect(() => setChoice(offerRunId ? 'retry' : 'full'), [offerRunId]);

  // A retry run's summary lists only its own saves, so a save by the run it retried is remembered,
  // with the summary that holds it, until the dialog starts fresh. A visit can also end without a
  // summary on screen (a retry that stopped at the vault unlock, or could not start).
  const finishedSummary = s.phase === 'finished' ? s.view.summary : null;
  const savedEarlier = useRef<RunSummary | null>(null);
  useEffect(() => {
    if (finishedSummary?.accounts.some((a) => a.saved)) savedEarlier.current = finishedSummary;
  }, [finishedSummary]);

  const close = () => onOpenChange(false);
  const handleOpenChange = (next: boolean) => {
    // A finished or unstarted dialog starts fresh next time; a running refresh keeps going.
    const closing = !next && s.phase !== 'running';
    const closed = finishedSummary ?? savedEarlier.current;
    const saved = !!savedEarlier.current || !!finishedSummary?.accounts.some((a) => a.saved);
    if (closing) {
      savedEarlier.current = null;
      controller.reset();
    }
    onOpenChange(next);
    if (closing && closed) onSummaryClosed?.(closed, saved);
  };

  const view = s.phase === 'running' || s.phase === 'finished' ? s.view : null;
  const title =
    s.phase === 'finished'
      ? t('refresh.titleDone')
      : view
        ? t(view.mode === 'retry_failed' ? 'refresh.titleRetry' : 'refresh.titleFull')
        : t('refresh.title');
  // A run on the phone takes the whole screen: the bar on top, the bank page under it.
  const fullScreen = !!view && !!platform;
  // "Retry failed only" after a run only when it would run something: a blocked login's steps are skipped again.
  const stillBlocked = new Set(controller.blocks.filter((b) => !b.cleared).map((b) => b.bankLoginId));
  const retryWouldRun =
    !!finishedSummary &&
    finishedSummary.steps.some((st) => finishedSummary.retryableStepIds.includes(st.id) && !stillBlocked.has(st.bankLoginId));

  if (fullScreen && view && platform) {
    return (
      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent
          hideClose
          data-testid="refresh-screen"
          className="inset-0 left-0 top-0 flex h-[100dvh] outline-none focus:outline-none focus-visible:outline-none max-h-none w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 p-0 sm:rounded-none data-[state=closed]:!animate-none data-[state=open]:!animate-none"
        >
          <DialogTitle className="sr-only">{title}</DialogTitle>
          <DialogDescription className="sr-only">{t('refresh.intro')}</DialogDescription>
          <RunScreen
            view={view}
            clock={clock}
            BankPage={platform.BankPage}
            smsAutofill={platform.smsAutofill}
            showKeyboard={platform.showKeyboard}
            onAnswer={controller.answer}
            onSkip={(id) => void controller.skip(id)}
            bankOf={(id) => controller.logins.find((l) => l.id === id)?.bank}
            vaultLocked={controller.vaultLocked}
            onHide={close}
            onStop={controller.stop}
            onClose={() => handleOpenChange(false)}
            canRetry={retryWouldRun}
            onRetry={() => void controller.retryFailed()}
            storeFailed={s.phase === 'finished' ? s.storeFailed : false}
            blocks={controller.blocks}
            onClearBlock={controller.clearBlock}
          />
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{s.phase === 'web' ? t('refresh.web.description') : t('refresh.intro')}</DialogDescription>
        </DialogHeader>

        {(s.phase === 'idle' || s.phase === 'loading') && <p className="text-sm text-muted-foreground">{t('refresh.loading')}</p>}
        {s.phase === 'running' && !s.view && <p className="text-sm text-muted-foreground" data-testid="starting">{t('refresh.starting')}</p>}

        {s.phase === 'load_failed' && (
          <Alert variant="destructive">
            <AlertDescription>{t('refresh.loadFailed')}</AlertDescription>
          </Alert>
        )}

        {s.phase === 'start_failed' && (
          <Alert variant="destructive">
            <AlertDescription>{t('refresh.startFailed')}</AlertDescription>
          </Alert>
        )}

        {s.phase === 'no_logins' && <p className="text-sm">{t('refresh.noLogins')}</p>}

        {s.phase === 'web' && (
          <WebRefreshPanel
            lastRun={s.lastRun}
            unfinished={s.unfinished}
            loadFailed={!!s.loadFailed}
            logins={controller.logins}
            onAddByHand={() => {
              handleOpenChange(false);
              onAddByHand();
            }}
          />
        )}

        {s.phase === 'ready' && (
          <div className="space-y-3">
            <OfferChoice controller={controller} choice={choice} setChoice={setChoice} />
            {/* Shown with or without a retry offer: a refresh on a later day skips a blocked login too. */}
            {controller.blocks.map((b) => (
              <LoginBlockNotice key={b.bankLoginId} block={b} where={s.offer ? 'offer' : 'start'} onClear={controller.clearBlock} canClear />
            ))}
            {s.locked && (
              <Alert data-testid="vault-locked">
                <Lock className="h-4 w-4" aria-hidden />
                <AlertDescription>{t('refresh.vaultLocked')}</AlertDescription>
              </Alert>
            )}
          </div>
        )}

        {(s.phase === 'running' || s.phase === 'finished') && controller.vaultLocked && (
          <Alert data-testid="vault-locked-run" role="status">
            <Lock className="h-4 w-4" aria-hidden />
            <AlertDescription>{t('refresh.vaultLockedRun')}</AlertDescription>
          </Alert>
        )}

        {s.phase === 'finished' && (
          <RunSummaryView
            view={s.view}
            storeFailed={s.storeFailed}
            canRetry={!!platform && retryWouldRun}
            onRetry={() => void controller.retryFailed()}
            blocks={controller.blocks}
            onClearBlock={controller.clearBlock}
          />
        )}

        <DialogFooter className="gap-2">
          {s.phase === 'ready' && (
            <>
              <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
                {t('refresh.cancel')}
              </Button>
              <Button type="button" onClick={() => void controller.start(s.offer ? choice : 'full')}>
                {t('refresh.start')}
              </Button>
            </>
          )}
          {s.phase === 'running' && (
            <>
              <Button type="button" variant="outline" onClick={close}>
                {t('refresh.close')}
              </Button>
              <Button type="button" variant="destructive" onClick={controller.stop}>
                {t('refresh.stop')}
              </Button>
            </>
          )}
          {s.phase !== 'ready' && s.phase !== 'running' && (
            <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
              {t('refresh.close')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
