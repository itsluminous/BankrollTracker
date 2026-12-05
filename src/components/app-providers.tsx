"use client";

import * as React from 'react';
import { usePathname } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/hooks/use-auth';
import { VaultProvider } from '@/components/vault/vault-provider';
import { RefreshPolicyProvider } from '@/components/refresh-policy-provider';

/** Dev-only preview routes (src/app/dev, *.dev.tsx) mount their own fake client. */
export const DEV_PREVIEW_PREFIX = '/dev/';

/**
 * One vault for the whole app, keyed to the signed-in user, so it stays
 * unlocked across routes. Signing out or switching user locks it. The refresh
 * dialog does not read it yet: production has no refresh platform, and its
 * deps use lockedVault until the platform task wires a credential resolver.
 * RefreshPolicyProvider gives Settings the refresh engine's login cap.
 */
function RealProviders({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  return (
    <VaultProvider client={supabase} userId={user?.id ?? null}>
      <RefreshPolicyProvider client={supabase}>{children}</RefreshPolicyProvider>
    </VaultProvider>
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
