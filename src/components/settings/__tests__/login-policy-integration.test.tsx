/**
 * Integration of settings-bank-logins with the refresh engine's per-login
 * policy. The engine (production deps, real PNB adapter on the fake host)
 * hits PNB's security page and caps the login; Settings, inside the app's
 * RefreshPolicyProvider, must then show that cap from the same store and
 * offer no raise inside the cool-off. (The engine's own refusal of a raise in
 * the cool-off is tested in lib/refresh-ui/__tests__/login-policy-source.test.ts.)
 * No network: blockNetwork() fails any attempt.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { blockNetwork } from '@/lib/refresh/testing/network-guard';
import { SENTINEL } from '@/lib/refresh/testing/scenario';
import { COOL_OFF_MS } from '@/lib/refresh';
import { listBankAccounts, listBankLogins } from '@/lib/db/bank-refresh-repo';
import { pump } from '@/lib/refresh-ui/testing/test-deps';
import { PNB_LOGIN_ID, pnbProductionDeps, type PnbProductionDeps } from '@/lib/refresh-ui/testing/pnb-production-deps';
import { POLICY_STORAGE_KEY } from '@/lib/refresh-ui/local-policy-store';
import { useRefreshController } from '@/hooks/use-refresh-controller';
import { RefreshDialog } from '@/components/refresh/refresh-dialog';
import { RefreshPolicyProvider } from '@/components/refresh-policy-provider';
import '@/lib/i18n';
import { LoginModeControl } from '../login-mode-control';
import type { LoginWithAccounts } from '../use-bank-logins';

blockNetwork();

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

function Dialog({ deps }: { deps: PnbProductionDeps }) {
  const controller = useRefreshController(deps);
  return <RefreshDialog open onOpenChange={() => undefined} controller={controller} platform={deps.platform} clock={deps.clock} onAddByHand={() => undefined} />;
}

const settleUi = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

async function settingsItem(deps: PnbProductionDeps): Promise<LoginWithAccounts> {
  const [login] = await listBankLogins(deps.sb.client);
  const accounts = (await listBankAccounts(deps.sb.client)).filter((a) => a.bankLoginId === login.id);
  return { login, accounts };
}

describe('Settings login mode and the engine policy store', () => {
  it('shows the cap the engine stored after a PNB security prompt, and refuses a raise in the cool-off', async () => {
    window.localStorage.clear();
    const deps = pnbProductionDeps({ scenario: { afterLogin: 'security-prompt' } });
    const started = deps.clock.now();

    const dialog = render(<Dialog deps={deps} />);
    await settleUi();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start' }));
      await new Promise((r) => setTimeout(r, 0));
    });
    await pump(deps.clock, () => !!screen.queryByLabelText('CAPTCHA'));
    fireEvent.change(screen.getByLabelText('CAPTCHA'), { target: { value: SENTINEL.captcha } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await pump(deps.clock, () => !!screen.queryByTestId('security-stop'));
    dialog.unmount();

    // The engine wrote its cap to the login's row, and the device cache let it go once the row held it.
    const row = deps.sb.tables.bank_logins.find((r) => r.id === PNB_LOGIN_ID)!;
    expect(row).toMatchObject({ login_mode_cap: 'user_types', login_cap_reason: 'security_prompt' });
    const stored = { raiseBlockedUntil: Date.parse(String(row.login_cap_blocked_until)), lastSecurityPromptAt: Date.parse(String(row.login_cap_set_at)) };
    expect(stored.raiseBlockedUntil - stored.lastSecurityPromptAt).toBe(COOL_OFF_MS);
    expect(stored.lastSecurityPromptAt).toBeGreaterThanOrEqual(started);
    expect(JSON.parse(window.localStorage.getItem(POLICY_STORAGE_KEY) ?? '{}').policies ?? {}).toEqual({});

    // Settings, as the app mounts it, reads that cap: the saved 'auto' is shown lowered.
    const item = await settingsItem(deps);
    expect(item.login.loginMode).toBe('auto');
    const onChange = jest.fn(async () => undefined);
    render(
      <RefreshPolicyProvider client={deps.sb.client}>
        <LoginModeControl item={item} onChange={onChange} />
      </RefreshPolicyProvider>,
    );
    await waitFor(() => expect(screen.getByText(/Switched back to typing the login after a security prompt on/)).toBeInTheDocument());
    expect(screen.getByRole('radio', { name: 'I type the login' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Fully automatic' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Fill my login, I tap Login' })).toBeDisabled();
    expect(screen.getByText(/Your saved choice is "Fully automatic"/)).toBeInTheDocument();

    // Inside the cool-off Settings offers no raise and names the date it ends.
    expect(screen.queryByRole('button', { name: 'Allow the faster login again' })).not.toBeInTheDocument();
    const until = new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(stored.raiseBlockedUntil));
    expect(screen.getByText(`You can allow the faster login again from ${until}.`)).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });
});
