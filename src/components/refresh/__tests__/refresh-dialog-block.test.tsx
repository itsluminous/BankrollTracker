/**
 * The Refresh dialog after PNB refused a login: the retry choice and the
 * summary say in plain words that the login is skipped and why, neither
 * choice submits the password again, and only the deliberate "I checked, try
 * this login again" confirmation clears it. Real PNB adapter on the SYNTHETIC
 * pages over the production deps (Supabase run store on an in-memory
 * stand-in). No network: blockNetwork() fails any attempt.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { blockNetwork } from '@/lib/refresh/testing/network-guard';
import { SEL, type PnbScenario } from '@/lib/refresh/testing/pnb-scenario';
import { SENTINEL } from '@/lib/refresh/testing/scenario';
import type { FakeHost } from '@/lib/refresh/testing/fake-host';
import { pump } from '@/lib/refresh-ui/testing/test-deps';
import { pnbProductionDeps, type PnbProductionDeps } from '@/lib/refresh-ui/testing/pnb-production-deps';
import { LocalPolicyStore } from '@/lib/refresh-ui/local-policy-store';
import { useRefreshController } from '@/hooks/use-refresh-controller';
import '@/lib/i18n';
import { RefreshDialog } from '../refresh-dialog';

blockNetwork();
// For the test that waits out the CAPTCHA timeout through the dialog: pump() re-renders it after
// every timer of the fake clock. About 2.5 s on a developer machine and near 5 s on a slow CI
// runner, Jest's default timeout.
const CAPTCHA_TIMEOUT_RUN_MS = 20_000;

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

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

const passwordFills = (host: FakeHost) => host.log.filter((a) => a.op === 'fill' && (a as { selector: string }).selector === SEL.password).length;

function answerCaptcha(value: string) {
  fireEvent.change(screen.getByLabelText('CAPTCHA'), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
}

/** A first refresh that PNB refuses, through the dialog. Leaves the summary showing. */
async function refusedRun(scenario: PnbScenario, captchas: string[]) {
  const deps = pnbProductionDeps({ scenario, policies: memoryPolicies() });
  const view = render(<Harness deps={deps} />);
  await settleUi();
  await press(screen.getByRole('button', { name: 'Start' }));
  for (let i = 0; i < captchas.length; i++) {
    // Each try waits for its own prompt ("Try n of 2"), so an answer never lands on the previous one.
    await pump(deps.clock, () => (!!screen.queryByLabelText('CAPTCHA') && screen.queryAllByText(`Try ${i + 1} of 2`).length > 0) || !!screen.queryByTestId('summary'));
    if (screen.queryByTestId('summary')) break;
    answerCaptcha(captchas[i]);
  }
  await pump(deps.clock, () => !!screen.queryByTestId('summary'));
  return { deps, view };
}

const notice = () => screen.getByTestId(/^block-/);

describe('Refresh dialog: a refused PNB login is not retried automatically', () => {
  it.each([
    ['login_rejected', { password: 'WRONG-PASS' }, [SENTINEL.captcha], 'PNB refused the login.', 'Check the password in Settings'],
    ['captcha_wrong', {}, ['AAAA', 'BBBB'], 'PNB did not accept the CAPTCHA, and each try sends the password again.', 'Log in to PNB yourself'],
    ['locked', { lockOnSubmit: true }, [SENTINEL.captcha], 'PNB says this login is locked.', 'Unlock it with PNB'],
  ] as const)('after %s the summary says why the login is skipped and offers no retry', async (_code, scenario, captchas, says, advice) => {
    await refusedRun(scenario, [...captchas]);
    const summary = within(screen.getByTestId('summary'));
    const n = within(notice());
    expect(n.getByText('PNB - Example is skipped')).toBeInTheDocument();
    expect(n.getByText((t) => t.startsWith(says) && t.includes(advice))).toBeInTheDocument();
    expect(n.getByText('The next refresh, retry or full, skips this login.')).toBeInTheDocument();
    expect(n.getByRole('button', { name: 'I checked, try this login again' })).toBeInTheDocument();
    // Every unfinished step belongs to the blocked login, so a retry would run nothing.
    expect(summary.queryByRole('button', { name: 'Retry failed only' })).not.toBeInTheDocument();
  });

  it('the retry choice says both choices skip the login, and neither submits the password', async () => {
    const { deps, view } = await refusedRun({ password: 'WRONG-PASS' }, [SENTINEL.captcha]);
    view.unmount();

    for (const choice of ['Retry failed only', 'Full refresh']) {
      const again = render(<Harness deps={deps} />);
      await settleUi();
      expect(screen.getByTestId('offer')).toBeInTheDocument();
      const n = within(notice());
      expect(n.getByText('PNB - Example is skipped')).toBeInTheDocument();
      expect(n.getByText('Retry failed only and Full refresh both skip this login.')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('radio', { name: new RegExp(choice) }));
      await press(screen.getByRole('button', { name: 'Start' }));
      await pump(deps.clock, () => !!screen.queryByTestId('summary'));
      const summary = within(screen.getByTestId('summary'));
      expect(summary.getByText('Not run, so the password was not entered again.')).toBeInTheDocument();
      again.unmount();
    }
    expect(deps.hosts).toHaveLength(3);
    expect(passwordFills(deps.hosts[1]) + passwordFills(deps.hosts[2])).toBe(0);
  });

  it('only the confirmation clears the block; then "Retry failed only" logs in again', async () => {
    const { deps } = await refusedRun({ password: 'WRONG-PASS' }, [SENTINEL.captcha]);
    fireEvent.click(within(notice()).getByRole('button', { name: 'I checked, try this login again' }));
    expect(
      screen.getByText(
        'Only do this after you logged in to PNB yourself, or fixed the password in Settings. The app then enters the password again, at most 2 times before PNB accepts it.',
      ),
    ).toBeInTheDocument();
    // Backing out keeps the block.
    fireEvent.click(screen.getByRole('button', { name: 'Keep it skipped' }));
    expect(notice()).toHaveAttribute('data-cleared', 'false');
    expect(screen.queryByRole('button', { name: 'Retry failed only' })).not.toBeInTheDocument();

    fireEvent.click(within(notice()).getByRole('button', { name: 'I checked, try this login again' }));
    await press(screen.getByRole('button', { name: 'Try this login again' }));
    expect(notice()).toHaveAttribute('data-cleared', 'true');
    expect(within(notice()).getByText('PNB - Example will be tried again')).toBeInTheDocument();

    await press(screen.getByRole('button', { name: 'Retry failed only' }));
    await pump(deps.clock, () => !!screen.queryByLabelText('CAPTCHA'));
    answerCaptcha(SENTINEL.captcha);
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    expect(passwordFills(deps.hosts[1])).toBe(1);
    // Refused again: blocked again.
    expect(notice()).toHaveAttribute('data-cleared', 'false');
  });

  it('review F5: on a later day, with no retry offer, the start screen still says the login is skipped', async () => {
    const { deps, view } = await refusedRun({ password: 'WRONG-PASS' }, [SENTINEL.captcha]);
    view.unmount();
    deps.clock.advance(24 * 60 * 60 * 1000);
    render(<Harness deps={deps} />);
    await settleUi();
    expect(screen.queryByTestId('offer')).toBeNull();
    const n = within(notice());
    expect(n.getByText('PNB - Example is skipped')).toBeInTheDocument();
    expect(n.getByText('This refresh skips this login.')).toBeInTheDocument();
    await press(screen.getByRole('button', { name: 'Start' }));
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    expect(passwordFills(deps.hosts[1])).toBe(0);
  });

  it('a CAPTCHA timeout is not a block: the summary offers "Retry failed only" as before', async () => {
    const deps = pnbProductionDeps({ policies: memoryPolicies() });
    render(<Harness deps={deps} />);
    await settleUi();
    await press(screen.getByRole('button', { name: 'Start' }));
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    expect(screen.queryByTestId(/^block-/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry failed only' })).toBeInTheDocument();
  }, CAPTCHA_TIMEOUT_RUN_MS);
});
