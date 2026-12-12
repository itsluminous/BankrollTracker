import * as React from 'react';
import { act, render } from '@testing-library/react';
import { AppLockContext, type AppLockContextValue } from '@/components/app-lock/app-lock-context';
import type { AppLinksPlugin } from '@/lib/app-links/app-links-plugin';
import { takeArrival } from '@/lib/app-links/arrival';
import { AppLinkListener } from '../app-link-listener';

const mockPush = jest.fn();
let mockPath = '/';
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush, replace: jest.fn() }), usePathname: () => mockPath }));

function fakePlugin(initial: string | null) {
  let pending = initial;
  let fire: (() => void) | null = null;
  const remove = jest.fn();
  const plugin: AppLinksPlugin = {
    takePending: jest.fn(async () => {
      const url = pending;
      pending = null;
      return { url };
    }),
    addListener: jest.fn(async (_e: 'appLink', fn: () => void) => {
      fire = fn;
      return { remove };
    }),
  };
  return {
    plugin,
    remove,
    arrive(url: string) {
      pending = url;
      fire?.();
    },
  };
}

const lock = (status: AppLockContextValue['status']) =>
  ({ native: true, settings: {}, active: true, status, availability: null, setLockOn: jest.fn(), setTimeoutMs: jest.fn() }) as unknown as AppLockContextValue;

function mount(p: ReturnType<typeof fakePlugin>, { signedIn = true, status = 'unlocked' as AppLockContextValue['status'], native = true } = {}) {
  const ui = (s: boolean, st: AppLockContextValue['status']) => (
    <AppLockContext.Provider value={lock(st)}>
      <AppLinkListener signedIn={s} native={native} plugin={p.plugin} />
    </AppLockContext.Provider>
  );
  const r = render(ui(signedIn, status));
  return { ...r, rerender: (s = signedIn, st = status) => r.rerender(ui(s, st)) };
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => {
  mockPush.mockClear();
  mockPath = '/';
  takeArrival();
});

describe('AppLinkListener', () => {
  it('hands the launch link to the dashboard', async () => {
    const p = fakePlugin('https://my-balance-tracker.vercel.app/?date=2026-11-28');
    mount(p);
    await flush();
    expect(takeArrival()).toEqual({ kind: 'day', raw: '2026-11-28' });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('goes to the dashboard first when another page is open', async () => {
    mockPath = '/settings';
    const p = fakePlugin('https://my-balance-tracker.vercel.app/?date=2026-11-28');
    mount(p);
    await flush();
    expect(mockPush).toHaveBeenCalledWith('/');
    expect(takeArrival()).toEqual({ kind: 'day', raw: '2026-11-28' });
  });

  it('opens Settings for a Settings link, and the unknown-link notice for any other path', async () => {
    const p = fakePlugin('https://my-balance-tracker.vercel.app/settings');
    mount(p);
    await flush();
    expect(mockPush).toHaveBeenCalledWith('/settings');
    expect(takeArrival()).toBeNull();
    await act(async () => p.arrive('https://my-balance-tracker.vercel.app/nope'));
    await flush();
    expect(takeArrival()).toEqual({ kind: 'unknown' });
  });

  it('does not take the link while locked or signed out, and takes it after', async () => {
    const p = fakePlugin('https://my-balance-tracker.vercel.app/?date=2026-11-28');
    const m = mount(p, { status: 'locked' });
    await flush();
    expect(p.plugin.takePending).not.toHaveBeenCalled();
    m.rerender(false, 'unlocked');
    await flush();
    expect(p.plugin.takePending).not.toHaveBeenCalled();
    m.rerender(true, 'unlocked');
    await flush();
    expect(takeArrival()).toEqual({ kind: 'day', raw: '2026-11-28' });
  });

  it('takes a link that arrives while the app runs', async () => {
    const p = fakePlugin(null);
    mount(p);
    await flush();
    expect(takeArrival()).toBeNull();
    await act(async () => p.arrive('https://my-balance-tracker.vercel.app/?date=2026-11-20'));
    await flush();
    expect(takeArrival()).toEqual({ kind: 'day', raw: '2026-11-20' });
  });

  it('ignores a link to another site', async () => {
    const p = fakePlugin('https://evil.example/?date=2026-11-28');
    mount(p);
    await flush();
    expect(takeArrival()).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('does nothing in a browser', async () => {
    const p = fakePlugin('https://my-balance-tracker.vercel.app/?date=2026-11-28');
    mount(p, { native: false });
    await flush();
    expect(p.plugin.addListener).not.toHaveBeenCalled();
    expect(p.plugin.takePending).not.toHaveBeenCalled();
  });

  it('removes its listener on unmount', async () => {
    const p = fakePlugin(null);
    const m = mount(p);
    await flush();
    m.unmount();
    expect(p.remove).toHaveBeenCalled();
  });
});
