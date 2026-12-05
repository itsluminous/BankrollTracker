'use client';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, ShieldAlert } from 'lucide-react';
import type { BlockView } from '@/hooks/use-refresh-controller';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

export interface LoginBlockNoticeProps {
  block: BlockView;
  /** offer: shown with the retry choice; summary: shown after a run. */
  where: 'offer' | 'summary';
  onClear: (bankLoginId: string) => Promise<boolean>;
  /** False while a run is going: nothing may change the block then. */
  canClear: boolean;
}

/**
 * A login the next run will not log in to, and why, in plain words. The user
 * clears it only on purpose: "I checked, try this login again" opens a
 * confirmation that says what to check first and how many tries the app then
 * makes; only its own button clears the block.
 */
export function LoginBlockNotice({ block, where, onClear, canClear }: LoginBlockNoticeProps) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const vars = { label: block.bankLabel, bank: block.bankName, limit: block.limit, tries: Math.max(0, block.limit - 1) };

  if (block.cleared) {
    return (
      <Alert data-testid={`block-${block.bankLoginId}`} data-cleared="true">
        <CheckCircle2 className="h-4 w-4" aria-hidden />
        <AlertTitle>{t('refresh.block.titleCleared', vars)}</AlertTitle>
        <AlertDescription>{t('refresh.block.clearedText', vars)}</AlertDescription>
      </Alert>
    );
  }

  const clear = async () => {
    setBusy(true);
    setFailed(false);
    const ok = await onClear(block.bankLoginId);
    setBusy(false);
    if (!ok) setFailed(true);
  };

  return (
    <Alert
      variant="destructive"
      data-testid={`block-${block.bankLoginId}`}
      data-cleared="false"
      className="dark:text-red-400 [&>svg]:dark:text-red-400"
    >
      <ShieldAlert className="h-4 w-4" aria-hidden />
      <AlertTitle>{t('refresh.block.title', vars)}</AlertTitle>
      <AlertDescription className="space-y-2">
        <p>{t(`refresh.block.${block.cause}`, vars)}</p>
        <p className="font-medium">{t(where === 'offer' ? 'refresh.block.offerNote' : 'refresh.block.summaryNote')}</p>
        {canClear && !confirming && (
          <Button type="button" size="sm" variant="outline" className="text-foreground" onClick={() => setConfirming(true)}>
            {t('refresh.block.check')}
          </Button>
        )}
        {canClear && confirming && (
          <div className="space-y-2 rounded-md border bg-background p-3 text-foreground" role="group" aria-label={t('refresh.block.check')}>
            <p className="text-sm">{t('refresh.block.confirmText', vars)}</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={() => void clear()} disabled={busy}>
                {t('refresh.block.confirm')}
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setConfirming(false)} disabled={busy}>
                {t('refresh.block.keep')}
              </Button>
            </div>
            {failed && <p className="text-sm text-destructive dark:text-red-400">{t('refresh.block.clearFailed')}</p>}
          </div>
        )}
      </AlertDescription>
    </Alert>
  );
}
