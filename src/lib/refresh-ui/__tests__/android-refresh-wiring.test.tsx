/**
 * The released Android app showed "Refresh runs in the Android app" when the
 * Refresh icon was tapped inside the Android app: the app's production refresh
 * dependencies had no platform there. These tests build the dependencies
 * exactly as the app does (productionRefreshDeps with only the client and the
 * vault) with Capacitor reporting the Android app and the BankWebView plugin.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { fakeSupabase } from '@/lib/refresh-ui/testing/fake-supabase';
import { productionRefreshDeps } from '@/lib/refresh-ui/production-deps';
import { RefreshButton } from '@/components/refresh/refresh-button';
import '@/lib/i18n';

jest.mock('@capacitor/core', () => {
  const actual = jest.requireActual('@capacitor/core');
  return {
    ...actual,
    Capacitor: {
      ...actual.Capacitor,
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      isPluginAvailable: (name: string) => name === 'BankWebView',
    },
    // Nothing in these tests reaches the native plugin.
    registerPlugin: () => ({}),
  };
});

const LOGIN_ID = 'bbbbbbbb-0000-4000-8000-0000000000a1';

function seeded() {
  const sb = fakeSupabase();
  sb.tables.bank_logins.push({
    id: LOGIN_ID,
    bank: 'PNB',
    holder_name: 'Example',
    username_ct: '\\x00',
    username_iv: '\\x00',
    password_ct: '\\x00',
    password_iv: '\\x00',
    login_mode: 'auto',
    sort_order: 0,
  });
  sb.tables.bank_accounts.push({ id: 'cccccccc-0000-4000-8000-0000000000a1', bank_login_id: LOGIN_ID, kind: 'savings', account_last4: '1234', has_fds: false });
  return sb;
}

describe('refresh inside the Android app', () => {
  beforeAll(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  it('builds the Android platform from the call the app makes', () => {
    const deps = productionRefreshDeps({ client: seeded().client, vault: { requestUnlock: async () => { throw new Error('unused'); } } });
    expect(deps.platform).not.toBeNull();
    expect(deps.platform?.device).toBe('Android app');
    expect(deps.platform?.adapters.map((a) => a.bank).sort()).toEqual(['HDFC', 'PNB']);
  });

  it('opens the refresh flow, not the web message, when Refresh is tapped', async () => {
    const deps = productionRefreshDeps({ client: seeded().client });
    render(<RefreshButton deps={deps} onAddByHand={() => undefined} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Refresh balances' }));
      for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.queryByText('Refresh runs in the Android app')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument();
  });
});
