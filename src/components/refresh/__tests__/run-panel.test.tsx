import { fireEvent, render, screen } from '@testing-library/react';
import { FakeClock, type RefreshEvent, type StepView } from '@/lib/refresh';
import { TestBankPage } from '@/lib/refresh-ui/testing/test-deps';
import { reduceRunView, type RunView } from '@/lib/refresh-ui/view-state';
import '@/lib/i18n';
import { RunPanel } from '../run-panel';

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

const RUN = 'run-1';
const LOGIN = 'login-1';

const step = (over: Partial<StepView>): StepView => ({
  id: 's-login',
  order: 0,
  kind: 'login',
  status: 'pending',
  errorCode: null,
  bankLoginId: LOGIN,
  bankLabel: 'Example - Holder',
  accountId: null,
  accountLast4: null,
  accountKind: null,
  retryOf: null,
  startedAt: null,
  finishedAt: null,
  ...over,
});

function viewOf(events: RefreshEvent[]): RunView {
  let v: RunView | null = null;
  for (const e of events) v = reduceRunView(v, e);
  return v!;
}

const started = (steps: StepView[]): RefreshEvent[] => [
  { type: 'run_started', at: 0, runId: RUN, recordDate: '2026-12-05', mode: 'full', parentRunId: null, steps },
  { type: 'bank_page', at: 0, runId: RUN, visible: true, origin: 'https://bank.example' },
];

function show(view: RunView, clock = new FakeClock()) {
  render(<RunPanel view={view} clock={clock} BankPage={TestBankPage} onAnswer={() => true} onSkip={() => undefined} />);
}

describe('RunPanel', () => {
  it.each(['otp', 'captcha'] as const)('asks for a %s on the bank page with a countdown and hands the page over', (kind) => {
    const clock = new FakeClock();
    const s = step({ status: 'needs_user' });
    show(
      viewOf([
        ...started([s]),
        { type: 'step_changed', at: 1, runId: RUN, step: s },
        { type: 'needs_user', at: 1, runId: RUN, stepId: s.id, bankLoginId: LOGIN, kind, inApp: false, attempt: 1, maxAttempts: kind === 'otp' ? 1 : 2, deadline: clock.now() + 300_000 },
      ]),
      clock,
    );
    expect(screen.getByTestId('on-page-prompt')).toHaveTextContent(kind === 'otp' ? 'The OTP goes on the bank page' : 'The CAPTCHA goes on the bank page');
    expect(screen.getByRole('timer')).toHaveTextContent('5:00 left');
    expect(screen.getByTestId('bank-page')).toHaveAttribute('data-interactive', 'true');
    expect(screen.getByTestId('bank-page-mode')).toHaveTextContent('Your turn on the bank page');
    expect(screen.queryByRole('button', { name: 'Take over' })).toBeNull();
    expect(screen.queryByLabelText('CAPTCHA')).toBeNull();
  });

  it('when the app finishes the login itself (PNB CAPTCHA typed on the page), it says not to tap Log In and still hands the page over', () => {
    const clock = new FakeClock();
    const s = step({ status: 'needs_user' });
    show(
      viewOf([
        ...started([s]),
        { type: 'step_changed', at: 1, runId: RUN, step: s },
        { type: 'needs_user', at: 1, runId: RUN, stepId: s.id, bankLoginId: LOGIN, kind: 'captcha', inApp: false, attempt: 1, maxAttempts: 2, deadline: clock.now() + 300_000, appFinishes: true },
      ]),
      clock,
    );
    const p = screen.getByTestId('on-page-prompt');
    expect(p).toHaveTextContent('Type the CAPTCHA on the bank page. The app then types your password and taps Log In for you. Do not tap Log In or Refresh: each counts as a login try.');
    expect(p).not.toHaveTextContent("tap the bank's own button");
    expect(screen.getByTestId('bank-page')).toHaveAttribute('data-interactive', 'true');
    expect(screen.queryByLabelText('CAPTCHA')).toBeNull();
  });

  it('says automation keeps running after Take over, since Take over does not pause it', () => {
    show(viewOf(started([step({ status: 'running' })])));
    fireEvent.click(screen.getByRole('button', { name: 'Take over' }));
    expect(screen.getByTestId('bank-page-mode')).toHaveTextContent('Automation is still running');
  });

  it.each([
    ['before it ran', 'skipped'],
    ['partway', 'done'],
  ] as const)('shows a login stopped by the user %s as stopped with a neutral badge', (_when, loginStatus) => {
    const a = step({ status: loginStatus, errorCode: loginStatus === 'done' ? null : 'cancelled' });
    const b = step({ id: 's-bal', order: 1, kind: 'balance', accountId: 'a1', accountLast4: '1234', accountKind: 'savings', status: 'skipped', errorCode: 'cancelled' });
    show(viewOf([...started([a, b])]));
    const badge = screen.getByTestId('row-badge');
    expect(badge).toHaveTextContent('Stopped');
    expect(badge).toHaveAttribute('data-status', 'cancelled');
    expect(badge.className).not.toMatch(/destructive/);
  });

  it('keeps the red badge for a security stop', () => {
    const a = step({ status: 'failed', errorCode: 'security_prompt' });
    show(viewOf([...started([a])]));
    expect(screen.getByTestId('row-badge')).toHaveAttribute('data-status', 'stopped');
    expect(screen.getByTestId('row-badge').className).toMatch(/destructive/);
  });

  it('names a step kind it does not know without calling it FDs', () => {
    const odd = step({ id: 's-x', order: 1, kind: 'fd_detail' as never, accountId: 'a1', accountLast4: '1234' });
    show(viewOf(started([step({}), odd])));
    expect(screen.getByTestId('step-s-x')).toHaveTextContent('Step for ••••1234');
    expect(screen.getByTestId('step-s-x')).not.toHaveTextContent('FDs');
  });

  it('puts the login\'s bank logo before its label when the bank is known', () => {
    const s = step({});
    render(
      <RunPanel
        view={viewOf(started([s]))}
        clock={new FakeClock()}
        BankPage={TestBankPage}
        onAnswer={() => true}
        onSkip={() => undefined}
        bankOf={(id) => (id === LOGIN ? 'PNB' : undefined)}
      />,
    );
    const row = screen.getByTestId(`row-${LOGIN}`);
    expect(row.querySelector('img')).toHaveAttribute('src', '/bank-logos/pnb.svg');
    expect(row.querySelector('img')).toHaveAttribute('alt', 'PNB');
  });

  it('shows no logo when it is not told the bank', () => {
    show(viewOf(started([step({})])));
    expect(screen.getByTestId(`row-${LOGIN}`).querySelector('[data-testid="bank-logo"]')).toBeNull();
  });
});
