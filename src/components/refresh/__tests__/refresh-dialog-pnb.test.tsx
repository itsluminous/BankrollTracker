/**
 * Integration of refresh-ui with pnb-adapter: the Refresh dialog drives the
 * real PNB adapter through the engine's fake host on the SYNTHETIC PNB pages,
 * over the production deps (Supabase run store on an in-memory stand-in).
 * No browser and no network: blockNetwork() fails any attempt. Passing here
 * does not show the adapter works on the real PNB site.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { blockNetwork } from '@/lib/refresh/testing/network-guard';
import { SEL } from '@/lib/refresh/testing/pnb-scenario';
import { SENTINEL } from '@/lib/refresh/testing/scenario';
import { pump } from '@/lib/refresh-ui/testing/test-deps';
import { PNB_CURRENT_ID, PNB_LOGIN_ID, PNB_SAVINGS_ID, pnbProductionDeps, type PnbProductionDeps } from '@/lib/refresh-ui/testing/pnb-production-deps';
import { useRefreshController } from '@/hooks/use-refresh-controller';
import { LocalPolicyStore } from '@/lib/refresh-ui/local-policy-store';
import '@/lib/i18n';
import { RefreshDialog } from '../refresh-dialog';

blockNetwork();

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

/** Each test gets its own device policy store, so a cap from one test cannot leak into the next. */
function memoryPolicies() {
  const data: Record<string, string> = {};
  return new LocalPolicyStore({ getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => void (data[k] = v) });
}

function Harness({ deps }: { deps: PnbProductionDeps }) {
  const controller = useRefreshController(deps);
  return <RefreshDialog open onOpenChange={() => undefined} controller={controller} platform={deps.platform} clock={deps.clock} onAddByHand={() => undefined} />;
}

const press = (el: HTMLElement) =>
  act(async () => {
    fireEvent.click(el);
    await new Promise((r) => setTimeout(r, 0));
  });

const settleUi = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

function answer(label: 'CAPTCHA' | 'Or type the OTP', value: string, submit: 'Submit' | 'Submit OTP') {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: submit }));
}

async function start(deps: PnbProductionDeps) {
  render(<Harness deps={deps} />);
  await settleUi();
  await press(screen.getByRole('button', { name: 'Start' }));
}

describe('Refresh dialog with the PNB adapter', () => {
  it('runs a full PNB refresh: wrong CAPTCHA, second try, OTP, both FD pages, summary', async () => {
    const deps = pnbProductionDeps({ scenario: { newTabDelayMs: 1500 }, policies: memoryPolicies() });
    await start(deps);

    await pump(deps.clock, () => !!screen.queryByLabelText('CAPTCHA'));
    expect(screen.getByText('Try 1 of 2')).toBeInTheDocument();
    answer('CAPTCHA', 'WRONG1', 'Submit');
    await pump(deps.clock, () => screen.queryAllByText('Try 2 of 2').length > 0 && !!screen.queryByLabelText('CAPTCHA'));
    answer('CAPTCHA', SENTINEL.captcha, 'Submit');

    await pump(deps.clock, () => !!screen.queryByLabelText('Or type the OTP'));
    answer('Or type the OTP', SENTINEL.otp, 'Submit OTP');

    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    const summary = within(screen.getByTestId('summary'));
    expect(summary.getByText('4 done · 0 failed · 0 skipped')).toBeInTheDocument();
    expect(summary.getByText(/Savings ••••1234/)).toBeInTheDocument();

    // The balances the adapter read reached the sink for the Settings account ids.
    expect(deps.sink.saves.map((s) => [s.bankLoginId, s.accountId, s.balance])).toEqual([
      [PNB_LOGIN_ID, PNB_SAVINGS_ID, 123456.78],
      [PNB_LOGIN_ID, PNB_CURRENT_ID, -2500],
    ]);
    expect(deps.sink.saves[0].fds).toEqual([
      { principal: 50000, maturityDate: '2027-03-15' },
      { principal: 100000, maturityDate: '2027-12-01' },
    ]);

    // The run and its steps were stored through the Supabase run store, with no secret in any write.
    expect(deps.sb.tables.refresh_runs).toHaveLength(1);
    expect(deps.sb.tables.refresh_runs[0].status).toBe('done');
    expect(deps.sb.tables.refresh_steps.map((s) => s.status)).toEqual(['done', 'done', 'done', 'done']);
    const written = JSON.stringify(deps.sb.writes);
    for (const secret of [SENTINEL.username, SENTINEL.password, SENTINEL.captcha, SENTINEL.otp]) expect(written).not.toContain(secret);

    // PNB's own flow ran on the fake host: new tab, two-page login, OTP, popup, menu, summary, FD pages.
    const clicks = deps.hosts[0].clicks();
    expect(clicks.slice(0, 2)).toEqual([SEL.userIdSubmit, SEL.loginSubmit]);
    expect(clicks.filter((c) => c === SEL.loginSubmit)).toHaveLength(2);
    // Then the header's Logout, once the reads are saved.
    expect(clicks.slice(-7)).toEqual([SEL.manageAccounts, SEL.summaryItem, SEL.fdLink(1), SEL.back, SEL.fdLink(3), SEL.back, SEL.logout]);
  });

  it('stops at the PNB security page, clicks nothing more, and stores the cap for the login', async () => {
    const deps = pnbProductionDeps({ scenario: { afterLogin: 'security-prompt' }, policies: memoryPolicies() });
    await start(deps);
    await pump(deps.clock, () => !!screen.queryByLabelText('CAPTCHA'));
    answer('CAPTCHA', SENTINEL.captcha, 'Submit');
    await pump(deps.clock, () => !!screen.queryByRole('button', { name: 'Summary' }));

    expect(screen.getByTestId('bar-step')).toHaveTextContent('PNB - Example showed a security prompt');
    expect(screen.getByTestId('security-stop')).toHaveTextContent('Nothing was clicked');
    const host = deps.hosts[0];
    const security = host.log.findIndex((a) => 'url' in a && a.url.includes('fx=d-security'));
    expect(security).toBeGreaterThan(-1);
    expect(host.log.slice(security).filter((a) => a.op === 'click' || a.op === 'fill' || a.op === 'navigate')).toEqual([]);

    const policy = await deps.store.getLoginPolicy(PNB_LOGIN_ID);
    expect(policy).toMatchObject({ bankLoginId: PNB_LOGIN_ID, modeCap: 'user_types', lastSecurityPromptAt: expect.any(Number) });
  });

  it('shows fd_owner_ambiguous in words and keeps the code through the Supabase run store', async () => {
    const deps = pnbProductionDeps({ scenario: { otp: false }, fdsOnBoth: true, policies: memoryPolicies() });
    await start(deps);
    await pump(deps.clock, () => !!screen.queryByLabelText('CAPTCHA'));
    answer('CAPTCHA', SENTINEL.captcha, 'Submit');
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));

    const summary = within(screen.getByTestId('summary'));
    expect(summary.getByText('3 done · 2 failed · 0 skipped')).toBeInTheDocument();
    expect(summary.getAllByText('The bank does not say which account its FDs belong to. Add them by hand.')).toHaveLength(2);

    const runId = deps.sb.tables.refresh_runs[0].id as string;
    const steps = await deps.store.listSteps(runId);
    expect(steps.filter((s) => s.kind === 'fds').map((s) => s.errorCode)).toEqual(['fd_owner_ambiguous', 'fd_owner_ambiguous']);
  });
});
