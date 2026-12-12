"use client";

import * as React from 'react';
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { ChevronRight, FileText, KeyRound, Landmark, ShieldCheck, type LucideIcon } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { listBankLogins } from '@/lib/db/bank-refresh-repo';
import { useDataClient, useVault } from '@/components/vault/vault-context';
import { useAppLock } from '@/components/app-lock/app-lock-context';
import { markOpenedFrom, SETTINGS_PAGES, SETTINGS_PATH, SettingsPage } from './settings-page';
import { useRefreshLogs } from './refresh-log-source';

function Row({ href, icon: Icon, title, status, testId }: { href: string; icon: LucideIcon; title: string; status: string; testId: string }) {
  return (
    <li className="border-b last:border-b-0">
      <Link
        href={href}
        onClick={(e) => {
          // Only a click that opens the page in this tab (not Ctrl, Cmd, Shift or Alt: a new tab or window).
          if (e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) markOpenedFrom(SETTINGS_PATH, href);
        }}
        data-testid={testId}
        className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none"
      >
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary" aria-hidden>
          <Icon className="h-5 w-5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold leading-tight text-foreground">{title}</span>
          <span className="block text-sm text-muted-foreground">{status}</span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      </Link>
    </li>
  );
}

type LoginsLine = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; count: number; banks: string[] };

/** Count and banks of the saved logins; no username is read or decrypted here. */
function useLoginsLine(): LoginsLine {
  const { client } = useDataClient();
  const vault = useVault();
  const [line, setLine] = React.useState<LoginsLine>({ status: 'loading' });
  const settled = vault.status !== 'loading' && vault.status !== 'signed_out';
  React.useEffect(() => {
    if (!client || !settled) return;
    let live = true;
    listBankLogins(client).then(
      (logins) => live && setLine({ status: 'ready', count: logins.length, banks: [...new Set(logins.map((l) => l.bank))] }),
      () => live && setLine({ status: 'failed' }),
    );
    return () => {
      live = false;
    };
  }, [client, settled, vault.loginsEpoch]);
  return line;
}

/**
 * Settings (mockups-v3.html Option 1, picked by kupraki): one list of four rows, each with an icon,
 * its name and a one-line status, opening its own page. The same on phone and desktop.
 */
export function SettingsHub() {
  const { t } = useTranslation();
  const vault = useVault();
  const lock = useAppLock();
  const logins = useLoginsLine();
  const logs = useRefreshLogs();

  const loginsStatus =
    logins.status === 'loading'
      ? t('settings.hub.loading')
      : logins.status === 'failed'
        ? t('settings.hub.loadFailed')
        : logins.count === 0
          ? t('settings.hub.noLogins')
          : t('settings.hub.logins', { count: logins.count, banks: logins.banks.join(', ') });

  const lockStatus = !lock?.active
    ? t('settings.hub.lockOff')
    : lock.settings.timeoutMs === 0
      ? t('settings.hub.lockOnImmediately')
      : t('settings.hub.lockOn', { timeout: t('appLock.timeoutMinutes', { count: lock.settings.timeoutMs / 60_000 }) });

  const vaultStatus =
    vault.status === 'unlocked' || vault.status === 'locked'
      ? t(vault.deviceEnrolled ? 'settings.hub.vaultWithDevice' : 'settings.hub.vaultPassphrase', {
          state: t(vault.status === 'unlocked' ? 'vault.statusUnlocked' : 'vault.statusLocked'),
        })
      : vault.status === 'absent'
        ? t('vault.statusAbsent')
        : vault.status === 'error'
          ? t('vault.statusError')
          : t('settings.hub.loading');

  const logsStatus =
    logs.state.status === 'loading'
      ? logs.source
        ? t('settings.hub.loading')
        : t('settings.hub.logsNone')
      : logs.state.status === 'failed'
        ? t('settings.hub.loadFailed')
        : logs.state.records.length === 0
          ? t('settings.hub.logsNone')
          : t('settings.hub.logs', { count: logs.state.records.length });

  return (
    <SettingsPage title={t('settings.title')} path={SETTINGS_PATH} backHref="/" backLabel={t('settings.back')} showLock>
      <Card className="mx-auto w-full max-w-xl overflow-hidden">
        <ul>
          <Row href={SETTINGS_PAGES.bankLogins} icon={Landmark} title={t('settings.loginsTitle')} status={loginsStatus} testId="settings-row-bank-logins" />
          <Row href={SETTINGS_PAGES.appLock} icon={ShieldCheck} title={t('appLock.title')} status={lockStatus} testId="settings-row-app-lock" />
          <Row href={SETTINGS_PAGES.vault} icon={KeyRound} title={t('vault.cardTitle')} status={vaultStatus} testId="settings-row-vault" />
          <Row href={SETTINGS_PAGES.refreshLogs} icon={FileText} title={t('refreshLogs.title')} status={logsStatus} testId="settings-row-refresh-logs" />
        </ul>
      </Card>
    </SettingsPage>
  );
}
