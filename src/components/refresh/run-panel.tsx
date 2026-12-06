'use client';

import { useEffect, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, CheckCircle2, Circle, Eye, Hand, Loader2, MinusCircle, ShieldAlert, XCircle } from 'lucide-react';
import type { Clock, StepView } from '@/lib/refresh';
import type { BankPageProps, SmsAutofill } from '@/lib/refresh-ui/deps';
import { progress, stepReasonKey, type LoginRow, type RowStatus, type RunView } from '@/lib/refresh-ui/view-state';
import { cn, formatCurrency } from '@/lib/utils';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { CodePrompt, Countdown } from './code-prompt';
import { stepText } from './step-text';
import { LoginBlockNotice } from './login-block-notice';
import { BankLogo } from '@/components/bank-logo';
import type { BlockView } from '@/hooks/use-refresh-controller';

const ROW_BADGE: Record<RowStatus, string> = {
  waiting: 'border-border bg-transparent text-muted-foreground',
  running: 'bg-secondary text-secondary-foreground',
  needs_user: 'bg-primary text-primary-foreground',
  done: 'bg-accent text-accent-foreground',
  failed: 'bg-destructive text-destructive-foreground',
  stopped: 'bg-destructive text-destructive-foreground',
  cancelled: 'border-border bg-muted text-muted-foreground',
};

function StepIcon({ step }: { step: StepView }) {
  const cls = 'h-4 w-4 shrink-0';
  switch (step.status) {
    case 'done':
      return <CheckCircle2 className={cn(cls, 'text-accent')} aria-hidden />;
    case 'failed':
      return <XCircle className={cn(cls, 'text-destructive')} aria-hidden />;
    case 'skipped':
      return <MinusCircle className={cn(cls, 'text-muted-foreground')} aria-hidden />;
    case 'running':
      return <Loader2 className={cn(cls, 'animate-spin text-primary')} aria-hidden />;
    case 'needs_user':
      return <AlertTriangle className={cn(cls, 'text-primary')} aria-hidden />;
    default:
      return <Circle className={cn(cls, 'text-muted-foreground')} aria-hidden />;
  }
}

export interface RunPanelProps {
  view: RunView;
  clock: Clock;
  BankPage: ComponentType<BankPageProps> | null;
  smsAutofill?: SmsAutofill;
  onAnswer: (stepId: string, value: string) => boolean;
  onSkip: (stepId: string) => void;
  /** The bank of a login (its Settings bank id, for example "PNB"), for the row's logo. */
  bankOf?: (bankLoginId: string) => string | undefined;
}

function LoginRowCard({ row, view, clock, smsAutofill, onAnswer, onSkip, bankOf }: { row: LoginRow } & Omit<RunPanelProps, 'BankPage'>) {
  const { t } = useTranslation();
  const prompt = view.prompt && view.prompt.bankLoginId === row.bankLoginId ? view.prompt : null;
  const bank = bankOf?.(row.bankLoginId);
  return (
    <li className="space-y-2 rounded-md border bg-card p-3" data-testid={`row-${row.bankLoginId}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          {bank !== undefined && <BankLogo bankName={bank} size="sm" />}
          <span className="font-medium">{row.label}</span>
        </span>
        <Badge className={cn('whitespace-nowrap', ROW_BADGE[row.status])} data-testid="row-badge" data-status={row.status}>{t(`refresh.status.${row.status}`)}</Badge>
      </div>
      <ul className="space-y-1 text-sm">
        {row.steps.map((s) => (
          <li key={s.id} className="flex items-start gap-2" data-testid={`step-${s.id}`} data-status={s.status}>
            <StepIcon step={s} />
            <span className="min-w-0">
              <span>{stepText(t, s.kind, s.accountKind, s.accountLast4)}</span>
              <span className="sr-only"> {t(`refresh.status.${s.status}`)}</span>
              {s.errorCode && (s.status === 'failed' || s.status === 'skipped') && (
                <span className="block text-xs text-muted-foreground">{t(stepReasonKey(s.errorCode, row.bankLoginId, view.securityStop))}</span>
              )}
            </span>
          </li>
        ))}
      </ul>
      {row.lastAction && row.status !== 'done' && (
        <p className="text-xs text-muted-foreground" data-testid="last-action">
          {t('refresh.lastAction', { action: row.lastAction })}
        </p>
      )}
      {row.timedOut && (
        <p className="flex items-center gap-2 text-xs font-medium text-destructive dark:text-red-400" data-testid="timed-out">
          <AlertTriangle className="h-4 w-4" aria-hidden />
          {t('refresh.timedOut')}
        </p>
      )}
      {prompt && prompt.inApp && (prompt.kind === 'otp' || prompt.kind === 'captcha') && (
        <CodePrompt prompt={prompt} bankLabel={row.label} clock={clock} onSubmit={onAnswer} onSkip={onSkip} smsAutofill={smsAutofill} />
      )}
      {prompt && !prompt.inApp && (prompt.kind === 'otp' || prompt.kind === 'captcha') && (
        <div className="space-y-2 rounded-md border border-primary/40 bg-primary/5 p-3" data-testid="on-page-prompt">
          <p className="text-sm font-medium">{t(prompt.appFinishes && prompt.kind === 'captcha' ? 'refresh.prompt.onPageAppFinishes_captcha' : `refresh.prompt.onPage_${prompt.kind}`)}</p>
          <Countdown deadline={prompt.deadline} clock={clock} />
        </div>
      )}
      {prompt && prompt.kind === 'login' && (
        <div className="space-y-2 rounded-md border border-primary/40 bg-primary/5 p-3" data-testid="login-prompt">
          <p className="text-sm font-medium">{t('refresh.prompt.loginTitle')}</p>
          <Countdown deadline={prompt.deadline} clock={clock} />
          <p className="text-xs text-muted-foreground">{t('refresh.bankPage.loginHint')}</p>
        </div>
      )}
    </li>
  );
}

/**
 * The visible bank page. Watch-only by default so the user can observe what
 * automation does; "Take over" hands the page to the user. While a bank waits
 * for the user to type the login (user_types, as HDFC does), the page is
 * interactive on its own, and so is it after a security stop, where the
 * dialog tells the user to finish on the bank page by hand. Once the run is
 * over, the page no longer claims automation is driving it.
 */
function BankPageArea({ view, BankPage }: { view: RunView; BankPage: ComponentType<BankPageProps> }) {
  const { t } = useTranslation();
  const [takenOver, setTakenOver] = useState(false);
  // The engine waits for the user on the page itself: the login (user_types),
  // or an OTP/CAPTCHA that is not asked in the app.
  const yourTurn = !!view.prompt && (view.prompt.kind === 'login' || !view.prompt.inApp);
  const securityHandOver = !!view.securityStop;
  const automationStopped = !!view.summary || securityHandOver;
  const interactive = takenOver || yourTurn || securityHandOver;
  // "Take over" only lets touches through; it does not pause automation, and the text says so.
  const modeText = securityHandOver || (automationStopped && takenOver)
    ? t('refresh.bankPage.yours')
    : yourTurn
      ? t('refresh.bankPage.yourTurn')
      : takenOver
        ? t('refresh.bankPage.takenOver')
        : automationStopped
          ? t('refresh.bankPage.finished')
          : t('refresh.bankPage.watching');
  useEffect(() => setTakenOver(false), [view.runId]);
  return (
    <section className="space-y-2" aria-label={t('refresh.bankPage.title')} data-testid="bank-page-area">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{t('refresh.bankPage.title')}</h3>
        {!yourTurn && !securityHandOver && (
          <Button type="button" size="sm" variant={takenOver ? 'secondary' : 'outline'} onClick={() => setTakenOver((v) => !v)} aria-pressed={takenOver}>
            {takenOver ? <Eye className="mr-1 h-4 w-4" aria-hidden /> : <Hand className="mr-1 h-4 w-4" aria-hidden />}
            {takenOver ? t('refresh.bankPage.giveBack') : t('refresh.bankPage.takeOver')}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground" data-testid="bank-page-mode">
        {modeText}
        {view.bankPage.origin ? ` ${t('refresh.bankPage.origin', { origin: view.bankPage.origin })}` : ''}
      </p>
      <div
        className={cn(
          'h-64 overflow-hidden rounded-md border bg-background md:h-[26rem]',
          interactive ? 'ring-2 ring-primary' : 'ring-0',
        )}
      >
        {view.bankPage.visible ? (
          <BankPage interactive={interactive} origin={view.bankPage.origin} />
        ) : (
          <p className="p-4 text-sm text-muted-foreground">{t('refresh.bankPage.notShown')}</p>
        )}
      </div>
    </section>
  );
}

export interface RunSummaryViewProps {
  view: RunView;
  canRetry: boolean;
  onRetry: () => void;
  storeFailed: boolean;
  /** Logins the next run skips, and the deliberate way to clear one. */
  blocks?: BlockView[];
  onClearBlock?: (bankLoginId: string) => Promise<boolean>;
}

export function RunSummaryView({ view, canRetry, onRetry, storeFailed, blocks = [], onClearBlock }: RunSummaryViewProps) {
  const { t } = useTranslation();
  const s = view.summary;
  if (!s) return null;
  const updated = s.accounts.filter((a) => a.saved);
  const notDone = s.steps.filter((x) => x.status !== 'done');
  return (
    <section className="space-y-3 rounded-md border bg-card p-3" data-testid="summary" aria-label={t('refresh.summary.title')}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-medium">{t('refresh.summary.title')}</h3>
        <span className="text-sm text-muted-foreground">
          {t('refresh.summary.counts', { done: s.counts.done, failed: s.counts.failed, skipped: s.counts.skipped })}
        </span>
      </div>
      {s.status === 'cancelled' && <p className="text-sm">{t('refresh.summary.cancelled')}</p>}
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{t('refresh.summary.updated')}</h4>
        {updated.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('refresh.summary.noneUpdated')}</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {updated.map((a) => (
              <li key={a.accountId} className="flex flex-wrap justify-between gap-2">
                <span>
                  {a.bankLabel} · {t(`refresh.step.${a.kind}`)} ••••{a.last4}
                </span>
                <span className="tabular-nums">
                  {a.balance !== null ? formatCurrency(a.balance) : t('refresh.summary.balance')}
                  {a.fdCount ? ` · ${t('refresh.summary.fds', { count: a.fdCount })}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {notDone.length > 0 && (
        <div className="space-y-1">
          <h4 className="text-sm font-medium">{t('refresh.summary.failedSteps')}</h4>
          <ul className="space-y-1 text-sm">
            {notDone.map((x) => (
              <li key={x.id}>
                <span className="font-medium">
                  {x.bankLabel} · {stepText(t, x.kind, x.accountKind, x.accountLast4)}
                </span>
                {x.errorCode && <span className="block text-xs text-muted-foreground">{t(stepReasonKey(x.errorCode, x.bankLoginId, view.securityStop))}</span>}
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">{t('refresh.summary.keptNote')}</p>
        </div>
      )}
      {blocks.map((b) => (
        <LoginBlockNotice key={b.bankLoginId} block={b} where="summary" onClear={onClearBlock ?? (async () => false)} canClear={!!onClearBlock} />
      ))}
      {storeFailed && (
        <Alert variant="destructive">
          <AlertDescription>{t('refresh.summary.storeFailed')}</AlertDescription>
        </Alert>
      )}
      {canRetry && (
        <Button type="button" onClick={onRetry}>
          {t('refresh.summary.retry')}
        </Button>
      )}
    </section>
  );
}

export function RunPanel(props: RunPanelProps) {
  const { t } = useTranslation();
  const { view, BankPage } = props;
  const p = progress(view);
  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <Progress value={p.total ? (p.finished / p.total) * 100 : 0} aria-label={t('refresh.progress', p)} />
        <p className="text-xs text-muted-foreground">{t('refresh.progress', p)}</p>
      </div>
      {view.securityStop && (
        <Alert variant="destructive" data-testid="security-stop" className="dark:text-red-400 [&>svg]:dark:text-red-400">
          <ShieldAlert className="h-4 w-4" aria-hidden />
          <AlertTitle>{t('refresh.security.title', { bank: view.securityStop.label })}</AlertTitle>
          <AlertDescription>
            {t('refresh.security.body', { bank: view.securityStop.label })}
            {view.lowered.includes(view.securityStop.bankLoginId) ? ` ${t('refresh.security.lowered')}` : ''}
          </AlertDescription>
        </Alert>
      )}
      <div className={cn('grid gap-4', BankPage && 'md:grid-cols-2')}>
        <ul className="space-y-3" aria-label={t('refresh.title')}>
          {view.rows.map((row) => (
            <LoginRowCard key={row.bankLoginId} row={row} {...props} />
          ))}
        </ul>
        {BankPage && <BankPageArea view={view} BankPage={BankPage} />}
      </div>
    </div>
  );
}
