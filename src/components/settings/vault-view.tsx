"use client";

import { useTranslation } from 'react-i18next';
import { VaultCard } from '@/components/vault/vault-card';
import { SETTINGS_PAGES, SettingsPage } from './settings-page';

/** Settings > Vault: the vault card as it was on the Settings screen, on a page of its own. */
export function VaultView() {
  const { t } = useTranslation();
  return (
    <SettingsPage title={t('vault.cardTitle')} path={SETTINGS_PAGES.vault} showLock>
      <VaultCard />
    </SettingsPage>
  );
}
