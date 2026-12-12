import type { Metadata } from 'next';
import { SettingsHub } from '@/components/settings/settings-hub';
import { SettingsRoute } from '@/components/settings/settings-route';

export const metadata: Metadata = {
  title: 'Settings · Balance Tracker',
};

export default function SettingsPage() {
  return (
    <SettingsRoute>
      <SettingsHub />
    </SettingsRoute>
  );
}
