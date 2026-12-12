"use client";

import * as React from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { supabase, verifyAccountPassword } from '@/lib/supabase';
import { useAuth } from '@/hooks/use-auth';
import { VaultProvider } from '@/components/vault/vault-provider';
import { AppLockProvider } from '@/components/app-lock/app-lock-provider';
import { RefreshPolicyProvider } from '@/components/refresh-policy-provider';
import { AppLinkListener } from '@/components/app-link-listener';
import { bindLogsToUser, clearDeviceLogs } from '@/lib/diagnostics/store';

function deviceStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Dev-only preview routes (src/app/dev, *.dev.tsx) mount their own fake client. */
export const DEV_PREVIEW_PREFIX = '/dev/';

/**
 * One vault for the whole app, keyed to the signed-in user, so it stays
 * unlocked across routes. Signing out or switching user locks it. The refresh
 * deps ask it for the passphrase when a run fills a saved login, and decrypt
 * each field only when the bank page is filled (refresh-ui/vault-resolver).
 * RefreshPolicyProvider gives Settings the refresh engine's login cap.
 * AppLockProvider covers a signed-in app with the app lock (a signed-out
 * sign-in page is never locked); it sits around the vault and is separate
 * from it. AppLinkListener, inside the lock, applies a link the Android app was
 * opened with only once the lock is open.
 */
function RealProviders({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const email = user?.email ?? null;
  // From the lock screen: this device's session only. A failed sign-out (offline) throws, so the
  // lock screen says so instead of leaving for a sign-in page that would still be signed in.
  const signOut = React.useCallback(async () => {
    const { error } = await supabase.auth.signOut({ scope: 'local' });
    if (error) throw error;
    clearDeviceLogs();
    router.push('/auth/login');
  }, [router]);
  const userId = user?.id ?? null;
  // Refresh logs on this device belong to the signed-in user: removed when another user signs in,
  // and when this app signs out (here and in the header menu). A null user alone removes nothing:
  // an expired session read offline reports one too, and the logs of a failed refresh must survive.
  React.useEffect(() => {
    if (userId === null) return;
    const storage = deviceStorage();
    if (storage) bindLogsToUser(storage, userId);
  }, [userId]);
  const verifyPassword = React.useCallback(
    async (password: string) => (email ? verifyAccountPassword(email, password) : false),
    [email],
  );
  return (
    <AppLockProvider userId={user?.id ?? null} authLoading={loading} onSignOut={signOut} verifyPassword={verifyPassword}>
      <AppLinkListener signedIn={!loading && user !== null} />
      <VaultProvider client={supabase} userId={user?.id ?? null}>
        <RefreshPolicyProvider client={supabase}>{children}</RefreshPolicyProvider>
      </VaultProvider>
    </AppLockProvider>
  );
}

export function AppProviders({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '';
  // The preview routes exist only under `next dev` (see next.config.ts), and
  // must never run the real auth hook.
  if (process.env.NODE_ENV === 'development' && pathname.startsWith(DEV_PREVIEW_PREFIX)) {
    return <>{children}</>;
  }
  return <RealProviders>{children}</RealProviders>;
}
