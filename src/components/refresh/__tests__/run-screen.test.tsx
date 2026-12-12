import { fireEvent, render, screen, within } from '@testing-library/react';
import { FakeClock, type RefreshEvent, type StepView } from '@/lib/refresh';
import { TestBankPage } from '@/lib/refresh-ui/testing/test-deps';
import { reduceRunView, type RunView } from '@/lib/refresh-ui/view-state';
import '@/lib/i18n';
import { RunScreen, type RunScreenProps } from '../run-screen';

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

const summaryOf = (steps: StepView[], status: 'done' | 'partial' = 'done'): RefreshEvent => ({
  type: 'run_finished',
  at: 9,
  runId: RUN,
  summary: {
    runId: RUN,
    recordDate: '2026-12-05',
    mode: 'full',
    parentRunId: null,
    status,
    startedAt: 0,
    finishedAt: 9,
    steps,
    accounts: [],
    counts: { total: steps.length, done: steps.filter((x) => x.status === 'done').length, failed: 0, skipped: 0 },
    retryableStepIds: [],
    blockedLogins: [],
  },
});

function show(view: RunView, over: Partial<RunScreenProps> = {}, clock = new FakeClock()) {
  const props: RunScreenProps = {
    view,
    clock,
    BankPage: TestBankPage,
    onAnswer: () => true,
    onSkip: () => undefined,
    vaultLocked: false,
    onHide: jest.fn(),
    onStop: jest.fn(),
    onClose: jest.fn(),
    canRetry: false,
    onRetry: jest.fn(),
    storeFailed: false,
    ...over,
  };
  const r = render(<RunScreen {...props} />);
  return { ...r, props };
}

describe('RunScreen: the bar on top, the shared bank page under it', () => {
  it('shows the login, the step being executed, progress and position, with the page shared', () => {
    const login = step({ status: 'done' });
    const bal = step({ id: 's-bal', order: 1, kind: 'balance', accountId: 'a1', accountLast4: '1234', accountKind: 'savings', status: 'running' });
    const fd = step({ id: 's-fd', order: 2, kind: 'fds', accountId: 'a1', accountLast4: '1234' });
    show(
      viewOf([
        ...started([login, bal, fd]),
        { type: 'action', at: 2, runId: RUN, stepId: 's-bal', description: 'Click "Account Summary"' },
      ]),
      { bankOf: (id) => (id === LOGIN ? 'PNB' : undefined) },
    );
    const bar = within(screen.getByTestId('run-bar'));
    expect(bar.getByTestId('bar-login')).toHaveTextContent('Example - Holder');
    expect(bar.getByTestId('bar-step')).toHaveTextContent('Click "Account Summary"');
    expect(bar.getByTestId('bar-position')).toHaveTextContent('1 of 3 steps · login 1 of 1');
    expect(screen.getByTestId('run-bar').querySelector('img')).toHaveAttribute('src', '/bank-logos/pnb.svg');
    expect(screen.getByTestId('bank-page-mode')).toHaveTextContent('The page is shared. Automation keeps going while you use it.');
    expect(screen.getByTestId('bank-page')).toHaveAttribute('data-interactive', 'true');
    expect(screen.queryByRole('button', { name: 'Take over' })).toBeNull();
  });

  it('Hide and Stop', () => {
    const { props } = show(viewOf(started([step({ status: 'running' })])));
    fireEvent.click(screen.getByRole('button', { name: 'Hide the bank page. The refresh keeps going.' }));
    expect(props.onHide).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(props.onStop).toHaveBeenCalledTimes(1);
  });

  it('says the page is locked while the app types the login, and shared again after', () => {
    const s = step({ status: 'running' });
    const locked = viewOf([...started([s]), { type: 'page_lock', at: 1, runId: RUN, stepId: s.id, locked: true }]);
    const { rerender, props } = show(locked);
    expect(screen.getByTestId('bar-step')).toHaveTextContent('Typing the login');
    expect(screen.getByTestId('page-locked')).toHaveTextContent('Page locked for a moment while the app types the login.');
    expect(screen.getByTestId('bank-page-area')).toHaveAttribute('data-locked', 'true');
    // The lock is native (the engine takes it); the screen does not flip the page's own setting.
    expect(screen.getByTestId('bank-page')).toHaveAttribute('data-interactive', 'true');
    const open = reduceRunView(locked, { type: 'page_lock', at: 2, runId: RUN, stepId: s.id, locked: false })!;
    rerender(<RunScreen {...props} view={open} />);
    expect(screen.queryByTestId('page-locked')).toBeNull();
    expect(screen.getByTestId('bank-page-mode')).toHaveTextContent('The page is shared');
  });

  it('puts the in-app CAPTCHA inside the bar, above the page', () => {
    const clock = new FakeClock();
    const s = step({ status: 'needs_user' });
    show(
      viewOf([
        ...started([s]),
        { type: 'needs_user', at: 1, runId: RUN, stepId: s.id, bankLoginId: LOGIN, kind: 'captcha', inApp: true, attempt: 1, maxAttempts: 3, deadline: clock.now() + 300_000 },
      ]),
      {},
      clock,
    );
    const bar = within(screen.getByTestId('run-bar'));
    expect(bar.getByTestId('bar-step')).toHaveTextContent('Needs you: CAPTCHA');
    expect(bar.getByTestId('code-prompt')).toBeInTheDocument();
    expect(bar.getByLabelText('CAPTCHA')).toBeInTheDocument();
    expect(bar.getByRole('timer')).toHaveTextContent('5:00 left');
    expect(bar.getByText('Try 1 of 3')).toBeInTheDocument();
    // The page stays under the bar, usable.
    expect(screen.getByTestId('bank-page')).toHaveAttribute('data-interactive', 'true');
  });

  it.each(['otp', 'captcha'] as const)('a %s on the bank page: the bar says so with a countdown, the page is usable', (kind) => {
    const clock = new FakeClock();
    const s = step({ status: 'needs_user' });
    show(
      viewOf([
        ...started([s]),
        { type: 'needs_user', at: 1, runId: RUN, stepId: s.id, bankLoginId: LOGIN, kind, inApp: false, attempt: 1, maxAttempts: kind === 'otp' ? 1 : 2, deadline: clock.now() + 300_000 },
      ]),
      {},
      clock,
    );
    expect(screen.getByTestId('on-page-prompt')).toHaveTextContent(kind === 'otp' ? 'The OTP goes on the bank page' : 'The CAPTCHA goes on the bank page');
    expect(screen.getByRole('timer')).toHaveTextContent('5:00 left');
    expect(screen.getByTestId('bank-page')).toHaveAttribute('data-interactive', 'true');
    expect(screen.queryByLabelText('CAPTCHA')).toBeNull();
  });

  describe('the code box focus across asks (the prompt unmounts between them)', () => {
    const clock = new FakeClock();
    const s = step({ status: 'needs_user' });
    const ask = (attempt: number): RefreshEvent => ({ type: 'needs_user', at: attempt, runId: RUN, stepId: s.id, bankLoginId: LOGIN, kind: 'captcha', inApp: true, attempt, maxAttempts: 3, deadline: clock.now() + 300_000 });
    const cleared = (outcome: 'answered' | 'page_moved_on'): RefreshEvent => ({ type: 'needs_user_cleared', at: 5, runId: RUN, stepId: s.id, outcome });

    function screenFor(showKeyboard: jest.Mock) {
      const events: RefreshEvent[] = [...started([s]), ask(1)];
      const r = show(viewOf(events), { showKeyboard }, clock);
      const next = (...more: RefreshEvent[]) => {
        events.push(...more);
        r.rerender(<RunScreen {...r.props} view={viewOf(events)} />);
      };
      return next;
    }

    it('does not take the focus back when the bank page asks again for the same try (a new code asked for there)', () => {
      const showKeyboard = jest.fn();
      const next = screenFor(showKeyboard);
      expect(screen.getByLabelText('CAPTCHA')).toHaveFocus();
      // The person goes to the bank page and asks it for a new CAPTCHA.
      screen.getByLabelText('CAPTCHA').blur();
      next(cleared('page_moved_on'));
      expect(screen.queryByLabelText('CAPTCHA')).toBeNull();
      next(ask(1));
      expect(screen.getByLabelText('CAPTCHA')).not.toHaveFocus();
      expect(showKeyboard).toHaveBeenCalledTimes(1);
    });

    it('takes the focus for the next try after a wrong in-app answer', () => {
      const showKeyboard = jest.fn();
      const next = screenFor(showKeyboard);
      fireEvent.change(screen.getByLabelText('CAPTCHA'), { target: { value: 'ABCDE' } });
      fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
      next(cleared('answered'), ask(2));
      expect(screen.getByLabelText('CAPTCHA')).toHaveFocus();
      expect(showKeyboard).toHaveBeenCalledTimes(2);
    });
  });

  it.each(['otp', 'captcha'] as const)('a %s on the bank page: no app field takes the focus and the keyboard is not opened', (kind) => {
    const clock = new FakeClock();
    const s = step({ status: 'needs_user' });
    const showKeyboard = jest.fn();
    show(
      viewOf([
        ...started([s]),
        { type: 'needs_user', at: 1, runId: RUN, stepId: s.id, bankLoginId: LOGIN, kind, inApp: false, attempt: 1, maxAttempts: 2, deadline: clock.now() + 300_000 },
      ]),
      { showKeyboard },
      clock,
    );
    expect(screen.queryByTestId('code-prompt')).toBeNull();
    expect(screen.queryByLabelText('Or type the OTP')).toBeNull();
    expect(screen.queryByLabelText('CAPTCHA')).toBeNull();
    expect(document.activeElement?.tagName).not.toBe('INPUT');
    expect(showKeyboard).not.toHaveBeenCalled();
  });

  it('PNB\'s CAPTCHA typed on the page: says not to tap Log In, since the app finishes the login', () => {
    const clock = new FakeClock();
    const s = step({ status: 'needs_user' });
    show(
      viewOf([
        ...started([s]),
        { type: 'needs_user', at: 1, runId: RUN, stepId: s.id, bankLoginId: LOGIN, kind: 'captcha', inApp: false, attempt: 1, maxAttempts: 2, deadline: clock.now() + 300_000, appFinishes: true },
      ]),
      {},
      clock,
    );
    expect(screen.getByTestId('on-page-prompt')).toHaveTextContent('Type the CAPTCHA on the bank page. The app then types your password and taps Log In for you. Do not tap Log In or Refresh: each counts as a login try.');
  });

  it('the HDFC typed login: the bar says to log in on the bank page', () => {
    const clock = new FakeClock();
    const s = step({ status: 'needs_user' });
    show(
      viewOf([
        ...started([s]),
        { type: 'needs_user', at: 1, runId: RUN, stepId: s.id, bankLoginId: LOGIN, kind: 'login', inApp: false, attempt: 1, maxAttempts: 1, deadline: clock.now() + 300_000 },
      ]),
      {},
      clock,
    );
    expect(screen.getByTestId('bar-step')).toHaveTextContent('Needs you: log in on the bank page');
    expect(screen.getByTestId('login-prompt')).toHaveTextContent("tap the bank's own Login button");
  });

  it('Steps opens the per-login cards as a drawer above the page, and closes it again', () => {
    const odd = step({ id: 's-x', order: 1, kind: 'fd_detail' as never, accountId: 'a1', accountLast4: '1234' });
    show(viewOf(started([step({ status: 'running' }), odd])), { bankOf: (id) => (id === LOGIN ? 'PNB' : undefined) });
    expect(screen.queryByTestId('steps-drawer')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Steps' }));
    const drawer = screen.getByTestId('steps-drawer');
    // The drawer comes before the page, so the page box only shrinks.
    expect(drawer.compareDocumentPosition(screen.getByTestId('bank-page-area')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId('step-s-x')).toHaveTextContent('Step for ••••1234');
    expect(screen.getByTestId('step-s-x')).not.toHaveTextContent('FDs');
    expect(within(screen.getByTestId(`row-${LOGIN}`)).getByRole('img')).toHaveAttribute('alt', 'PNB');
    expect(screen.getByRole('button', { name: 'Steps' })).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Steps' }));
    expect(screen.queryByTestId('steps-drawer')).toBeNull();
  });

  it.each([
    ['before it ran', 'skipped'],
    ['partway', 'done'],
  ] as const)('a login stopped by the person %s shows as stopped with a neutral badge', (_when, loginStatus) => {
    const a = step({ status: loginStatus, errorCode: loginStatus === 'done' ? null : 'cancelled' });
    const b = step({ id: 's-bal', order: 1, kind: 'balance', accountId: 'a1', accountLast4: '1234', accountKind: 'savings', status: 'skipped', errorCode: 'cancelled' });
    show(viewOf([...started([a, b])]));
    fireEvent.click(screen.getByRole('button', { name: 'Steps' }));
    const badge = screen.getByTestId('row-badge');
    expect(badge).toHaveTextContent('Stopped');
    expect(badge).toHaveAttribute('data-status', 'cancelled');
    expect(badge.className).not.toMatch(/destructive/);
  });

  it('the vault locking during the run puts a line under the bar', () => {
    show(viewOf(started([step({ status: 'running' })])), { vaultLocked: true });
    const line = screen.getByTestId('vault-locked-run');
    expect(line).toHaveTextContent('The vault was locked during this refresh.');
    expect(screen.getByTestId('run-bar').compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('RunScreen once the run is over', () => {
  it('the summary replaces the page; Show bank page brings it back, usable, with Back to summary', () => {
    const s = step({ status: 'done' });
    const { props } = show(viewOf([...started([s]), summaryOf([s])]), { canRetry: true });
    expect(screen.getByTestId('summary')).toBeInTheDocument();
    expect(screen.queryByTestId('bank-page')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry failed only' }));
    expect(props.onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show bank page' }));
    expect(screen.getByTestId('bank-page')).toHaveAttribute('data-interactive', 'true');
    expect(screen.getByTestId('bank-page-mode')).toHaveTextContent('Automation has stopped. The bank page is yours.');
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back to summary' }));
    expect(screen.getByTestId('summary')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('after a security stop the page comes first under a red bar; Summary shows the summary', () => {
    const s = step({ status: 'failed', errorCode: 'security_prompt' });
    show(viewOf([...started([s]), { type: 'step_changed', at: 2, runId: RUN, step: s }, summaryOf([s], 'partial')]));
    expect(screen.getByTestId('bar-step')).toHaveTextContent('Example - Holder showed a security prompt');
    expect(screen.getByTestId('run-bar').className).toMatch(/destructive/);
    expect(screen.getByTestId('security-stop')).toHaveTextContent('Nothing was clicked and the refresh stopped.');
    expect(screen.getByTestId('bank-page')).toHaveAttribute('data-interactive', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Summary' }));
    expect(screen.getByTestId('summary')).toBeInTheDocument();
    expect(screen.getByTestId('security-alert')).toHaveTextContent('Nothing was clicked');
  });
});
