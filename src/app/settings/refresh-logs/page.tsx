import type { Metadata } from 'next';
import { RefreshLogsView } from '@/components/settings/refresh-logs-view';
import { SettingsRoute } from '@/components/settings/settings-route';

export const metadata: Metadata = {
  title: 'Refresh logs · Settings · Balance Tracker',
};

export default function RefreshLogsPage() {
  return (
    <SettingsRoute>
      <RefreshLogsView />
    </SettingsRoute>
  );
}
