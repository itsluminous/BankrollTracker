import type { Metadata } from 'next';
import { BankLoginsView } from '@/components/settings/bank-logins-view';
import { SettingsRoute } from '@/components/settings/settings-route';

export const metadata: Metadata = {
  title: 'Bank logins · Settings · Balance Tracker',
};

export default function BankLoginsPage() {
  return (
    <SettingsRoute>
      <BankLoginsView />
    </SettingsRoute>
  );
}
