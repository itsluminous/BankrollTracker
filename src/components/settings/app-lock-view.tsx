"use client";

import { useTranslation } from 'react-i18next';
import { AppLockCard } from '@/components/app-lock/app-lock-card';
import { SETTINGS_PAGES, SettingsPage } from './settings-page';

/** Settings > App lock: the app lock card as it was on the Settings screen, on a page of its own. */
export function AppLockView() {
  const { t } = useTranslation();
  return (
    <SettingsPage title={t('appLock.title')} path={SETTINGS_PAGES.appLock}>
      <AppLockCard />
    </SettingsPage>
  );
}
