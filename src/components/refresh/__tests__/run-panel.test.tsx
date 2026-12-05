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

  it('says automation keeps running after Take over, since Take over does not pause it', () => {
    show(viewOf(started([step({ status: 'running' })])));
    fireEvent.click(screen.getByRole('button', { name: 'Take over' }));
    expect(screen.getByTestId('bank-page-mode')).toHaveTextContent('Automation is still running');
  });

  it('shows logins skipped by Stop as stopped, not failed', () => {
    const a = step({ status: 'skipped', errorCode: 'cancelled' });
    const b = step({ id: 's-bal', order: 1, kind: 'balance', accountId: 'a1', accountLast4: '1234', accountKind: 'savings', status: 'skipped', errorCode: 'cancelled' });
    show(viewOf([...started([a, b])]));
    expect(screen.getByTestId(`row-${LOGIN}`)).toHaveTextContent('Stopped');
    expect(screen.getByTestId(`row-${LOGIN}`)).not.toHaveTextContent('Failed');
  });

  it('names a step kind it does not know without calling it FDs', () => {
    const odd = step({ id: 's-x', order: 1, kind: 'fd_detail' as never, accountId: 'a1', accountLast4: '1234' });
    show(viewOf(started([step({}), odd])));
    expect(screen.getByTestId('step-s-x')).toHaveTextContent('Step for ••••1234');
    expect(screen.getByTestId('step-s-x')).not.toHaveTextContent('FDs');
  });
});
