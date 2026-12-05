import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { FakeClock, MemoryRefreshStore } from '@/lib/refresh';
import { exampleLogin, SENTINEL } from '@/lib/refresh/testing/scenario';
import { pump, testDeps, type TestDeps } from '@/lib/refresh-ui/testing/test-deps';
import { useRefreshController } from '@/hooks/use-refresh-controller';
import '@/lib/i18n';
import { RefreshDialog } from '../refresh-dialog';

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

function Harness({ deps, onAddByHand = () => undefined }: { deps: TestDeps; onAddByHand?: () => void }) {
  const controller = useRefreshController(deps);
  return (
    <RefreshDialog open onOpenChange={() => undefined} controller={controller} platform={deps.platform} clock={deps.clock} onAddByHand={onAddByHand} />
  );
}

/** Clicks a button whose handler starts async work, inside act so its updates are flushed. */
const press = (el: HTMLElement) =>
  act(async () => {
    fireEvent.click(el);
    await new Promise((r) => setTimeout(r, 0));
  });

const settleUi = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

async function openAndStart(deps: TestDeps) {
  render(<Harness deps={deps} />);
  await settleUi();
  await press(screen.getByRole('button', { name: 'Start' }));
}

const has = (text: string | RegExp) => () => screen.queryAllByText(text).length > 0;

/** Types into the open prompt and taps Submit, as the user would. */
function answerPrompt(value: string, label: 'Or type the OTP' | 'CAPTCHA', submit: 'Submit OTP' | 'Submit') {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: submit }));
}

describe('RefreshDialog', () => {
  it('walks a full refresh: bank page, CAPTCHA, OTP, then the summary', async () => {
    const deps = testDeps();
    await openAndStart(deps);
    await pump(deps.clock, () => !!screen.queryByLabelText('CAPTCHA'));
    expect(screen.getByText('Refreshing · full refresh')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'CAPTCHA picture from the bank page' })).toHaveAttribute('src', expect.stringMatching(/^data:image\/png;base64,/));
    expect(screen.getByRole('timer')).toHaveTextContent('5:00 left of 5:00');
    const page = screen.getByTestId('bank-page');
    expect(page).toHaveAttribute('data-interactive', 'false');
    expect(screen.getByTestId('bank-page-mode')).toHaveTextContent('Watching only');
    expect(screen.getByTestId('last-action')).toHaveTextContent('Automation:');
    answerPrompt(SENTINEL.captcha, 'CAPTCHA', 'Submit');
    await pump(deps.clock, () => !!screen.queryByLabelText('Or type the OTP'));
    expect(screen.getByText('Example - Ravi sent an OTP to the registered mobile.')).toBeInTheDocument();
    answerPrompt(SENTINEL.otp, 'Or type the OTP', 'Submit OTP');
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    const summary = within(screen.getByTestId('summary'));
    expect(summary.getByText('4 done · 0 failed · 0 skipped')).toBeInTheDocument();
    expect(summary.getByText(/Savings ••••1234/)).toBeInTheDocument();
    expect(summary.queryByRole('button', { name: 'Retry failed only' })).not.toBeInTheDocument();
    expect(screen.getByText('Refresh finished')).toBeInTheDocument();
  });

  it('lets the user take over the bank page and give it back', async () => {
    const deps = testDeps();
    await openAndStart(deps);
    await pump(deps.clock, () => !!screen.queryByTestId('bank-page'));
    fireEvent.click(screen.getByRole('button', { name: 'Take over' }));
    expect(screen.getByTestId('bank-page')).toHaveAttribute('data-interactive', 'true');
    expect(screen.getByTestId('bank-page-mode')).toHaveTextContent('Automation is still running');
    fireEvent.click(screen.getByRole('button', { name: 'Watch only' }));
    expect(screen.getByTestId('bank-page')).toHaveAttribute('data-interactive', 'false');
    await press(screen.getByRole('button', { name: 'Stop refresh' }));
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
  });

  it('hands the bank page to the user while a login waits to be typed', async () => {
    const deps = testDeps({ logins: [exampleLogin('login-1', { loginMode: 'user_types' })] });
    await openAndStart(deps);
    await pump(deps.clock, () => !!screen.queryByTestId('login-prompt'));
    expect(screen.getByTestId('bank-page')).toHaveAttribute('data-interactive', 'true');
    expect(screen.queryByRole('button', { name: 'Take over' })).not.toBeInTheDocument();
    expect(screen.getByText(/tap the bank's own Login button/)).toBeInTheDocument();
    await press(screen.getByRole('button', { name: 'Stop refresh' }));
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    expect(screen.getByText('The refresh was stopped.')).toBeInTheDocument();
  });

  it('fails the step after 5:00 with no OTP, says why, and offers retry', async () => {
    const deps = testDeps({ scenario: { captcha: false } });
    await openAndStart(deps);
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    expect(screen.getByTestId('timed-out')).toHaveTextContent('Timed out after 5 minutes');
    const summary = within(screen.getByTestId('summary'));
    expect(summary.getAllByText('No OTP was entered within 5 minutes.').length).toBeGreaterThan(0);
    expect(summary.getByText('Accounts not updated keep their earlier value for today.')).toBeInTheDocument();
    await press(summary.getByRole('button', { name: 'Retry failed only' }));
    await pump(deps.clock, () => has('Refreshing · retry failed only')());
  });

  it('stops at the security prompt, says so plainly and clicks nothing more', async () => {
    const deps = testDeps({ scenario: { captcha: false, otp: false, landing: '/app/welcome' } });
    await openAndStart(deps);
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    const alert = screen.getByTestId('security-stop');
    expect(alert).toHaveTextContent('Example - Ravi showed a security prompt');
    expect(alert).toHaveTextContent('Nothing was clicked');
    expect(within(alert).queryByRole('button')).toBeNull();
    const host = deps.hosts[0];
    const welcome = host.log.findIndex((a) => 'url' in a && a.url.endsWith('/app/welcome'));
    expect(welcome).toBeGreaterThan(-1);
    expect(host.log.slice(welcome).filter((a) => a.op === 'click' || a.op === 'fill' || a.op === 'navigate')).toEqual([]);
    expect(screen.getByTestId('row-login-1')).toHaveTextContent('Stopped');
    // The alert says to finish on the bank page by hand, so the page is handed over.
    expect(screen.getByTestId('bank-page')).toHaveAttribute('data-interactive', 'true');
    expect(screen.getByTestId('bank-page-mode')).toHaveTextContent('The bank page is yours');
    expect(screen.queryByRole('button', { name: 'Take over' })).toBeNull();
  });

  it('a login skipped by another bank\'s security prompt says it never ran', async () => {
    const logins = [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Second' })];
    const deps = testDeps({ logins, scenario: { captcha: false, otp: false, landing: '/app/welcome' } });
    await openAndStart(deps);
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    const second = screen.getByTestId('row-login-2');
    expect(second).toHaveTextContent('Stopped');
    expect(second).toHaveTextContent("Not run: the refresh stopped after another bank's security prompt.");
    expect(second).not.toHaveTextContent('The bank showed its security block');
    expect(screen.getByTestId('row-login-1')).toHaveTextContent('The bank showed its security block');
  });

  it('stops claiming automation drives the page once the run is over', async () => {
    const deps = testDeps();
    await openAndStart(deps);
    await pump(deps.clock, () => !!screen.queryByLabelText('CAPTCHA'));
    answerPrompt(SENTINEL.captcha, 'CAPTCHA', 'Submit');
    await pump(deps.clock, () => !!screen.queryByLabelText('Or type the OTP'));
    answerPrompt(SENTINEL.otp, 'Or type the OTP', 'Submit OTP');
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    expect(screen.getByTestId('bank-page')).toHaveAttribute('data-interactive', 'false');
    expect(screen.getByTestId('bank-page-mode')).toHaveTextContent('Automation has stopped');
    expect(screen.getByTestId('bank-page-mode')).not.toHaveTextContent('Watching only');
  });

  it('offers "Retry failed only" by default after a partial run, and can run a full refresh instead', async () => {
    const store = new MemoryRefreshStore();
    const first = testDeps({ store, scenario: { captcha: false } });
    const r1 = render(<Harness deps={first} />);
    await settleUi();
    await press(screen.getByRole('button', { name: 'Start' }));
    await pump(first.clock, () => !!screen.queryByTestId('summary'));
    r1.unmount();

    const deps = testDeps({ store, clock: first.clock, scenario: { captcha: false } });
    render(<Harness deps={deps} />);
    await settleUi();
    const offer = screen.getByTestId('offer');
    expect(offer).toHaveTextContent('Previous refresh partly failed');
    expect(offer).toHaveTextContent('Example - Ravi · Login (No OTP was entered within 5 minutes.)');
    expect(screen.getByRole('radio', { name: /Retry failed only/ })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: /Full refresh/ }));
    expect(screen.getByRole('radio', { name: /Full refresh/ })).toBeChecked();
    await press(screen.getByRole('button', { name: 'Start' }));
    await pump(deps.clock, () => has('Refreshing · full refresh')());
    await press(screen.getByRole('button', { name: 'Stop refresh' }));
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
  });

  it('says the vault stayed locked and the refresh did not start', async () => {
    const deps = testDeps({ locked: true });
    await openAndStart(deps);
    await settleUi();
    // The unlock prompt is the vault provider's; when it gives no vault the run never starts.
    expect(screen.getByTestId('vault-locked')).toHaveTextContent('The vault stayed locked, so the refresh did not start.');
    expect(screen.queryByLabelText(/passphrase/i)).toBeNull();
  });

  it('shows the web panel with the last run, and "Add today by hand" opens the entry form', async () => {
    const store = new MemoryRefreshStore();
    const phone = testDeps({ store, scenario: { captcha: false } });
    const r1 = render(<Harness deps={phone} />);
    await settleUi();
    await press(screen.getByRole('button', { name: 'Start' }));
    await pump(phone.clock, () => !!screen.queryByTestId('summary'));
    r1.unmount();

    const web = testDeps({ store, clock: phone.clock, web: true });
    const onAdd = jest.fn();
    render(<Harness deps={web} onAddByHand={onAdd} />);
    await settleUi();
    expect(screen.getByText('Refresh runs in the Android app')).toBeInTheDocument();
    expect(screen.getByTestId('web-last-run')).toHaveTextContent('partly failed');
    expect(screen.getByTestId('web-panel')).toHaveTextContent('Example - Ravi · Login');
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    await press(screen.getByRole('button', { name: 'Add today by hand' }));
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it('promises the 7-day cap only for a login the engine lowered', async () => {
    const deps = testDeps({ scenario: { captcha: false, otp: false, landing: '/app/welcome' } });
    await openAndStart(deps);
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    const alert = screen.getByTestId('security-stop');
    expect(alert).toHaveTextContent('For the next 7 days this login asks you to type it yourself.');
    expect(alert).not.toHaveTextContent('HDFC');
  });

  it('lists the unfinished steps when the vault is locked at "Retry failed only" in the summary', async () => {
    const deps = testDeps({ scenario: { captcha: false } });
    await openAndStart(deps);
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    deps.getUnlockedVault = async () => null;
    await press(within(screen.getByTestId('summary')).getByRole('button', { name: 'Retry failed only' }));
    await settleUi();
    expect(screen.getByTestId('vault-locked')).toBeInTheDocument();
    expect(screen.getByTestId('offer')).toHaveTextContent('4 steps did not finish:');
    expect(screen.getByTestId('offer')).toHaveTextContent('Example - Ravi · Login (No OTP was entered within 5 minutes.)');
  });

  it('starts no run when the dialog goes away while the vault is being unlocked', async () => {
    const deps = testDeps();
    let release: (v: unknown) => void = () => undefined;
    const vault = deps.getUnlockedVault;
    deps.getUnlockedVault = () => new Promise((r) => (release = r)).then(() => vault());
    const r = render(<Harness deps={deps} />);
    await settleUi();
    await press(screen.getByRole('button', { name: 'Start' }));
    r.unmount();
    await act(async () => {
      release(null);
      await new Promise((x) => setTimeout(x, 0));
    });
    await act(async () => {
      deps.clock.advance(10_000);
      await new Promise((x) => setTimeout(x, 0));
    });
    expect(deps.hosts).toHaveLength(0);
  });

  it('says the refresh is starting while the vault unlocks, and Stop then starts nothing', async () => {
    const deps = testDeps();
    let release: (v: unknown) => void = () => undefined;
    const vault = deps.getUnlockedVault;
    deps.getUnlockedVault = () => new Promise((r) => (release = r)).then(() => vault());
    render(<Harness deps={deps} />);
    await settleUi();
    await press(screen.getByRole('button', { name: 'Start' }));
    expect(screen.getByTestId('starting')).toHaveTextContent('Starting the refresh');
    await press(screen.getByRole('button', { name: 'Stop refresh' }));
    await act(async () => {
      release(null);
      await new Promise((x) => setTimeout(x, 0));
    });
    expect(deps.hosts).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Start' })).toBeInTheDocument();
  });

  it('names the halting login in the offer, and says the others never ran', async () => {
    const store = new MemoryRefreshStore();
    const logins = [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Second' })];
    const first = testDeps({ store, logins, scenario: { captcha: false, otp: false, landing: '/app/welcome' } });
    const r1 = render(<Harness deps={first} />);
    await settleUi();
    await press(screen.getByRole('button', { name: 'Start' }));
    await pump(first.clock, () => !!screen.queryByTestId('summary'));
    r1.unmount();
    render(<Harness deps={testDeps({ store, logins, clock: first.clock })} />);
    await settleUi();
    const offer = screen.getByTestId('offer');
    expect(offer).toHaveTextContent('Example - Ravi · Login (The bank showed its security block. Nothing was clicked.)');
    expect(offer).toHaveTextContent("Example - Second · Login (Not run: the refresh stopped after another bank's security prompt.)");
  });

  it('ignores a load that finishes after the dialog was closed', async () => {
    const deps = testDeps();
    let release: () => void = () => undefined;
    const load = deps.loadLogins;
    deps.loadLogins = () => new Promise<void>((r) => (release = r)).then(load);
    function Closable() {
      const controller = useRefreshController(deps);
      const [open, setOpen] = React.useState(true);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>reopen</button>
          <span data-testid="phase">{controller.state.phase}</span>
          <RefreshDialog open={open} onOpenChange={setOpen} controller={controller} platform={deps.platform} clock={deps.clock} onAddByHand={() => undefined} />
        </>
      );
    }
    render(<Closable />);
    await settleUi();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await settleUi();
    await act(async () => {
      release();
      await new Promise((x) => setTimeout(x, 0));
    });
    expect(screen.getByTestId('phase')).toHaveTextContent('idle');
  });

  it('keeps the web panel and "Add today by hand" when the last run cannot be read', async () => {
    const web = testDeps({ web: true });
    web.loadLogins = async () => {
      throw new Error('offline');
    };
    render(<Harness deps={web} />);
    await settleUi();
    expect(screen.getByText('Refresh runs in the Android app')).toBeInTheDocument();
    expect(screen.getByTestId('web-load-failed')).toHaveTextContent('could not be loaded');
    expect(screen.getByRole('button', { name: 'Add today by hand' })).toBeInTheDocument();
  });

  it('does not list steps of a run still going on the phone as failed', async () => {
    const store = new MemoryRefreshStore();
    await store.createRun(
      { id: 'phone-run', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'running', startedAt: Date.UTC(2026, 11, 5, 4), finishedAt: null },
      [{ id: 'phone-step', runId: 'phone-run', order: 0, bankLoginId: 'login-1', accountId: null, kind: 'login', status: 'pending', errorCode: null, retryOf: null, startedAt: null, finishedAt: null }],
    );
    const clock = new FakeClock(Date.UTC(2026, 11, 5, 4, 5));
    const web = testDeps({ store, clock, web: true });
    render(<Harness deps={web} />);
    await settleUi();
    expect(screen.getByTestId('web-last-run')).toHaveTextContent('still running');
    expect(screen.queryByText('Steps that did not finish:')).toBeNull();
  });

  it('lists the steps of a phone run left running for over an hour', async () => {
    const store = new MemoryRefreshStore();
    await store.createRun(
      { id: 'phone-run', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'running', startedAt: Date.UTC(2026, 11, 5, 3), finishedAt: null },
      [{ id: 'phone-step', runId: 'phone-run', order: 0, bankLoginId: 'login-1', accountId: null, kind: 'login', status: 'pending', errorCode: null, retryOf: null, startedAt: null, finishedAt: null }],
    );
    const web = testDeps({ store, clock: new FakeClock(Date.UTC(2026, 11, 5, 5)), web: true });
    render(<Harness deps={web} />);
    await settleUi();
    expect(screen.getByText('Steps that did not finish:')).toBeInTheDocument();
  });

  it('renders bank-related text as text, never as markup', async () => {
    const label = '<img src=x onerror="window.__pwned=1">Bank';
    const deps = testDeps({ logins: [exampleLogin('login-1', { label })], scenario: { captcha: false } });
    await openAndStart(deps);
    await pump(deps.clock, () => !!screen.queryByLabelText('Or type the OTP'));
    expect(screen.getAllByText(label, { exact: false }).length).toBeGreaterThan(0);
    expect(document.querySelector('img[src="x"]')).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    await press(screen.getByRole('button', { name: 'Stop refresh' }));
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
  });
});
