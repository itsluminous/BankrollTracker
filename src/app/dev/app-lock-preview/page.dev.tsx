"use client";

/**
 * DEV-ONLY PREVIEW. Routed only under `next dev` (see next.config.ts: the `dev.tsx` page
 * extension exists only in the development phase), so it is never part of `next build` or a
 * static export. It renders the real app lock screen and the real Settings screen with its App
 * lock card, against an in-memory fake Supabase client and a fake authenticator, with synthetic
 * data; it makes no network call and stores nothing (the lock setting lives in memory).
 *
 * Query: ?theme=dark|light (absent: the app's own theme wiring)
 *   &screen=lock|password|offer-off|settings
 *   &platform=android|web
 */
import * as React from 'react';
import { useSearchParams } from 'next/navigation';
import { createVault } from '@/lib/vault';
import { saveVaultKey } from '@/lib/db/bank-refresh-repo';
import { FakeSupabase } from '@/lib/db/testing/fake-supabase';
import { VaultProvider } from '@/components/vault/vault-provider';
import { SettingsView } from '@/components/settings/settings-view';
import { LoginPolicyContext } from '@/components/settings/login-mode-control';
import { AppLockProvider } from '@/components/app-lock/app-lock-provider';
import type { AppLockAuthenticator, AuthResult } from '@/lib/app-lock/authenticator';
import { APP_LOCK_STORAGE_KEY } from '@/lib/app-lock/settings';
import { applyPreviewTheme, previewTheme } from '@/lib/dev-preview/preview-theme';

const PREVIEW_USER = '00000000-0000-4000-8000-00000000a10c';

/** localStorage stand-in, so the preview never writes the browser's real setting. */
function memoryStorage(initial: object): Storage {
  const m = new Map<string, string>([[APP_LOCK_STORAGE_KEY, JSON.stringify(initial)]]);
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => (m.has(k) ? m.get(k)! : null),
    key: (i) => Array.from(m.keys())[i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  };
}

function fakeAuthenticator(screen: string): AppLockAuthenticator {
  // lock: the prompt was cancelled, so the lock screen waits on its Unlock button.
  // password / offer-off: the phone's screen lock was removed after the lock was turned on.
  // settings: every prompt succeeds.
  const result: AuthResult =
    screen === 'settings' ? { ok: true } : screen === 'lock' ? { ok: false, reason: 'CANCELLED' } : { ok: false, reason: 'NO_SCREEN_LOCK' };
  return {
    isAvailable: async () => ({ available: true }),
    authenticate: async () => result,
    setSecureWindow: async () => true,
  };
}

/** A synthetic dashboard behind the lock (never visible while locked). */
function FakeDashboard() {
  return (
    <div className="p-6">
      <h2 className="text-2xl font-bold text-primary">Total ₹ 12,34,567</h2>
      <p className="text-muted-foreground">Synthetic preview data</p>
    </div>
  );
}

function AppLockPreview() {
  const params = useSearchParams();
  const screen = params.get('screen') ?? 'lock';
  const native = params.get('platform') !== 'web';
  const theme = previewTheme(params.get('theme'));
  const [db, setDb] = React.useState<FakeSupabase | null>(null);

  React.useEffect(() => {
    applyPreviewTheme(theme);
  }, [theme]);

  React.useEffect(() => {
    if (screen !== 'settings') return;
    const fake = new FakeSupabase(PREVIEW_USER);
    void createVault(PREVIEW_USER, 'preview vault passphrase')
      .then(({ record, vault }) => {
        vault.lock();
        return saveVaultKey(fake.client, { iterations: record.iterations, salt: record.salt, wrappedDek: record.wrappedDek, wrapIv: record.wrapIv });
      })
      .then(() => setDb(fake));
  }, [screen]);

  const auth = React.useMemo(() => fakeAuthenticator(screen), [screen]);
  // Settings as drawn: the lock on, 5 minutes; in a browser the desktop switch is off.
  const storage = React.useMemo(
    () => memoryStorage(native ? { enabled: true, timeoutMs: 300_000, desktop: false } : { enabled: false, timeoutMs: 300_000, desktop: screen !== 'settings' }),
    [native, screen],
  );

  if (screen === 'settings' && !db) return null;
  return (
    <AppLockProvider
      key={`${screen}-${native}`}
      userId={PREVIEW_USER}
      authLoading={false}
      native={native}
      storage={storage}
      authenticator={auth}
      onSignOut={() => undefined}
      verifyPassword={async () => true}
    >
      {screen === 'settings' && db ? (
        <LoginPolicyContext.Provider value={null}>
          <VaultProvider client={db.client} userId={PREVIEW_USER}>
            <SettingsView />
          </VaultProvider>
        </LoginPolicyContext.Provider>
      ) : (
        <FakeDashboard />
      )}
      {screen === 'offer-off' ? <OfferOffDriver /> : null}
    </AppLockProvider>
  );
}

/** Types a synthetic password into the lock screen, so it shows the "Turn off" offer. */
function OfferOffDriver() {
  React.useEffect(() => {
    const id = setTimeout(() => {
      const input = document.getElementById('app-lock-password') as HTMLInputElement | null;
      if (!input) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'synthetic');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      setTimeout(() => (input.form?.querySelector('button[type="submit"]') as HTMLButtonElement | null)?.click(), 50);
    }, 300);
    return () => clearTimeout(id);
  }, []);
  return null;
}

export default function AppLockPreviewPage() {
  return (
    <React.Suspense fallback={null}>
      <AppLockPreview />
    </React.Suspense>
  );
}
