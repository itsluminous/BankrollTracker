/**
 * The Android refresh platform over a recording plugin: which host it builds,
 * how its bank page places, shows, hides and gates the native view, and that
 * the session ends when the dialog of a finished run closes.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { FakeClock } from '@/lib/refresh';
import { CapacitorRefreshHost, type BankWebViewPlugin } from '@/lib/refresh/hosts';
import { exampleLogin, SENTINEL } from '@/lib/refresh/testing/scenario';
// The screens are imported here, not inside the tests: on a cold Jest cache transforming them
// takes seconds, which inside a test counted against its 5 s timeout. A test that times out
// keeps running, and its later act() calls overlapping the next test's left React's act scope
// open, so every later render in this file stayed empty.
import { RefreshButton } from '@/components/refresh/refresh-button';
import { RunScreen } from '@/components/refresh/run-screen';
import { pump, testDeps } from '@/lib/refresh-ui/testing/test-deps';
import { createAndroidRefreshPlatform, defaultRefreshPlatform, PlacedBankHost, visibleRect } from '../android-platform';
import { reduceRunView } from '../view-state';
import { setAppCovered } from '@/lib/app-lock/lock-cover';
import '@/lib/i18n';

type Call = { method: string; args: unknown };

function recordingPlugin(): BankWebViewPlugin & { calls: Call[] } {
  const calls: Call[] = [];
  const rec =
    (method: string, result: unknown = undefined) =>
    async (args?: unknown) => {
      calls.push({ method, args });
      return result;
    };
  return {
    calls,
    setScope: rec('setScope'),
    navigate: rec('navigate'),
    snapshot: rec('snapshot'),
    fill: rec('fill'),
    click: rec('click'),
    waitIdle: rec('waitIdle', { ok: true }),
    waitSelector: rec('waitSelector', { ok: true }),
    cancelWaits: rec('cancelWaits'),
    captureRect: rec('captureRect'),
    windows: rec('windows', { windows: [] }),
    focusWindow: rec('focusWindow'),
    closeWindow: rec('closeWindow'),
    setVisible: rec('setVisible'),
    setBounds: rec('setBounds'),
    setInteractive: rec('setInteractive'),
    setLoginLock: rec('setLoginLock'),
    viewInfo: rec('viewInfo'),
    onScreen: rec('onScreen', { onScreen: true }),
    close: rec('close'),
    startSmsConsent: rec('startSmsConsent', { code: '123456' }),
    cancelSmsConsent: rec('cancelSmsConsent'),
  } as BankWebViewPlugin & { calls: Call[] };
}

const noSecrets = { resolve: async () => 'x' };

function box(el: Element, r: { left: number; top: number; width: number; height: number }) {
  (el as HTMLElement).getBoundingClientRect = () =>
    ({ ...r, x: r.left, y: r.top, right: r.left + r.width, bottom: r.top + r.height, toJSON: () => r }) as DOMRect;
}

// The window size the full-screen test changes, put back after every test (even one that
// failed part-way), so no later test runs in a 390 x 780 window.
const viewport = { innerWidth: window.innerWidth, innerHeight: window.innerHeight };
afterEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: viewport.innerWidth });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: viewport.innerHeight });
});

const frame = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 250));
  });

describe('Android refresh platform', () => {
  it('hides the native page at once while the app lock covers the app, and shows it again after', async () => {
    const plugin = recordingPlugin();
    const p = createAndroidRefreshPlatform({ plugin });
    p.createHost(noSecrets);
    const { BankPage } = p;
    const { container, unmount } = render(<BankPage interactive origin={null} />);
    const page = container.querySelector('[data-testid="android-bank-page"]')!;
    box(page, { left: 0, top: 100, width: 300, height: 300 });
    await frame();
    expect(plugin.calls.at(-1)).toEqual({ method: 'setVisible', args: { visible: true } });
    plugin.calls.length = 0;
    try {
      act(() => setAppCovered(true));
      // Synchronously, not on the next poll.
      expect(plugin.calls).toEqual([{ method: 'setVisible', args: { visible: false } }]);
      await frame();
      expect(plugin.calls.filter((c) => c.method === 'setVisible')).toEqual([{ method: 'setVisible', args: { visible: false } }]);
    } finally {
      act(() => setAppCovered(false));
    }
    await frame();
    expect(plugin.calls.at(-1)).toEqual({ method: 'setVisible', args: { visible: true } });
    unmount();
  });

  it('opens the keyboard on the app field through the plugin, and never throws', async () => {
    const plugin = recordingPlugin();
    (plugin as unknown as { showAppKeyboard: (o: unknown) => Promise<void> }).showAppKeyboard = async (o) => {
      plugin.calls.push({ method: 'showAppKeyboard', args: o as never });
    };
    const p = createAndroidRefreshPlatform({ plugin });
    p.showKeyboard?.();
    p.showKeyboard?.({ takeFocus: false });
    await act(async () => undefined);
    expect(plugin.calls).toEqual([
      { method: 'showAppKeyboard', args: { takeFocus: true } },
      { method: 'showAppKeyboard', args: { takeFocus: false } },
    ]);
    // A plugin that refuses, or one without the method (an older native side), is ignored.
    (plugin as unknown as { showAppKeyboard: () => Promise<void> }).showAppKeyboard = () => Promise.reject(new Error('CLOSED'));
    expect(() => p.showKeyboard?.()).not.toThrow();
    const bare = recordingPlugin();
    expect(() => createAndroidRefreshPlatform({ plugin: bare }).showKeyboard?.()).not.toThrow();
    await act(async () => undefined);
  });

  it('is null in a browser (jsdom is not the Android app)', () => {
    expect(defaultRefreshPlatform()).toBeNull();
  });

  it('runs the real PNB and HDFC adapters on the native host', async () => {
    const plugin = recordingPlugin();
    const p = createAndroidRefreshPlatform({ plugin });
    expect(p.device).toBe('Android app');
    expect(p.adapters.map((a) => a.bank)).toEqual(['PNB', 'HDFC']);
    const host = p.createHost(noSecrets);
    expect(host).toBeInstanceOf(PlacedBankHost);
    expect((host as unknown as { inner: unknown }).inner).toBeInstanceOf(CapacitorRefreshHost);
    // An origin no adapter declares is refused before the plugin is asked.
    await expect(host.navigate('https://example.com/', null)).rejects.toThrow();
    expect(plugin.calls.some((c) => c.method === 'setScope')).toBe(false);
  });

  it('shows the native page on the part of its box on screen, cut to it, and hides it otherwise', async () => {
    const plugin = recordingPlugin();
    const p = createAndroidRefreshPlatform({ plugin });
    const host = p.createHost(noSecrets);
    // The engine's own show is not passed on: only the dialog's bank page shows the native page.
    await host.setVisible(true);
    expect(plugin.calls.filter((c) => c.method === 'setVisible')).toEqual([]);
    const { BankPage } = p;
    const { container, rerender, unmount } = render(
      <div data-testid="scroller" style={{ overflowY: 'auto' }}>
        <BankPage interactive={false} origin={null} />
      </div>,
    );
    const scroller = container.firstElementChild!;
    const page = container.querySelector('[data-testid="android-bank-page"]')!;
    box(scroller, { left: 10, top: 100, width: 300, height: 400 });
    // Below the dialog's scroll area: hidden.
    box(page, { left: 20, top: 520, width: 280, height: 256 });
    await frame();
    expect(plugin.calls.some((c) => c.method === 'setBounds')).toBe(false);
    expect(plugin.calls.at(-1)).toEqual({ method: 'setVisible', args: { visible: false } });
    expect(plugin.calls).toContainEqual({ method: 'setInteractive', args: { interactive: false } });

    // Partly inside (its top 50 px): the visible part, with the whole page at its offset, then shown.
    box(page, { left: 20, top: 450, width: 280, height: 256 });
    await frame();
    let iBounds = plugin.calls.findIndex((c) => c.method === 'setBounds');
    expect(plugin.calls[iBounds]).toEqual({
      method: 'setBounds',
      args: { x: 20, y: 450, width: 280, height: 50, page: { offsetX: 0, offsetY: 0, width: 280, height: 256 } },
    });
    expect(plugin.calls[iBounds + 1]).toEqual({ method: 'setVisible', args: { visible: true } });

    // Scrolled up past the top: cut at the top; the page keeps its size, so the bank page is not laid out again.
    plugin.calls.length = 0;
    box(page, { left: 20, top: 30, width: 280, height: 256 });
    await frame();
    iBounds = plugin.calls.findIndex((c) => c.method === 'setBounds');
    expect(plugin.calls[iBounds]).toEqual({
      method: 'setBounds',
      args: { x: 20, y: 100, width: 280, height: 186, page: { offsetX: 0, offsetY: -70, width: 280, height: 256 } },
    });

    // Fully inside: placed on its whole box.
    plugin.calls.length = 0;
    box(page, { left: 20, top: 140, width: 280, height: 256 });
    await frame();
    iBounds = plugin.calls.findIndex((c) => c.method === 'setBounds');
    expect(plugin.calls[iBounds]).toEqual({
      method: 'setBounds',
      args: { x: 20, y: 140, width: 280, height: 256, page: { offsetX: 0, offsetY: 0, width: 280, height: 256 } },
    });
    expect(plugin.calls[iBounds + 1]).toEqual({ method: 'setVisible', args: { visible: true } });

    rerender(
      <div data-testid="scroller" style={{ overflowY: 'auto' }}>
        <BankPage interactive origin={null} />
      </div>,
    );
    await frame();
    expect(plugin.calls).toContainEqual({ method: 'setInteractive', args: { interactive: true } });

    plugin.calls.length = 0;
    unmount();
    expect(plugin.calls).toEqual([{ method: 'setVisible', args: { visible: false } }]);
  });

  it('full screen: the native page gets exactly the box under the bar, shared, and the Steps drawer only shrinks it', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const plugin = recordingPlugin();
    const p = createAndroidRefreshPlatform({ plugin });
    p.createHost(noSecrets);
    const step = {
      id: 's1', order: 0, kind: 'login' as const, status: 'running' as const, errorCode: null, bankLoginId: 'l1', bankLabel: 'PNB - Home',
      accountId: null, accountLast4: null, accountKind: null, retryOf: null, startedAt: 0, finishedAt: null,
    };
    let view = reduceRunView(null, { type: 'run_started', at: 0, runId: 'r', recordDate: '2026-12-05', mode: 'full', parentRunId: null, steps: [step] });
    view = reduceRunView(view, { type: 'bank_page', at: 0, runId: 'r', visible: true, origin: 'https://iretail.pnb.bank.in' })!;
    const noop = () => undefined;
    const props = { clock: new FakeClock(), BankPage: p.BankPage, onAnswer: () => true, onSkip: noop, vaultLocked: false, onHide: noop, onStop: noop, onClose: noop, canRetry: false, onRetry: noop, storeFailed: false };
    const { rerender } = render(<RunScreen view={view} {...props} />);
    const page = () => document.querySelector('[data-testid="android-bank-page"]')!;
    // A 390 x 780 phone: the bar takes the top 132 px, the page the rest.
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 780 });
    box(page(), { left: 0, top: 132, width: 390, height: 648 });
    await frame();
    const bounds = () => plugin.calls.filter((c) => c.method === 'setBounds').map((c) => c.args);
    expect(bounds().at(-1)).toEqual({ x: 0, y: 132, width: 390, height: 648, page: { offsetX: 0, offsetY: 0, width: 390, height: 648 } });
    expect(plugin.calls).toContainEqual({ method: 'setInteractive', args: { interactive: true } });
    expect(plugin.calls.at(-1)).toEqual({ method: 'setVisible', args: { visible: true } });

    // The Steps drawer opens under the bar: the page box moves down and shrinks; nothing covers it.
    fireEvent.click(screen.getByRole('button', { name: 'Steps' }));
    box(page(), { left: 0, top: 420, width: 390, height: 360 });
    await frame();
    expect(bounds().at(-1)).toEqual({ x: 0, y: 420, width: 390, height: 360, page: { offsetX: 0, offsetY: 0, width: 390, height: 360 } });

    // The engine locks the page for the login: the screen does not take the page from the person itself.
    plugin.calls.length = 0;
    rerender(<RunScreen view={reduceRunView(view, { type: 'page_lock', at: 1, runId: 'r', stepId: 's1', locked: true })!} {...props} />);
    await frame();
    expect(plugin.calls.filter((c) => c.method === 'setInteractive')).toEqual([]);

    // Finished: the summary replaces the page, so native hides it; Show bank page places it again.
    const done = reduceRunView(view, {
      type: 'run_finished', at: 2, runId: 'r',
      summary: { runId: 'r', recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'done', startedAt: 0, finishedAt: 2, steps: [{ ...step, status: 'done' }], accounts: [], counts: { total: 1, done: 1, failed: 0, skipped: 0 }, retryableStepIds: [], blockedLogins: [] },
    })!;
    plugin.calls.length = 0;
    rerender(<RunScreen view={done} {...props} />);
    expect(plugin.calls).toContainEqual({ method: 'setVisible', args: { visible: false } });
    fireEvent.click(screen.getByRole('button', { name: 'Show bank page' }));
    box(page(), { left: 0, top: 100, width: 390, height: 680 });
    await frame();
    expect(bounds().at(-1)).toEqual({ x: 0, y: 100, width: 390, height: 680, page: { offsetX: 0, offsetY: 0, width: 390, height: 680 } });
  });

  it('passes the engine\'s login lock straight to native', async () => {
    const plugin = recordingPlugin();
    const host = createAndroidRefreshPlatform({ plugin }).createHost(noSecrets) as PlacedBankHost;
    await host.setPageLock!(true);
    await host.setPageLock!(false);
    expect(plugin.calls.filter((c) => c.method === 'setLoginLock')).toEqual([
      { method: 'setLoginLock', args: { locked: true } },
      { method: 'setLoginLock', args: { locked: false } },
    ]);
  });

  it('never shows a page again once the session ended, and says so', async () => {
    const plugin = recordingPlugin();
    const p = createAndroidRefreshPlatform({ plugin });
    const host = p.createHost(noSecrets) as PlacedBankHost;
    await p.endSession!();
    plugin.calls.length = 0;
    host.show({ x: 0, y: 0, width: 300, height: 300 });
    await host.setInteractive(true);
    expect(plugin.calls).toEqual([]);
    const { BankPage } = p;
    render(<BankPage interactive={false} origin={null} />);
    await frame();
    expect(document.body).toHaveTextContent('The bank page of this refresh is closed.');
    expect(plugin.calls).toEqual([]);
  });

  it('asks SMS consent through the run host and ends the session once', async () => {
    const plugin = recordingPlugin();
    const p = createAndroidRefreshPlatform({ plugin });
    expect(await p.smsAutofill!.listen(new AbortController().signal)).toBeNull();
    p.createHost(noSecrets);
    expect(await p.smsAutofill!.listen(new AbortController().signal)).toBe('123456');
    await p.endSession!();
    await p.endSession!();
    expect(plugin.calls.filter((c) => c.method === 'close')).toHaveLength(1);
  });

  it('does not show the page when native refused its place', async () => {
    const plugin = recordingPlugin();
    plugin.setBounds = async (args) => {
      plugin.calls.push({ method: 'setBounds', args });
      throw { code: 'BAD_ARGUMENT' };
    };
    const host = createAndroidRefreshPlatform({ plugin }).createHost(noSecrets) as PlacedBankHost;
    host.show({ x: 0, y: 0, width: 300, height: 300 });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(plugin.calls.map((c) => c.method)).toEqual(['setBounds', 'setVisible']);
    expect(plugin.calls[1].args).toEqual({ visible: false });
  });

  it('visibleRect is null for a box off screen', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    box(el, { left: 0, top: -500, width: 100, height: 100 });
    expect(visibleRect(el)).toBeNull();
    el.remove();
  });
});

describe('bank session end', () => {
  it('ends the session when a finished run is closed, never while one runs, and on unmount', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const deps = testDeps();
    const endSession = jest.fn(async () => undefined);
    deps.platform = { ...deps.platform!, endSession };
    const press = (el: HTMLElement) =>
      act(async () => {
        fireEvent.click(el);
        await new Promise((r) => setTimeout(r, 0));
      });
    const closeDialog = () => press(screen.getAllByRole('button', { name: /^(Close|Close the refresh|Hide the bank page\. The refresh keeps going\.)$/ })[0]);
    const { unmount } = render(<RefreshButton deps={deps} onAddByHand={() => undefined} />);
    await press(screen.getByRole('button', { name: 'Refresh balances' }));
    await press(screen.getByRole('button', { name: 'Start' }));
    await pump(deps.clock, () => !!screen.queryByLabelText('CAPTCHA'));
    // Closed mid-run: the run goes on and its session stays.
    await closeDialog();
    expect(endSession).not.toHaveBeenCalled();
    await press(screen.getByRole('button', { name: 'Refresh needs you' }));
    fireEvent.change(screen.getByLabelText('CAPTCHA'), { target: { value: SENTINEL.captcha } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await pump(deps.clock, () => !!screen.queryByLabelText('Or type the OTP'));
    fireEvent.change(screen.getByLabelText('Or type the OTP'), { target: { value: SENTINEL.otp } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit OTP' }));
    await pump(deps.clock, () => !!screen.queryByTestId('summary'));
    expect(endSession).not.toHaveBeenCalled();
    await closeDialog();
    expect(endSession).toHaveBeenCalledTimes(1);
    unmount();
    expect(endSession).toHaveBeenCalledTimes(2);
  });

  it('ends the session when a run finishes while the dialog is closed', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    // Two logins: the pause between banks keeps the run going while the dialog closes.
    const logins = [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Second' })];
    const deps = testDeps({ logins, scenario: { captcha: false, otp: false } });
    const endSession = jest.fn(async () => undefined);
    deps.platform = { ...deps.platform!, endSession };
    const press = (el: HTMLElement) =>
      act(async () => {
        fireEvent.click(el);
        await new Promise((r) => setTimeout(r, 0));
      });
    render(<RefreshButton deps={deps} onAddByHand={() => undefined} />);
    await press(screen.getByRole('button', { name: 'Refresh balances' }));
    await press(screen.getByRole('button', { name: 'Start' }));
    await press(screen.getAllByRole('button', { name: /^(Close|Close the refresh|Hide the bank page\. The refresh keeps going\.)$/ })[0]);
    expect(endSession).not.toHaveBeenCalled();
    await pump(deps.clock, () => endSession.mock.calls.length > 0);
    expect(endSession).toHaveBeenCalledTimes(1);
    // The summary is still there when the dialog opens again.
    await press(screen.getByRole('button', { name: /Refresh/ }));
    expect(screen.getByTestId('summary')).toBeInTheDocument();
  });

  it('keeps the session of a run stopped by a security prompt while the dialog is closed, for the hand-over', async () => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const logins = [exampleLogin('login-1'), exampleLogin('login-2', { label: 'Example - Second' })];
    const deps = testDeps({ logins, scenario: { captcha: false, otp: false, landing: '/app/welcome', newTabAfterLogin: true, newTabDelayMs: 5000 } });
    const endSession = jest.fn(async () => undefined);
    deps.platform = { ...deps.platform!, endSession };
    const press = (el: HTMLElement) =>
      act(async () => {
        fireEvent.click(el);
        await new Promise((r) => setTimeout(r, 0));
      });
    render(<RefreshButton deps={deps} onAddByHand={() => undefined} />);
    await press(screen.getByRole('button', { name: 'Refresh balances' }));
    await press(screen.getByRole('button', { name: 'Start' }));
    // Closed while the run is going (the bank's new tab is still loading).
    expect(document.querySelector('[data-badge]')!.getAttribute('data-badge')).toBe('running');
    await press(screen.getAllByRole('button', { name: /^(Close|Close the refresh|Hide the bank page\. The refresh keeps going\.)$/ })[0]);
    const icon = () => document.querySelector('[data-badge]')!.getAttribute('data-badge');
    await pump(deps.clock, () => icon() !== 'running');
    await press(document.querySelector('[data-badge]') as HTMLElement);
    expect(document.body).toHaveTextContent('Example - Ravi showed a security prompt');
    expect(endSession).not.toHaveBeenCalled();
    // Closing the dialog that showed the hand-over ends it.
    await press(screen.getAllByRole('button', { name: /^(Close|Close the refresh|Hide the bank page\. The refresh keeps going\.)$/ })[0]);
    expect(endSession).toHaveBeenCalledTimes(1);
  });
});
