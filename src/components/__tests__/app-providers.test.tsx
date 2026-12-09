/**
 * The app's own provider tree (AppProviders, as the root layout mounts it)
 * must give Settings the refresh engine's policy store. Auth, the Supabase
 * client and the vault are stubbed; the policy store is the real shared one.
 */
import * as React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { capAfterSecurityPrompt } from '@/lib/refresh';
import { appPolicyStore } from '@/lib/refresh-ui/app-policy-store';
import { LoginModeControl } from '@/components/settings/login-mode-control';
import type { LoginWithAccounts } from '@/components/settings/use-bank-logins';
import '@/lib/i18n';
import { AppProviders } from '../app-providers';

jest.mock('@/lib/supabase', () => {
  const { fakeSupabase } = jest.requireActual('@/lib/refresh-ui/testing/fake-supabase');
  return { supabase: fakeSupabase().client };
});
jest.mock('@/hooks/use-auth', () => ({ useAuth: () => ({ user: { id: 'user-1' }, session: null, loading: false }) }));
jest.mock('@/components/vault/vault-provider', () => ({
  VaultProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('next/navigation', () => ({ usePathname: () => '/settings', useRouter: () => ({ push: jest.fn() }) }));

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

const LOGIN = 'bbbbbbbb-0000-4000-8000-0000000000b1';
const item: LoginWithAccounts = {
  login: {
    id: LOGIN,
    bank: 'PNB',
    holderName: 'Example',
    usernameCt: new Uint8Array(16),
    usernameIv: new Uint8Array(12),
    passwordCt: new Uint8Array(16),
    passwordIv: new Uint8Array(12).fill(1),
    loginMode: 'auto',
    sortOrder: 0,
  },
  accounts: [],
};

describe('AppProviders', () => {
  it('gives Settings the engine policy store, so a stored cap shows', async () => {
    window.localStorage.clear();
    const { supabase } = jest.requireMock('@/lib/supabase');
    // The fake client's tables are reachable through a query; seed the login row the cap lives on.
    const seeded = await supabase.from('bank_logins').insert({ id: LOGIN, bank: 'PNB', login_mode: 'auto' });
    expect(seeded.error).toBeNull();
    await appPolicyStore(supabase).setLoginPolicy(capAfterSecurityPrompt(LOGIN, Date.now()));
    render(
      <AppProviders>
        <LoginModeControl item={item} onChange={async () => undefined} />
      </AppProviders>,
    );
    await waitFor(() => expect(screen.getByText(/Switched back to typing the login after a security prompt on/)).toBeInTheDocument());
    expect(screen.getByRole('radio', { name: 'Fully automatic' })).toBeDisabled();
  });
});
