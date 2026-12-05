/**
 * The Android refresh platform over a recording plugin: which host it builds,
 * how its bank page places, shows, hides and gates the native view, and that
 * the session ends when the dialog of a finished run closes.
 */
import { act, render } from '@testing-library/react';
import { CapacitorRefreshHost, type BankWebViewPlugin } from '@/lib/refresh/hosts';
import { createAndroidRefreshPlatform, defaultRefreshPlatform, visibleRect } from '../android-platform';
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
    expect(host).toBeInstanceOf(CapacitorRefreshHost);
    // An origin no adapter declares is refused before the plugin is asked.
    await expect(host.navigate('https://example.com/', null)).rejects.toThrow();
    expect(plugin.calls.some((c) => c.method === 'setScope')).toBe(false);
  });

  it('places the native page on its box, clipped to the dialog, and hides it on unmount', async () => {
    const plugin = recordingPlugin();
    const p = createAndroidRefreshPlatform({ plugin });
    p.createHost(noSecrets);
    const { BankPage } = p;
    const { container, rerender, unmount } = render(
      <div data-testid="scroller" style={{ overflowY: 'auto' }}>
        <BankPage interactive={false} origin={null} />
      </div>,
    );
    const scroller = container.firstElementChild!;
    const page = container.querySelector('[data-testid="android-bank-page"]')!;
    box(scroller, { left: 10, top: 100, width: 300, height: 400 });
    box(page, { left: 20, top: 450, width: 280, height: 256 });
    await frame();
    // Bottom cut at the scroller's edge (500): 50 px of the page are visible.
    expect(plugin.calls).toContainEqual({ method: 'setBounds', args: { x: 20, y: 450, width: 280, height: 50 } });
    expect(plugin.calls).toContainEqual({ method: 'setInteractive', args: { interactive: false } });
    const iBounds = plugin.calls.findIndex((c) => c.method === 'setBounds');
    const iShow = plugin.calls.findIndex((c) => c.method === 'setVisible' && (c.args as { visible: boolean }).visible);
    expect(iBounds).toBeLessThan(iShow);

    // Scrolled out of the dialog: hidden, not drawn over the dialog's buttons.
    box(page, { left: 20, top: 600, width: 280, height: 256 });
    await frame();
    expect(plugin.calls.at(-1)).toEqual({ method: 'setVisible', args: { visible: false } });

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
});
