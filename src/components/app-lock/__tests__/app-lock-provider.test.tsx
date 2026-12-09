/**
 * The app lock over the app: cold start, time away, the refresh deferral, fail closed on every
 * prompt failure, the password path when the phone's screen lock is gone, and that the app under
 * the lock stays mounted.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@/lib/i18n';
import type { AppLockAuthenticator, AuthResult, Availability } from '@/lib/app-lock/authenticator';
import { APP_LOCK_STORAGE_KEY } from '@/lib/app-lock/settings';
import { resetRefreshActivity, setRefreshBusy, useReportRefreshBusy } from '@/lib/app-lock/refresh-activity';
import { AppLockProvider, type AppLockProviderProps } from '../app-lock-provider';
import { useAppLock } from '../app-lock-context';
import { isAppCovered } from '@/lib/app-lock/lock-cover';

const MIN = 60_000;

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

let visibility: DocumentVisibilityState = 'visible';
beforeEach(() => {
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  resetRefreshActivity();
});

function setVisibility(v: DocumentVisibilityState) {
  visibility = v;
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

function storageWith(value: object | null) {
  const m = new Map<string, string>();
  if (value) m.set(APP_LOCK_STORAGE_KEY, JSON.stringify(value));
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: () => null,
    length: 0,
    map: m,
  };
}

type Deferred = { resolve(r: AuthResult): void; reject(e: unknown): void };

function fakeAuth(results: Array<AuthResult | Error | 'pending'> = [{ ok: true }]) {
  const pending: Deferred[] = [];
  const auth = {
    isAvailable: jest.fn(async (): Promise<Availability> => ({ available: true })),
    authenticate: jest.fn(() => {
      const next = results.length > 1 ? results.shift()! : results[0];
      if (next === 'pending') return new Promise<AuthResult>((resolve, reject) => pending.push({ resolve, reject }));
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve(next);
    }),
    setSecureWindow: jest.fn(async () => true),
  } satisfies AppLockAuthenticator;
  return { auth, pending };
}

const ENABLED = { enabled: true, timeoutMs: 5 * MIN, desktop: false };

function Balance({ onUnmount }: { onUnmount?: () => void }) {
  React.useEffect(() => () => onUnmount?.(), [onUnmount]);
  return <h2>Total ₹ 9,99,999</h2>;
}

function setup(props: Partial<AppLockProviderProps> & { stored?: object | null; children?: React.ReactNode } = {}) {
  const storage = storageWith(props.stored === undefined ? ENABLED : props.stored);
  let clock = 1_000_000;
  const now = () => clock;
  const { auth, pending } = fakeAuth();
  const onSignOut = jest.fn();
  const view = render(
    <AppLockProvider
      userId="user-a"
      authLoading={false}
     
      native
      storage={storage}
      now={now}
      onSignOut={onSignOut}
      authenticator={auth}
      {...props}
    >
      {props.children ?? <Balance />}
    </AppLockProvider>,
  );
  return {
    ...view,
    storage,
    auth: (props.authenticator as typeof auth | undefined) ?? auth,
    pending,
    onSignOut,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const balance = () => screen.queryByRole('heading', { name: /9,99,999/ });
const lockScreen = () => screen.queryByTestId('app-lock-screen');

async function flush() {
  // The auto-prompt waits one animation frame, then the prompt promise.
  await act(async () => {
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    await Promise.resolve();
  });
}

describe('AppLockProvider', () => {
  it('locks a cold start before any balance is reachable, and opens the prompt by itself', async () => {
    const { auth, pending } = fakeAuth(['pending']);
    setup({ authenticator: auth });
    expect(lockScreen()).toBeInTheDocument();
    expect(balance()).toBeNull();
    await flush();
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
    await act(async () => pending[0].resolve({ ok: true }));
    expect(lockScreen()).toBeNull();
    expect(balance()).toBeInTheDocument();
  });

  it('does nothing when the lock is off', async () => {
    const { auth } = setup({ stored: null });
    await flush();
    expect(lockScreen()).toBeNull();
    expect(auth.authenticate).not.toHaveBeenCalled();
    expect(balance()).toBeInTheDocument();
  });

  it('keeps the app mounted under the lock (a refresh and its OTP wait survive)', async () => {
    const onUnmount = jest.fn();
    const { auth } = fakeAuth([{ ok: false, reason: 'CANCELLED' }, { ok: true }]);
    setup({ authenticator: auth, children: <Balance onUnmount={onUnmount} /> });
    await flush();
    expect(lockScreen()).toBeInTheDocument();
    expect(screen.getByText('Total ₹ 9,99,999')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await waitFor(() => expect(lockScreen()).toBeNull());
    expect(onUnmount).not.toHaveBeenCalled();
  });

  it.each([
    ['CANCELLED', { ok: false, reason: 'CANCELLED' } as AuthResult, null],
    ['LOCKOUT', { ok: false, reason: 'LOCKOUT' } as AuthResult, /Too many attempts/],
    ['ERROR', { ok: false, reason: 'ERROR' } as AuthResult, /did not finish/],
    ['a thrown error', new Error('boom'), /did not finish/],
    ['a malformed result', { ok: 'yes' } as unknown as AuthResult, /did not finish/],
  ])('stays locked on %s', async (_name, result, note) => {
    const { auth } = fakeAuth([result as AuthResult]);
    setup({ authenticator: auth });
    await flush();
    await flush();
    expect(lockScreen()).toBeInTheDocument();
    expect(balance()).toBeNull();
    if (note) expect(screen.getByRole('alert')).toHaveTextContent(note);
    // Sign out stays available.
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled();
    // No retry loop: the Unlock button is the retry.
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
  });

  it('asks for the account password when the phone has no screen lock any more, and never opens without it', async () => {
    const { auth } = fakeAuth([{ ok: false, reason: 'NO_SCREEN_LOCK' }]);
    const verifyPassword = jest.fn(async (pw: string) => pw === 'right');
    const { storage } = setup({ authenticator: auth, verifyPassword });
    await flush();
    await flush();
    expect(screen.getByText(/no longer has a screen lock/)).toBeInTheDocument();
    const input = screen.getByLabelText('Balance Tracker password');
    fireEvent.change(input, { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check password' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('did not work'));
    expect(lockScreen()).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Balance Tracker password'), { target: { value: 'right' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check password' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Turn off' })).toBeInTheDocument());
    expect(lockScreen()).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Turn off' }));
    await waitFor(() => expect(lockScreen()).toBeNull());
    expect(JSON.parse(storage.map.get(APP_LOCK_STORAGE_KEY)!).enabled).toBe(false);
    expect(auth.setSecureWindow).toHaveBeenLastCalledWith(false);
  });

  it('a password check that throws keeps the lock', async () => {
    const { auth } = fakeAuth([{ ok: false, reason: 'NO_SCREEN_LOCK' }]);
    setup({
      authenticator: auth,
      verifyPassword: async () => {
        throw new Error('network');
      },
    });
    await flush();
    await flush();
    fireEvent.change(screen.getByLabelText('Balance Tracker password'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check password' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('did not work'));
    expect(lockScreen()).toBeInTheDocument();
  });

  it('"Keep on" after the password opens the app but keeps the setting', async () => {
    const { auth } = fakeAuth([{ ok: false, reason: 'NO_SCREEN_LOCK' }]);
    const { storage } = setup({ authenticator: auth, verifyPassword: async () => true });
    await flush();
    await flush();
    fireEvent.change(screen.getByLabelText('Balance Tracker password'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check password' }));
    await waitFor(() => screen.getByRole('button', { name: 'Keep on' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep on' }));
    expect(lockScreen()).toBeNull();
    expect(JSON.parse(storage.map.get(APP_LOCK_STORAGE_KEY)!).enabled).toBe(true);
  });

  async function unlockedSetup(extra: Partial<AppLockProviderProps> & { stored?: object } = {}) {
    const { auth } = fakeAuth([{ ok: true }]);
    const t = setup({ authenticator: auth, ...extra });
    await flush();
    await waitFor(() => expect(lockScreen()).toBeNull());
    auth.authenticate.mockClear();
    return { ...t, auth };
  }

  it('stays unlocked after a return within the timeout', async () => {
    const { advance, auth } = await unlockedSetup();
    setVisibility('hidden');
    advance(5 * MIN - 1);
    setVisibility('visible');
    await flush();
    expect(lockScreen()).toBeNull();
    expect(balance()).toBeInTheDocument();
    expect(auth.authenticate).not.toHaveBeenCalled();
  });

  it('locks after a return past the timeout and opens the prompt', async () => {
    const { advance, auth } = await unlockedSetup();
    setVisibility('hidden');
    advance(5 * MIN);
    setVisibility('visible');
    expect(lockScreen()).toBeInTheDocument();
    expect(balance()).toBeNull();
    await flush();
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
  });

  it('covers the app while it is in the background, so an old frame never shows balances', async () => {
    await unlockedSetup();
    setVisibility('hidden');
    expect(screen.getByTestId('app-lock-cover')).toBeInTheDocument();
    expect(balance()).toBeNull();
    setVisibility('visible');
    expect(screen.queryByTestId('app-lock-cover')).toBeNull();
    expect(balance()).toBeInTheDocument();
  });

  it('with "Immediately", any return locks', async () => {
    const { advance } = await unlockedSetup({ stored: { ...ENABLED, timeoutMs: 0 } });
    setVisibility('hidden');
    advance(1);
    setVisibility('visible');
    expect(lockScreen()).toBeInTheDocument();
  });

  it('a trip to the background during the prompt itself (the PIN screen) is not time away', async () => {
    const { auth, pending } = fakeAuth(['pending']);
    const t = setup({ authenticator: auth, stored: { ...ENABLED, timeoutMs: 0 } });
    await flush();
    setVisibility('hidden');
    t.advance(30_000);
    setVisibility('visible');
    await act(async () => pending[0].resolve({ ok: true }));
    expect(lockScreen()).toBeNull();
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
  });

  it('a prompt cancelled while the app is still hidden (Android 7-9 PIN screen) does not open a new prompt on return', async () => {
    const { auth, pending } = fakeAuth(['pending']);
    setup({ authenticator: auth });
    await flush();
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
    setVisibility('hidden');
    await act(async () => pending[0].reject(Object.assign(new Error('x'), { code: 'CANCELLED' })));
    setVisibility('visible');
    await flush();
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
    expect(lockScreen()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unlock' })).toBeEnabled();
  });

  it('time away during a Settings prompt still counts once that prompt is cancelled', async () => {
    const { auth, pending } = fakeAuth([{ ok: true }, 'pending']);
    let lock: ReturnType<typeof useAppLock> = null;
    function Probe() {
      lock = useAppLock();
      return <Balance />;
    }
    const t = setup({ authenticator: auth, children: <Probe /> });
    await flush();
    await waitFor(() => expect(lockScreen()).toBeNull());
    let change: Promise<unknown> = Promise.resolve();
    act(() => {
      change = lock!.setLockOn(false);
    });
    await act(async () => Promise.resolve());
    setVisibility('hidden');
    t.advance(60 * MIN);
    setVisibility('visible');
    await act(async () => {
      pending[0].reject(Object.assign(new Error('x'), { code: 'CANCELLED' }));
      await change;
    });
    expect(lockScreen()).toBeInTheDocument();
    expect(balance()).toBeNull();
  });

  it('a lock over the app hides the native bank page; a lock held for a refresh does not', async () => {
    const { auth, pending } = fakeAuth(['pending']);
    setup({ authenticator: auth });
    expect(isAppCovered()).toBe(true);
    await flush();
    await act(async () => pending[0].resolve({ ok: true }));
    expect(isAppCovered()).toBe(false);
  });

  it('after the account password, a return past the timeout asks again (the offer does not stay open)', async () => {
    const { auth } = fakeAuth([{ ok: false, reason: 'NO_SCREEN_LOCK' }]);
    const t = setup({ authenticator: auth, verifyPassword: async () => true });
    await flush();
    await flush();
    fireEvent.change(screen.getByLabelText('Balance Tracker password'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check password' }));
    await waitFor(() => screen.getByRole('button', { name: 'Turn off' }));
    setVisibility('hidden');
    t.advance(6 * MIN);
    setVisibility('visible');
    await flush();
    await flush();
    expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Keep on' })).toBeNull();
    expect(screen.getByLabelText('Balance Tracker password')).toBeInTheDocument();
  });

  it('a password check that never answers counts as failed, and Sign out stays usable meanwhile', async () => {
    jest.useFakeTimers({ doNotFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    try {
      const { auth } = fakeAuth([{ ok: false, reason: 'NO_SCREEN_LOCK' }]);
      const t = setup({ authenticator: auth, verifyPassword: () => new Promise<boolean>(() => undefined) });
      await flush();
      await flush();
      fireEvent.change(screen.getByLabelText('Balance Tracker password'), { target: { value: 'x' } });
      fireEvent.click(screen.getByRole('button', { name: 'Check password' }));
      expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled();
      await act(async () => {
        jest.advanceTimersByTime(20_000);
      });
      expect(screen.getByRole('alert')).toHaveTextContent('did not work');
      expect(lockScreen()).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
      await act(async () => Promise.resolve());
      expect(t.onSignOut).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('Escape pressed outside the lock reaches nothing behind it', async () => {
    const { auth } = fakeAuth(['pending']);
    const behind = jest.fn();
    document.addEventListener('keydown', behind, true);
    setup({ authenticator: auth });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(behind).not.toHaveBeenCalled();
    document.removeEventListener('keydown', behind, true);
  });

  it('with "Immediately", a prompt that succeeds while its PIN screen hides the app does not lock again on the return', async () => {
    const { auth, pending } = fakeAuth(['pending']);
    const t = setup({ authenticator: auth, stored: { ...ENABLED, timeoutMs: 0 } });
    await flush();
    setVisibility('hidden');
    await act(async () => pending[0].resolve({ ok: true }));
    t.advance(500);
    setVisibility('visible');
    await flush();
    expect(lockScreen()).toBeNull();
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
  });

  it('a success while hidden does not excuse a long time away after it', async () => {
    const { auth, pending } = fakeAuth(['pending', 'pending']);
    const t = setup({ authenticator: auth, stored: { ...ENABLED, timeoutMs: 0 } });
    await flush();
    setVisibility('hidden');
    await act(async () => pending[0].resolve({ ok: true }));
    t.advance(60 * MIN);
    setVisibility('visible');
    expect(lockScreen()).toBeInTheDocument();
  });

  it('leaving while the account password is being checked counts as time away', async () => {
    const { auth } = fakeAuth([{ ok: false, reason: 'NO_SCREEN_LOCK' }]);
    let answer: (ok: boolean) => void = () => undefined;
    const t = setup({ authenticator: auth, verifyPassword: () => new Promise<boolean>((r) => (answer = r)) });
    await flush();
    await flush();
    fireEvent.change(screen.getByLabelText('Balance Tracker password'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check password' }));
    setVisibility('hidden');
    t.advance(60 * MIN);
    await act(async () => answer(true));
    setVisibility('visible');
    await flush();
    expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Keep on' })).toBeNull();
    expect(lockScreen()).toBeInTheDocument();
  });

  it('says so when signing out fails, and stays locked', async () => {
    const { auth } = fakeAuth([{ ok: false, reason: 'CANCELLED' }]);
    setup({
      authenticator: auth,
      onSignOut: async () => {
        throw new Error('offline');
      },
    });
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Signing out did not finish'));
    expect(lockScreen()).toBeInTheDocument();
  });

  it('draws the lock while the session is read, but opens no prompt until a session exists', async () => {
    const { auth } = fakeAuth(['pending']);
    const t = setup({ authenticator: auth, authLoading: true, userId: null });
    await flush();
    expect(lockScreen()).toBeInTheDocument();
    expect(auth.authenticate).not.toHaveBeenCalled();
    t.rerender(
      <AppLockProvider userId={null} authLoading={false} native storage={t.storage} onSignOut={t.onSignOut} authenticator={auth}>
        <Balance />
      </AppLockProvider>,
    );
    await flush();
    expect(lockScreen()).toBeNull();
    expect(auth.authenticate).not.toHaveBeenCalled();
  });

  it('holds a lock that falls due during a refresh until the refresh ends, without touching it', async () => {
    const onUnmount = jest.fn();
    function Refresh({ busy }: { busy: boolean }) {
      useReportRefreshBusy(busy);
      return <Balance onUnmount={onUnmount} />;
    }
    const { auth } = fakeAuth([{ ok: true }, 'pending']);
    const t = setup({ authenticator: auth, children: <Refresh busy /> });
    await flush();
    await waitFor(() => expect(lockScreen()).toBeNull());
    // During a refresh the app is not covered in the background either (an OTP wait).
    setVisibility('hidden');
    expect(screen.queryByTestId('app-lock-cover')).toBeNull();
    t.advance(20 * MIN);
    setVisibility('visible');
    await flush();
    expect(lockScreen()).toBeNull();
    expect(balance()).toBeInTheDocument();
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
    // The refresh ends: the lock shows and the prompt opens.
    t.rerender(
      <AppLockProvider userId="user-a" authLoading={false} native storage={t.storage} now={() => 0} onSignOut={t.onSignOut} authenticator={auth}>
        <Refresh busy={false} />
      </AppLockProvider>,
    );
    expect(lockScreen()).toBeInTheDocument();
    await flush();
    expect(auth.authenticate).toHaveBeenCalledTimes(2);
    expect(onUnmount).not.toHaveBeenCalled();
  });

  it('a refresh that ends while the app is away does not hold the lock', async () => {
    const { advance } = await unlockedSetup();
    act(() => setRefreshBusy('r', true));
    setVisibility('hidden');
    advance(10 * MIN);
    act(() => setRefreshBusy('r', false));
    setVisibility('visible');
    expect(lockScreen()).toBeInTheDocument();
  });

  it('never locks a signed-out sign-in page; a sign-in then locks and asks for the prompt', async () => {
    const { auth } = fakeAuth(['pending']);
    const props = { authLoading: false, native: true, now: () => 0, onSignOut: jest.fn(), authenticator: auth };
    const storage = storageWith(ENABLED);
    const view = render(
      <AppLockProvider {...props} storage={storage} userId={null}>
        <p>Sign in</p>
      </AppLockProvider>,
    );
    await flush();
    expect(lockScreen()).toBeNull();
    expect(auth.authenticate).not.toHaveBeenCalled();
    view.rerender(
      <AppLockProvider {...props} storage={storage} userId="user-a">
        <Balance />
      </AppLockProvider>,
    );
    expect(lockScreen()).toBeInTheDocument();
    expect(balance()).toBeNull();
    await flush();
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
  });

  it('locks when another account signs in, but not when the same user\'s session is refreshed', async () => {
    const { auth } = fakeAuth([{ ok: true }]);
    const props = { authLoading: false, native: true, now: () => 0, onSignOut: jest.fn(), authenticator: auth, userId: 'user-a' };
    const storage = storageWith(ENABLED);
    const view = render(
      <AppLockProvider {...props} storage={storage} userId="user-a">
        <Balance />
      </AppLockProvider>,
    );
    await flush();
    await waitFor(() => expect(lockScreen()).toBeNull());
    view.rerender(
      <AppLockProvider {...props} storage={storage} userId="user-a">
        <Balance />
      </AppLockProvider>,
    );
    expect(lockScreen()).toBeNull();
    view.rerender(
      <AppLockProvider {...props} storage={storage} userId="user-b">
        <Balance />
      </AppLockProvider>,
    );
    expect(lockScreen()).toBeInTheDocument();
    expect(balance()).toBeNull();
  });

  it('a sign-out abandons a prompt that never answered; the next sign-in locks and a retry gets a working prompt', async () => {
    // As the plugin does: a second call while one is open is refused (and the open one cancelled).
    const pending: Deferred[] = [];
    let open = false;
    const auth = {
      isAvailable: jest.fn(async (): Promise<Availability> => ({ available: true })),
      authenticate: jest.fn(() => {
        if (open) {
          open = false;
          pending.shift()?.reject(Object.assign(new Error('x'), { code: 'ERROR' }));
          return Promise.reject(Object.assign(new Error('x'), { code: 'ERROR' }));
        }
        open = true;
        return new Promise<AuthResult>((resolve, reject) => pending.push({ resolve: (r) => ((open = false), resolve(r)), reject }));
      }),
      setSecureWindow: jest.fn(async () => true),
    } satisfies AppLockAuthenticator;
    const props = { authLoading: false, native: true, now: () => 0, onSignOut: jest.fn(), authenticator: auth };
    const storage = storageWith(ENABLED);
    const view = render(
      <AppLockProvider {...props} storage={storage} userId="user-a">
        <Balance />
      </AppLockProvider>,
    );
    await flush();
    expect(auth.authenticate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Unlocking/ })).toBeDisabled();
    view.rerender(
      <AppLockProvider {...props} storage={storage} userId={null}>
        <Balance />
      </AppLockProvider>,
    );
    view.rerender(
      <AppLockProvider {...props} storage={storage} userId="user-a">
        <Balance />
      </AppLockProvider>,
    );
    await flush();
    await flush();
    expect(lockScreen()).toBeInTheDocument();
    // The automatic prompt was refused natively (the stuck one cancelled); Unlock now works.
    expect(auth.authenticate).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await act(async () => Promise.resolve());
    expect(auth.authenticate).toHaveBeenCalledTimes(3);
    await act(async () => pending[pending.length - 1].resolve({ ok: true }));
    expect(lockScreen()).toBeNull();
  });

  it('unlocked, then signed out, then signed in again as the same user: locked and asks again', async () => {
    const { auth } = fakeAuth([{ ok: true }, 'pending']);
    const props = { authLoading: false, native: true, now: () => 0, onSignOut: jest.fn(), authenticator: auth };
    const storage = storageWith(ENABLED);
    const view = render(
      <AppLockProvider {...props} storage={storage} userId="user-a">
        <Balance />
      </AppLockProvider>,
    );
    await flush();
    await waitFor(() => expect(lockScreen()).toBeNull());
    view.rerender(
      <AppLockProvider {...props} storage={storage} userId={null}>
        <p>Sign in</p>
      </AppLockProvider>,
    );
    expect(lockScreen()).toBeNull();
    view.rerender(
      <AppLockProvider {...props} storage={storage} userId="user-a">
        <Balance />
      </AppLockProvider>,
    );
    expect(lockScreen()).toBeInTheDocument();
    expect(balance()).toBeNull();
    await flush();
    expect(auth.authenticate).toHaveBeenCalledTimes(2);
  });

  it('when the prompt can no longer work at all, asks for the account password instead', async () => {
    const { auth } = fakeAuth([{ ok: false, reason: 'ERROR' }]);
    auth.isAvailable.mockResolvedValue({ available: false, reason: 'UNSUPPORTED' });
    setup({ authenticator: auth, native: false, stored: { enabled: false, desktop: true, timeoutMs: 5 * MIN }, verifyPassword: async () => true });
    await flush();
    await flush();
    await waitFor(() => expect(screen.getByLabelText('Balance Tracker password')).toBeInTheDocument());
    expect(screen.getByText(/This browser can no longer check/)).toBeInTheDocument();
    expect(balance()).toBeNull();
  });

  it('a browser that reports a missing authenticator as a cancel (its timeout) also gets the password', async () => {
    const { auth } = fakeAuth([{ ok: false, reason: 'CANCELLED' }]);
    auth.isAvailable.mockResolvedValue({ available: false, reason: 'UNSUPPORTED' });
    setup({ authenticator: auth, native: false, stored: { enabled: false, desktop: true, timeoutMs: 5 * MIN }, verifyPassword: async () => true });
    await flush();
    await waitFor(() => expect(screen.getByLabelText('Balance Tracker password')).toBeInTheDocument());
  });

  it('a cancel or a lockout with the prompt still available never offers the password', async () => {
    for (const reason of ['CANCELLED', 'LOCKOUT'] as const) {
      const { auth } = fakeAuth([{ ok: false, reason }]);
      const view = setup({ authenticator: auth, verifyPassword: async () => true });
      await flush();
      await flush();
      expect(screen.queryByLabelText('Balance Tracker password')).toBeNull();
      expect(screen.getByRole('button', { name: 'Unlock' })).toBeInTheDocument();
      view.unmount();
    }
  });

  it('a sign-out that never answers says so, and stays locked', async () => {
    jest.useFakeTimers({ doNotFake: ['requestAnimationFrame', 'cancelAnimationFrame'] });
    try {
      const { auth } = fakeAuth([{ ok: false, reason: 'CANCELLED' }]);
      setup({ authenticator: auth, onSignOut: () => new Promise<void>(() => undefined) });
      await flush();
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
      expect(screen.getByRole('button', { name: /Signing out/ })).toBeDisabled();
      await act(async () => {
        jest.advanceTimersByTime(20_000);
      });
      expect(screen.getByRole('alert')).toHaveTextContent('has not finished yet');
      // Still in flight (a timer cannot cancel it); Unlock stays usable meanwhile.
      expect(screen.getByRole('button', { name: /Signing out/ })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Unlock' })).toBeEnabled();
      expect(lockScreen()).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('a session that comes back by itself (a token refresh after an offline start) never opens the lock', async () => {
    const { auth } = fakeAuth(['pending']);
    const t = setup({ authenticator: auth, userId: null });
    expect(lockScreen()).toBeNull();
    t.rerender(
      <AppLockProvider userId="user-a" authLoading={false} native storage={t.storage} onSignOut={t.onSignOut} authenticator={auth}>
        <Balance />
      </AppLockProvider>,
    );
    expect(lockScreen()).toBeInTheDocument();
    expect(balance()).toBeNull();
  });

  it('a session that appears while auth loads does not open the lock', async () => {
    const { auth } = fakeAuth(['pending']);
    const t = setup({ authenticator: auth, userId: null, authLoading: true });
    expect(lockScreen()).toBeInTheDocument();
    t.rerender(
      <AppLockProvider userId="user-a" authLoading={false} native storage={t.storage} onSignOut={t.onSignOut} authenticator={auth}>
        <Balance />
      </AppLockProvider>,
    );
    expect(lockScreen()).toBeInTheDocument();
  });

  it('signs out from the lock screen', async () => {
    const { auth } = fakeAuth([{ ok: false, reason: 'LOCKOUT' }]);
    const t = setup({ authenticator: auth });
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(t.onSignOut).toHaveBeenCalledTimes(1));
  });

  it('makes everything else on the page inert while locked, and restores it after', async () => {
    const outside = document.createElement('div');
    outside.setAttribute('data-testid', 'portal');
    document.body.appendChild(outside);
    const { auth, pending } = fakeAuth(['pending']);
    setup({ authenticator: auth });
    expect(outside).toHaveAttribute('inert');
    expect(outside).toHaveAttribute('aria-hidden', 'true');
    // A portal opened while locked is covered too.
    const late = document.createElement('div');
    await act(async () => {
      document.body.appendChild(late);
      await Promise.resolve();
    });
    expect(late).toHaveAttribute('inert');
    await flush();
    await act(async () => pending[0].resolve({ ok: true }));
    expect(outside).not.toHaveAttribute('inert');
    expect(outside).not.toHaveAttribute('aria-hidden');
    expect(late).not.toHaveAttribute('inert');
    outside.remove();
    late.remove();
  });

  it('puts the stored setting on the Android window at start', async () => {
    const { auth } = setup();
    expect(auth.setSecureWindow).toHaveBeenCalledWith(true);
  });

  it('in a browser, follows the desktop switch, not the Android one', async () => {
    const { auth } = fakeAuth(['pending']);
    setup({ authenticator: auth, native: false, stored: { enabled: true, desktop: false, timeoutMs: 5 * MIN } });
    await flush();
    expect(lockScreen()).toBeNull();
    expect(auth.setSecureWindow).not.toHaveBeenCalled();
  });

  it('in a browser with the desktop switch on, locks and says so for a computer', async () => {
    const { auth } = fakeAuth(['pending']);
    setup({ authenticator: auth, native: false, stored: { enabled: false, desktop: true, timeoutMs: 5 * MIN } });
    expect(screen.getByText(/this computer's fingerprint or PIN/)).toBeInTheDocument();
  });
});
