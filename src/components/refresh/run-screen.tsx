'use client';

import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, ChevronDown, ChevronUp, Eye, Hand, Loader2, Lock, Minus, ShieldAlert, Square, X } from 'lucide-react';
import type { Clock } from '@/lib/refresh';
import type { BankPageProps, SmsAutofill } from '@/lib/refresh-ui/deps';
import { barStep, currentRow, progress, type RunView } from '@/lib/refresh-ui/view-state';
import type { BlockView } from '@/hooks/use-refresh-controller';
import { cn } from '@/lib/utils';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { BankLogo } from '@/components/bank-logo';
import { CodePrompt, Countdown, newFocusMemory, type FocusMemory } from './code-prompt';
import { LoginRowCard, RunSummaryView } from './run-panel';
import { stepText } from './step-text';

export interface RunScreenProps {
  view: RunView;
  clock: Clock;
  BankPage: ComponentType<BankPageProps>;
  smsAutofill?: SmsAutofill;
  /** Opens the keyboard on the in-app code box once it has the focus (RefreshPlatform.showKeyboard). */
  showKeyboard?: (opts?: { takeFocus?: boolean }) => void;
  onAnswer: (stepId: string, value: string) => boolean;
  onSkip: (stepId: string) => void;
  /** The bank of a login (its Settings bank id, for example "PNB"), for the logo. */
  bankOf?: (bankLoginId: string) => string | undefined;
  /** The vault locked during the run: a line under the bar says so. */
  vaultLocked: boolean;
  /** Hide: the screen goes away, the refresh keeps going (automation waits while the page is not shown). */
  onHide: () => void;
  onStop: () => void;
  /** Finished: closes the screen. */
  onClose: () => void;
  canRetry: boolean;
  onRetry: () => void;
  storeFailed: boolean;
  blocks?: BlockView[];
  onClearBlock?: (bankLoginId: string) => Promise<boolean>;
}

/**
 * The bank page itself, filling the space under the bar. The page is shared: the person can use
 * it the whole time, and automation keeps going. Only while the app types a login does native
 * lock it (the engine's page lock), which the bar announces.
 */
function PageArea({ view, BankPage }: { view: RunView; BankPage: ComponentType<BankPageProps> }) {
  const { t } = useTranslation();
  return (
    <section className="relative min-h-0 flex-1 bg-background" aria-label={t('refresh.bankPage.title')} data-testid="bank-page-area" data-locked={String(view.pageLocked)}>
      {view.bankPage.visible ? (
        <BankPage interactive origin={view.bankPage.origin} />
      ) : (
        <p className="p-4 text-sm text-muted-foreground">{t('refresh.bankPage.notShown')}</p>
      )}
    </section>
  );
}

function Hint({ icon, children, tone = 'info', testId }: { icon: ReactNode; children: ReactNode; tone?: 'info' | 'prompt'; testId: string }) {
  return (
    <div
      className={cn('flex items-center gap-2 rounded-sm px-2 py-1 text-xs', tone === 'info' ? 'bg-secondary text-secondary-foreground' : 'bg-primary/20 text-foreground')}
      data-testid={testId}
      role="status"
    >
      {icon}
      <span className="min-w-0">{children}</span>
    </div>
  );
}

/**
 * The Refresh screen while a run goes and once it is over, full screen. A top bar says which
 * login runs and the step being executed, with progress, Steps, Hide and Stop; the bank page fills
 * the rest. Prompts for the person (CAPTCHA, OTP) grow the bar, above the keyboard. The Steps
 * drawer and the bar only ever take space from the page, never cover it: the native page is drawn
 * over the app, so it gets exactly the box below them.
 */
export function RunScreen(props: RunScreenProps) {
  const { t } = useTranslation();
  const { view, clock, BankPage, smsAutofill, showKeyboard, onAnswer, onSkip, bankOf, vaultLocked } = props;
  const finished = !!view.summary;
  const [stepsOpen, setStepsOpen] = useState(false);
  // Outlives each CodePrompt, which unmounts between asks (see CodePromptProps.focusMemory).
  const focusMemory = useRef<FocusMemory>(newFocusMemory());
  // Finished: the summary replaces the page. After a security stop the page comes first, so the
  // person can finish there by hand.
  const [showPage, setShowPage] = useState(!!view.securityStop);
  useEffect(() => {
    setStepsOpen(false);
    setShowPage(false);
  }, [view.runId]);
  useEffect(() => {
    if (view.securityStop) setShowPage(true);
  }, [view.securityStop]);

  const p = progress(view);
  const row = currentRow(view);
  const rowIndex = row ? view.rows.indexOf(row) : 0;
  const bank = row ? bankOf?.(row.bankLoginId) : undefined;
  const step = barStep(view);
  const prompt = view.prompt && !finished ? view.prompt : null;
  const promptRow = prompt ? view.rows.find((r) => r.bankLoginId === prompt.bankLoginId) : null;
  const pct = p.total ? (p.finished / p.total) * 100 : 0;
  const position = t('refresh.screen.position', { finished: p.finished, total: p.total, login: rowIndex + 1, logins: view.rows.length });

  const vaultLine = vaultLocked && (
    <Alert data-testid="vault-locked-run" role="status" className="rounded-none border-x-0 border-t-0 py-2">
      <Lock className="h-4 w-4" aria-hidden />
      <AlertDescription className="text-xs">{t('refresh.vaultLockedRun')}</AlertDescription>
    </Alert>
  );

  if (finished && !showPage) {
    return (
      <div className="flex h-full min-h-0 flex-col" data-testid="run-screen" data-mode="summary">
        <header className="flex flex-none flex-col gap-1.5 border-b bg-popover px-3 py-2" data-testid="run-bar">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold">{t('refresh.titleDone')}</h2>
            <Button type="button" size="icon" variant="ghost" className="h-8 w-8" onClick={props.onClose} aria-label={t('refresh.screen.closeLabel')}>
              <X className="h-4 w-4" aria-hidden />
            </Button>
          </div>
          <Progress value={pct} className="h-1.5" aria-label={t('refresh.progress', p)} />
        </header>
        {vaultLine}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
          {view.securityStop && <SecurityAlert view={view} />}
          <RunSummaryView
            view={view}
            storeFailed={props.storeFailed}
            canRetry={false}
            onRetry={props.onRetry}
            blocks={props.blocks}
            onClearBlock={props.onClearBlock}
          />
        </div>
        <footer className="flex flex-none flex-wrap gap-2 border-t bg-background px-3 py-2">
          {view.bankPage.visible && (
            <Button type="button" variant="outline" className="flex-1" onClick={() => setShowPage(true)}>
              <Eye className="mr-1 h-4 w-4" aria-hidden />
              {t('refresh.screen.showPage')}
            </Button>
          )}
          {props.canRetry && (
            <Button type="button" className="flex-1" onClick={props.onRetry}>
              {t('refresh.summary.retry')}
            </Button>
          )}
          <Button type="button" variant="outline" className="flex-1" onClick={props.onClose}>
            {t('refresh.close')}
          </Button>
        </footer>
      </div>
    );
  }

  const stop = step.kind === 'security';
  let icon: ReactNode;
  let stepLine: string;
  switch (step.kind) {
    case 'security':
      icon = <ShieldAlert className="h-5 w-5 shrink-0 text-destructive" aria-hidden />;
      stepLine = t('refresh.security.title', { bank: view.securityStop?.label ?? '' });
      break;
    case 'needs':
      icon = <AlertTriangle className="h-5 w-5 shrink-0 text-primary" aria-hidden />;
      stepLine = t(`refresh.screen.needs_${step.what}`);
      break;
    case 'locked':
      icon = <Lock className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />;
      stepLine = t('refresh.screen.typingLogin');
      break;
    case 'action':
      icon = finished ? <Eye className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden /> : <Loader2 className="h-5 w-5 shrink-0 animate-spin text-primary" aria-hidden />;
      stepLine = finished ? t('refresh.titleDone') : step.text;
      break;
    case 'step':
      icon = <Loader2 className="h-5 w-5 shrink-0 animate-spin text-primary" aria-hidden />;
      stepLine = stepText(t, step.step.kind, step.step.accountKind, step.step.accountLast4);
      break;
    default:
      icon = <Loader2 className="h-5 w-5 shrink-0 animate-spin text-primary" aria-hidden />;
      stepLine = finished ? t('refresh.titleDone') : t('refresh.screen.starting');
  }

  let hint: ReactNode;
  if (stop) {
    hint = (
      <Hint icon={<ShieldAlert className="h-4 w-4 shrink-0" aria-hidden />} testId="security-stop">
        {t('refresh.security.body', { bank: view.securityStop?.label ?? '' })}
        {view.securityStop && view.lowered.includes(view.securityStop.bankLoginId) ? ` ${t('refresh.security.lowered')}` : ''}
      </Hint>
    );
  } else if (finished) {
    hint = (
      <Hint icon={<Hand className="h-4 w-4 shrink-0" aria-hidden />} testId="bank-page-mode">
        {t('refresh.bankPage.yours')}
      </Hint>
    );
  } else if (view.pageLocked) {
    hint = (
      <Hint icon={<Lock className="h-4 w-4 shrink-0" aria-hidden />} testId="page-locked">
        {t('refresh.screen.locked')}
      </Hint>
    );
  } else if (prompt && prompt.kind === 'login') {
    hint = (
      <div className="space-y-1 rounded-sm bg-primary/20 px-2 py-1" data-testid="login-prompt">
        <p className="text-xs font-medium">{t('refresh.bankPage.loginHint')}</p>
        <Countdown deadline={prompt.deadline} clock={clock} compact />
      </div>
    );
  } else if (prompt && !prompt.inApp) {
    hint = (
      <div className="space-y-1 rounded-sm bg-primary/20 px-2 py-1" data-testid="on-page-prompt">
        <p className="text-xs font-medium">{t(prompt.appFinishes && prompt.kind === 'captcha' ? 'refresh.prompt.onPageAppFinishes_captcha' : `refresh.prompt.onPage_${prompt.kind}`)}</p>
        <Countdown deadline={prompt.deadline} clock={clock} compact />
      </div>
    );
  } else if (!prompt) {
    hint = (
      <Hint icon={<Hand className="h-4 w-4 shrink-0" aria-hidden />} testId="bank-page-mode">
        {t('refresh.screen.shared')}
      </Hint>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="run-screen" data-mode="page">
      <header className={cn('flex flex-none flex-col gap-1.5 border-b px-3 py-2', stop ? 'bg-destructive/10' : 'bg-popover')} data-testid="run-bar">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {bank !== undefined && <BankLogo bankName={bank} size="sm" />}
            <span className="truncate text-xs text-muted-foreground" data-testid="bar-login">{row?.label ?? ''}</span>
          </div>
          <div className="flex flex-none items-center gap-1">
            {finished ? (
              <>
                <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => setShowPage(false)}>
                  {view.securityStop ? t('refresh.screen.summary') : t('refresh.screen.backToSummary')}
                </Button>
                <Button type="button" size="icon" variant="ghost" className="h-8 w-8" onClick={props.onClose} aria-label={t('refresh.screen.closeLabel')}>
                  <X className="h-4 w-4" aria-hidden />
                </Button>
              </>
            ) : (
              <>
                <Button type="button" size="icon" variant="ghost" className="h-8 w-8" onClick={props.onHide} aria-label={t('refresh.screen.hideLabel')} title={t('refresh.screen.hideLabel')}>
                  <Minus className="h-4 w-4" aria-hidden />
                </Button>
                <Button type="button" size="sm" variant="destructive" className="h-8" onClick={props.onStop}>
                  <Square className="mr-1 h-3.5 w-3.5 fill-current" aria-hidden />
                  {t('refresh.screen.stop')}
                </Button>
              </>
            )}
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          {icon}
          <span className="min-w-0 truncate text-[15px] font-semibold" data-testid="bar-step" aria-live="polite">
            {stepLine}
          </span>
        </div>
        <Progress value={pct} className="h-1.5" aria-label={position} />
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground" data-testid="bar-position">{position}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs font-semibold"
            onClick={() => setStepsOpen((v) => !v)}
            aria-expanded={stepsOpen}
            aria-controls="refresh-steps"
          >
            {t('refresh.screen.steps')}
            {stepsOpen ? <ChevronUp className="ml-1 h-4 w-4" aria-hidden /> : <ChevronDown className="ml-1 h-4 w-4" aria-hidden />}
          </Button>
        </div>
        {hint}
        {prompt && prompt.inApp && (prompt.kind === 'otp' || prompt.kind === 'captcha') && (
          <CodePrompt prompt={prompt} bankLabel={promptRow?.label ?? ''} clock={clock} onSubmit={onAnswer} onSkip={onSkip} smsAutofill={smsAutofill} showKeyboard={showKeyboard} focusMemory={focusMemory} compact />
        )}
      </header>
      {vaultLine}
      {stepsOpen && (
        <div id="refresh-steps" className="max-h-[40vh] flex-none space-y-2 overflow-y-auto border-b bg-background px-3 py-2" data-testid="steps-drawer">
          <ul className="space-y-2" aria-label={t('refresh.screen.stepsLabel')}>
            {view.rows.map((r) => (
              <LoginRowCard key={r.bankLoginId} row={r} view={view} bankOf={bankOf} />
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{t('refresh.screen.drawerNote')}</p>
        </div>
      )}
      <PageArea view={view} BankPage={BankPage} />
    </div>
  );
}

function SecurityAlert({ view }: { view: RunView }) {
  const { t } = useTranslation();
  if (!view.securityStop) return null;
  return (
    <Alert variant="destructive" data-testid="security-alert">
      <ShieldAlert className="h-4 w-4" aria-hidden />
      <AlertDescription>
        {t('refresh.security.body', { bank: view.securityStop.label })}
        {view.lowered.includes(view.securityStop.bankLoginId) ? ` ${t('refresh.security.lowered')}` : ''}
      </AlertDescription>
    </Alert>
  );
}
