import type { Metadata } from 'next';
import { VaultView } from '@/components/settings/vault-view';
import { SettingsRoute } from '@/components/settings/settings-route';

export const metadata: Metadata = {
  title: 'Vault · Settings · Balance Tracker',
};

export default function VaultPage() {
  return (
    <SettingsRoute>
      <VaultView />
    </SettingsRoute>
  );
}
