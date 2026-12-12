import type { Metadata } from 'next';
import { AppLockView } from '@/components/settings/app-lock-view';
import { SettingsRoute } from '@/components/settings/settings-route';

export const metadata: Metadata = {
  title: 'App lock · Settings · Balance Tracker',
};

export default function AppLockPage() {
  return (
    <SettingsRoute>
      <AppLockView />
    </SettingsRoute>
  );
}
