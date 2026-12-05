'use client';

import { format } from 'date-fns';
import { useTranslation } from 'react-i18next';
import { Smartphone } from 'lucide-react';
import type { LoginTarget, RefreshRun, RefreshStep } from '@/lib/refresh';
import { ERROR_TEXT_KEY } from '@/lib/refresh-ui/view-state';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { describeStoredStep } from './step-text';

export interface WebRefreshPanelProps {
  lastRun: RefreshRun | null;
  unfinished: RefreshStep[];
  logins: LoginTarget[];
  onAddByHand: () => void;
}

/** The Mac web app cannot read banks: say so, show today's last run from the phone, and offer manual entry. */
export function WebRefreshPanel({ lastRun, unfinished, logins, onAddByHand }: WebRefreshPanelProps) {
  const { t } = useTranslation();
  return (
    <div className="space-y-4" data-testid="web-panel">
      <Alert>
        <Smartphone className="h-4 w-4" aria-hidden />
        <AlertTitle>{t('refresh.web.title')}</AlertTitle>
        <AlertDescription>{t('refresh.web.body')}</AlertDescription>
      </Alert>
      <div className="space-y-2 text-sm">
        {lastRun ? (
          <p data-testid="web-last-run">
            {t('refresh.web.lastRun', {
              when: format(new Date(lastRun.startedAt), 'HH:mm'),
              status: t(`refresh.web.runStatus.${lastRun.status}`),
            })}
          </p>
        ) : (
          <p className="text-muted-foreground">{t('refresh.web.noRun')}</p>
        )}
        {lastRun && unfinished.length > 0 && (
          <div className="space-y-1">
            <p className="font-medium">{t('refresh.web.failedSteps')}</p>
            <ul className="space-y-1">
              {unfinished.map((s) => {
                const d = describeStoredStep(t, s, logins);
                return (
                  <li key={s.id}>
                    {d.label ? `${d.label} · ` : ''}
                    {d.step}
                    {s.errorCode && <span className="block text-xs text-muted-foreground">{t(ERROR_TEXT_KEY[s.errorCode])}</span>}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
      <div className="flex justify-end">
        <Button type="button" onClick={onAddByHand}>
          {t('refresh.web.addByHand')}
        </Button>
      </div>
    </div>
  );
}
