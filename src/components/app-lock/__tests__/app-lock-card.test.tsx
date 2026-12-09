/**
 * Settings, App lock: turning the lock on or off needs a successful prompt; nothing changes
 * otherwise. Turning it on puts FLAG_SECURE on the Android window before the setting is saved.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@/lib/i18n';
import type { AppLockAuthenticator, AuthResult, Availability } from '@/lib/app-lock/authenticator';
import { APP_LOCK_STORAGE_KEY } from '@/lib/app-lock/settings';
import { resetRefreshActivity } from '@/lib/app-lock/refresh-activity';
import { AppLockProvider } from '../app-lock-provider';
import { AppLockCard } from '../app-lock-card';

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
beforeEach(() => resetRefreshActivity());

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

function auth(result: AuthResult, availability: Availability = { available: true }, secureOk = true) {
  const calls: string[] = [];
  const a = {
    isAvailable: jest.fn(async () => availability),
    authenticate: jest.fn(async () => {
      calls.push('authenticate');
      return result;
    }),
    setSecureWindow: jest.fn(async (on: boolean) => {
      calls.push(`secure:${on}`);
      return secureOk;
    }),
  } satisfies AppLockAuthenticator;
  return { a, calls };
}

async function renderCard(a: AppLockAuthenticator, stored: object | null, native = true) {
  const storage = storageWith(stored);
  render(
    <AppLockProvider userId="user-a" authLoading={false} native={native} storage={storage} onSignOut={() => undefined} authenticator={a}>
      <AppLockCard />
    </AppLockProvider>,
  );
  await act(async () => {
    await Promise.resolve();
  });
  return storage;
}

/** Clicks the switch once it is usable (availability read, any earlier toggle finished). */
async function clickSwitch() {
  await waitFor(() => expect(screen.getByRole('switch')).toBeEnabled());
  fireEvent.click(screen.getByRole('switch'));
}

const stored = (s: ReturnType<typeof storageWith>) => {
  const raw = s.map.get(APP_LOCK_STORAGE_KEY);
  return raw ? JSON.parse(raw) : null;
};

describe('AppLockCard', () => {
  it('shows the Android rows as drawn: the switch, its help, and the timeout (5 minutes by default)', async () => {
    const { a } = auth({ ok: true });
    await renderCard(a, null);
    expect(screen.getByText('App lock')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: "Lock with the phone's screen lock" })).not.toBeChecked();
    expect(screen.getByText('Fingerprint, face or PIN, as when you unlock the phone.')).toBeInTheDocument();
    expect(screen.getByText('Balances are also hidden in recent apps, and screenshots are blocked.')).toBeInTheDocument();
    expect(screen.getByText('A refresh in progress is never interrupted.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Lock after the app is away for' })).toHaveTextContent('5 minutes');
    expect(screen.queryByText('Also lock in desktop browsers')).toBeNull();
  });

  it('turns on only after a successful prompt, with the window made secure first', async () => {
    const { a, calls } = auth({ ok: true });
    const storage = await renderCard(a, null);
    await clickSwitch();
    await waitFor(() => expect(screen.getByRole('switch')).toBeChecked());
    expect(stored(storage)).toEqual({ enabled: true, timeoutMs: 300_000, desktop: false });
    // The start-up sync, then the prompt, then the flag, then the save.
    expect(calls).toEqual(['secure:false', 'authenticate', 'secure:true']);
  });

  it.each(['CANCELLED', 'LOCKOUT', 'ERROR', 'NO_SCREEN_LOCK'] as const)('stays off when the prompt ends %s', async (reason) => {
    const { a } = auth({ ok: false, reason });
    const storage = await renderCard(a, null);
    await clickSwitch();
    await waitFor(() => expect(a.authenticate).toHaveBeenCalled());
    await act(async () => Promise.resolve());
    expect(screen.getByRole('switch')).not.toBeChecked();
    expect(stored(storage)).toBeNull();
    expect(a.setSecureWindow).not.toHaveBeenCalledWith(true);
  });

  it('stays off when the window cannot be made secure', async () => {
    const { a } = auth({ ok: true }, { available: true }, false);
    const storage = await renderCard(a, null);
    await clickSwitch();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('could not be saved'));
    expect(screen.getByRole('switch')).not.toBeChecked();
    expect(stored(storage)).toBeNull();
  });

  it('is disabled with a note on a phone without a screen lock', async () => {
    const { a } = auth({ ok: true }, { available: false, reason: 'NO_SCREEN_LOCK' });
    await renderCard(a, null);
    await waitFor(() => expect(screen.getByText('Set up a screen lock on this phone first.')).toBeInTheDocument());
    expect(screen.getByRole('switch')).toBeDisabled();
  });

  it('turning off also needs the prompt', async () => {
    const { a } = auth({ ok: false, reason: 'CANCELLED' });
    // Locked on start: unlock is the first prompt in this test, so let it through, then refuse.
    a.authenticate.mockResolvedValueOnce({ ok: true });
    const storage = await renderCard(a, { enabled: true, timeoutMs: 60_000, desktop: false });
    await waitFor(() => expect(screen.queryByTestId('app-lock-screen')).toBeNull());
    expect(screen.getByRole('switch')).toBeChecked();
    await clickSwitch();
    await waitFor(() => expect(a.authenticate).toHaveBeenCalledTimes(2));
    await act(async () => Promise.resolve());
    // The first toggle has finished (the switch is usable again) before the second one.
    await waitFor(() => expect(screen.getByRole('switch')).toBeEnabled());
    expect(screen.getByRole('switch')).toBeChecked();
    expect(stored(storage).enabled).toBe(true);
    a.authenticate.mockResolvedValueOnce({ ok: true });
    await clickSwitch();
    await waitFor(() => expect(screen.getByRole('switch')).not.toBeChecked());
    expect(stored(storage).enabled).toBe(false);
    expect(a.setSecureWindow).toHaveBeenLastCalledWith(false);
  });

  it('turning off on a phone whose screen lock is gone locks the app for the password check', async () => {
    const { a } = auth({ ok: false, reason: 'NO_SCREEN_LOCK' });
    a.authenticate.mockResolvedValueOnce({ ok: true });
    await renderCard(a, { enabled: true, timeoutMs: 60_000, desktop: false });
    await waitFor(() => expect(screen.queryByTestId('app-lock-screen')).toBeNull());
    await clickSwitch();
    await waitFor(() => expect(screen.getByTestId('app-lock-screen')).toBeInTheDocument());
  });

  it('in a browser shows the desktop switch, off by default', async () => {
    const { a } = auth({ ok: true });
    const storage = await renderCard(a, null, false);
    const sw = screen.getByRole('switch', { name: 'Also lock in desktop browsers' });
    expect(sw).not.toBeChecked();
    await waitFor(() => expect(sw).toBeEnabled());
    expect(screen.queryByText("Lock with the phone's screen lock")).toBeNull();
    expect(screen.getByText(/Hides balances on this browser until you confirm it is you/)).toBeInTheDocument();
    fireEvent.click(sw);
    await waitFor(() => expect(sw).toBeChecked());
    expect(stored(storage)).toEqual({ enabled: false, timeoutMs: 300_000, desktop: true });
    expect(a.setSecureWindow).not.toHaveBeenCalled();
  });

  it('in a browser without a platform authenticator, the switch cannot be turned on', async () => {
    const { a } = auth({ ok: true }, { available: false, reason: 'UNSUPPORTED' });
    await renderCard(a, null, false);
    await waitFor(() => expect(screen.getByRole('switch')).toBeDisabled());
    expect(screen.getByText('This browser cannot check your fingerprint, face or PIN.')).toBeInTheDocument();
  });
});
