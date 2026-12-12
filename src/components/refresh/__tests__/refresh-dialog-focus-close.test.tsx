import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { exampleLogin, SENTINEL } from '@/lib/refresh/testing/scenario';
import { pump, testDeps, type TestDeps } from '@/lib/refresh-ui/testing/test-deps';
import { useRefreshController } from '@/hooks/use-refresh-controller';
import type { RunSummary } from '@/lib/refresh';
import { setAppCovered } from '@/lib/app-lock/lock-cover';
import '@/lib/i18n';
import { RefreshDialog } from '../refresh-dialog';

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => setAppCovered(false));

function Harness({ deps, onSummaryClosed }: { deps: TestDeps; onSummaryClosed?: (s: RunSummary) => void }) {
  const controller = useRefreshController(deps);
  const [open, setOpen] = React.useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open refresh
      </button>
      <RefreshDialog
        open={open}
        onOpenChange={setOpen}
        controller={controller}
        platform={deps.platform}
        clock={deps.clock}
        onAddByHand={() => undefined}
        onSummaryClosed={onSummaryClosed}
      />
    </>
  );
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

async function openAndStart(deps: TestDeps, onSummaryClosed?: (s: RunSummary) => void) {
  render(<Harness deps={deps} onSummaryClosed={onSummaryClosed} />);
  await settleUi();
  await press(screen.getByRole('button', { name: 'Start' }));
}

function answer(value: string, label: 'Or type the OTP' | 'CAPTCHA', submit: 'Submit OTP' | 'Submit') {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: submit }));
}

describe('RefreshDialog: the code box takes the focus', () => {
  it('focuses the CAPTCHA box when it appears, then the OTP box that replaces it, and opens the keyboard', async () => {
    const deps = testDeps();
    const showKeyboard = jest.fn();
    deps.platform!.showKeyboard = showKeyboard;
    await openAndStart(deps);
    await pump(deps.clock, () => !!screen.queryByLabelText('CAPTCHA'));
    await settleUi();
    expect(screen.getByLabelText('CAPTCHA')).toHaveFocus();
    expect(showKeyboard).toHaveBeenCalledTimes(1);
    answer(SENTINEL.captcha, 'CAPTCHA', 'Submit');
    await pump(deps.clock, () => !!screen.queryByLabelText('Or type the OTP'));
    await settleUi();
    expect(screen.getByLabelText('Or type the OTP')).toHaveFocus();
    expect(showKeyboard).toHaveBeenCalledTimes(2);
  });

  it('does not take the focus while the app lock covers the app, and takes it once the lock lifts', async () => {
    const deps = testDeps();
    const showKeyboard = jest.fn();
    deps.platform!.showKeyboard = showKeyboard;
    setAppCovered(true);
    await openAndStart(deps);
    await pump(deps.clock, () => !!screen.queryByLabelText('CAPTCHA'));
    await settleUi();
    expect(screen.getByLabelText('CAPTCHA')).not.toHaveFocus();
    expect(showKeyboard).not.toHaveBeenCalled();
    act(() => setAppCovered(false));
    expect(screen.getByLabelText('CAPTCHA')).toHaveFocus();
    expect(showKeyboard).toHaveBeenCalledTimes(1);
  });

  it('never focuses or opens the keyboard for a prompt the bank page shows itself (the login)', async () => {
    const deps = testDeps({ logins: [exampleLogin('login-1', { loginMode: 'user_types' })] });
    const showKeyboard = jest.fn();
    deps.platform!.showKeyboard = showKeyboard;
    await openAndStart(deps);
    await pump(deps.clock, () => !!screen.queryByTestId('login-prompt'));
    await settleUi();
    expect(screen.queryByTestId('code-prompt')).toBeNull();
    expect(showKeyboard).not.toHaveBeenCalled();
    await press(screen.getByRole('button', { name: 'Stop' }));
  });
});

describe('RefreshDialog: closing the summary', () => {
  it('hands the closed summary to onSummaryClosed, once', async () => {
    const deps = testDeps({ scenario: { captcha: false } });
    const onSummaryClosed = jest.fn();
    await openAndStart(deps, onSummaryClosed);
    await pump(deps.clock, () => !!screen.queryByLabelText('Or type the OTP'));
    answer(SENTINEL.otp, 'Or type the OTP', 'Submit OTP');
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    expect(onSummaryClosed).not.toHaveBeenCalled();
    await press(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(onSummaryClosed).toHaveBeenCalledTimes(1);
    const s = onSummaryClosed.mock.calls[0][0] as RunSummary;
    expect(s.accounts.some((a) => a.saved)).toBe(true);
    expect(onSummaryClosed.mock.calls[0][1]).toBe(true);
  });

  it('says a save happened when an earlier run in the same visit saved and the retry saved nothing', async () => {
    const logins = [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Second' })];
    const deps = testDeps({ logins, scenario: { captcha: false } });
    const onSummaryClosed = jest.fn();
    await openAndStart(deps, onSummaryClosed);
    // The first login's OTP is answered; the second's times out.
    await pump(deps.clock, () => !!screen.queryByLabelText('Or type the OTP'));
    answer(SENTINEL.otp, 'Or type the OTP', 'Submit OTP');
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    expect(screen.getByTestId('summary')).toHaveTextContent('1 failed');
    // Retry the failed login; it times out again, so this run saves nothing.
    await press(screen.getByRole('button', { name: 'Retry failed only' }));
    await pump(deps.clock, () => !!screen.queryByLabelText('Or type the OTP'));
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    await press(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(onSummaryClosed).toHaveBeenCalledTimes(1);
    const [s, savedThisVisit] = onSummaryClosed.mock.calls[0] as [RunSummary, boolean];
    expect(s.accounts.some((a) => a.saved)).toBe(false);
    expect(savedThisVisit).toBe(true);
  }, 30_000);

  it('says a save happened when the visit ends without a summary after one that saved (the retry stopped at a locked vault)', async () => {
    const logins = [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Second' })];
    const deps = testDeps({ logins, scenario: { captcha: false } });
    const onSummaryClosed = jest.fn();
    await openAndStart(deps, onSummaryClosed);
    await pump(deps.clock, () => !!screen.queryByLabelText('Or type the OTP'));
    answer(SENTINEL.otp, 'Or type the OTP', 'Submit OTP');
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    // The vault locked meanwhile: the retry stops before it runs, back at the start choice.
    deps.getUnlockedVault = async () => null;
    await press(screen.getByRole('button', { name: 'Retry failed only' }));
    await settleUi();
    expect(screen.getByTestId('vault-locked')).toBeInTheDocument();
    await press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onSummaryClosed).toHaveBeenCalledTimes(1);
    const [s, savedThisVisit] = onSummaryClosed.mock.calls[0] as [RunSummary, boolean];
    expect(s.accounts.some((a) => a.saved)).toBe(true);
    expect(savedThisVisit).toBe(true);
  }, 30_000);

  it('does not call it for a visit that never finished a run', async () => {
    const deps = testDeps({ locked: true });
    const onSummaryClosed = jest.fn();
    await openAndStart(deps, onSummaryClosed);
    await settleUi();
    await press(screen.getByRole('button', { name: 'Cancel' }));
    expect(onSummaryClosed).not.toHaveBeenCalled();
  });

  it('does not call it when a running refresh is hidden', async () => {
    const deps = testDeps({ scenario: { captcha: false } });
    const onSummaryClosed = jest.fn();
    await openAndStart(deps, onSummaryClosed);
    await pump(deps.clock, () => !!screen.queryByLabelText('Or type the OTP'));
    await press(screen.getByRole('button', { name: 'Hide the bank page. The refresh keeps going.' }));
    expect(onSummaryClosed).not.toHaveBeenCalled();
  });
});
