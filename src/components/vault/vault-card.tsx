"use client";

import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Fingerprint, Lock, LockOpen, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { useVault } from './vault-context';
import { ChangePassphraseDialog, ForgotPassphraseNote, ResetVaultDialog } from './vault-dialogs';

/** Vault status, lock, passphrase change and the forgotten-passphrase reset. */
export function VaultCard() {
  const { t } = useTranslation();
  const vault = useVault();
  const [changeOpen, setChangeOpen] = React.useState(false);
  const [resetOpen, setResetOpen] = React.useState(false);
  const [resetDone, setResetDone] = React.useState(false);
  const { status } = vault;
  const hasVault = status === 'locked' || status === 'unlocked';

  const badge =
    status === 'unlocked' ? (
      <Badge className="gap-1">
        <LockOpen className="h-3 w-3" aria-hidden />
        {t('vault.statusUnlocked')}
      </Badge>
    ) : status === 'locked' ? (
      <Badge variant="secondary" className="gap-1">
        <Lock className="h-3 w-3" aria-hidden />
        {t('vault.statusLocked')}
      </Badge>
    ) : status === 'absent' ? (
      <Badge variant="outline">{t('vault.statusAbsent')}</Badge>
    ) : status === 'error' ? (
      <Badge variant="destructive">{t('vault.statusError')}</Badge>
    ) : null;

  return (
    <Card>
      <CardHeader className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-lg">
            {hasVault ? <ShieldCheck className="h-5 w-5 text-primary" aria-hidden /> : <ShieldAlert className="h-5 w-5 text-muted-foreground" aria-hidden />}
            {t('vault.cardTitle')}
          </CardTitle>
          {badge}
        </div>
        <CardDescription>
          {hasVault
            ? vault.deviceEnrolled
              ? t('vault.cardSetWithDevice')
              : t('vault.cardSet')
            : status === 'absent'
              ? t('vault.cardAbsent')
              : t('vault.cardLoading')}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {resetDone && status === 'absent' ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t('vault.resetDone')}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {status === 'unlocked' ? (
            <Button variant="outline" onClick={vault.lock}>
              <Lock className="mr-2 h-4 w-4" />
              {t('vault.lockNow')}
            </Button>
          ) : null}
          {status === 'locked' ? (
            <Button variant="outline" onClick={vault.openPrompt}>
              {vault.deviceEnrolled ? <Fingerprint className="mr-2 h-4 w-4" /> : <LockOpen className="mr-2 h-4 w-4" />}
              {t('vault.unlockButton')}
            </Button>
          ) : null}
          {status === 'absent' ? (
            <Button onClick={vault.openPrompt}>{t('vault.setupButton')}</Button>
          ) : null}
          {status === 'error' ? (
            <Button variant="outline" onClick={() => void vault.reload()}>
              <RefreshCw className="mr-2 h-4 w-4" />
              {t('settings.retry')}
            </Button>
          ) : null}
          {hasVault ? (
            <Button variant="outline" onClick={() => setChangeOpen(true)}>
              {t('vault.changeTitle')}
            </Button>
          ) : null}
        </div>
        {hasVault ? (
          <>
            <Separator />
            <div className="space-y-2">
              <p className="text-sm font-medium">{t('vault.forgotTitle')}</p>
              <ForgotPassphraseNote />
              <Button
                variant="ghost"
                className="h-auto px-0 text-destructive hover:bg-transparent hover:text-destructive"
                onClick={() => setResetOpen(true)}
              >
                {t('vault.resetTitle')}
              </Button>
            </div>
          </>
        ) : null}
      </CardContent>
      <ChangePassphraseDialog open={changeOpen} onOpenChange={setChangeOpen} />
      <ResetVaultDialog open={resetOpen} onOpenChange={setResetOpen} onDone={() => setResetDone(true)} />
    </Card>
  );
}
