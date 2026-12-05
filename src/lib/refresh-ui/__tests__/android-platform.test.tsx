/**
 * The Android refresh platform over a recording plugin: which host it builds,
 * how its bank page places, shows, hides and gates the native view, and that
 * the session ends when the dialog of a finished run closes.
 */
import { act, render } from '@testing-library/react';
import { CapacitorRefreshHost, type BankWebViewPlugin } from '@/lib/refresh/hosts';
import { createAndroidRefreshPlatform, defaultRefreshPlatform, PlacedBankHost, visibleRect } from '../android-platform';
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

const frame = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 250));
  });

describe('Android refresh platform', () => {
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
    const { fireEvent, screen } = await import('@testing-library/react');
    const { RefreshButton } = await import('@/components/refresh/refresh-button');
    const { pump, testDeps } = await import('@/lib/refresh-ui/testing/test-deps');
    const { SENTINEL } = await import('@/lib/refresh/testing/scenario');
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const deps = testDeps();
    const endSession = jest.fn(async () => undefined);
    deps.platform = { ...deps.platform!, endSession };
    const press = (el: HTMLElement) =>
      act(async () => {
        fireEvent.click(el);
        await new Promise((r) => setTimeout(r, 0));
      });
    const closeDialog = () => press(screen.getAllByRole('button', { name: 'Close' })[0]);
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
    const { fireEvent, screen } = await import('@testing-library/react');
    const { RefreshButton } = await import('@/components/refresh/refresh-button');
    const { pump, testDeps } = await import('@/lib/refresh-ui/testing/test-deps');
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const { exampleLogin } = await import('@/lib/refresh/testing/scenario');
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
    await press(screen.getAllByRole('button', { name: 'Close' })[0]);
    expect(endSession).not.toHaveBeenCalled();
    await pump(deps.clock, () => endSession.mock.calls.length > 0);
    expect(endSession).toHaveBeenCalledTimes(1);
    // The summary is still there when the dialog opens again.
    await press(screen.getByRole('button', { name: /Refresh/ }));
    expect(screen.getByTestId('summary')).toBeInTheDocument();
  });

  it('keeps the session of a run stopped by a security prompt while the dialog is closed, for the hand-over', async () => {
    const { fireEvent, screen } = await import('@testing-library/react');
    const { RefreshButton } = await import('@/components/refresh/refresh-button');
    const { pump, testDeps } = await import('@/lib/refresh-ui/testing/test-deps');
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const { exampleLogin } = await import('@/lib/refresh/testing/scenario');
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
    await press(screen.getAllByRole('button', { name: 'Close' })[0]);
    const icon = () => document.querySelector('[data-badge]')!.getAttribute('data-badge');
    await pump(deps.clock, () => icon() !== 'running');
    await press(document.querySelector('[data-badge]') as HTMLElement);
    expect(document.body).toHaveTextContent('Example - Ravi showed a security prompt');
    expect(endSession).not.toHaveBeenCalled();
    // Closing the dialog that showed the hand-over ends it.
    await press(screen.getAllByRole('button', { name: 'Close' })[0]);
    expect(endSession).toHaveBeenCalledTimes(1);
  });
});
