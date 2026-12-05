"use client";

import * as React from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { LoginPolicyContext } from '@/components/settings/login-policy-context';
import { appPolicyStore } from '@/lib/refresh-ui/app-policy-store';
import { loginPolicySourceOver } from '@/lib/refresh-ui/login-policy-source';

/**
 * Gives Settings the refresh engine's per-login policy (the cap after a
 * security prompt), read from the same store the engine writes
 * (appPolicyStore over the bank_logins caps, also used by
 * productionRefreshDeps). Settings only shows the cap and asks for a raise;
 * the engine and the database enforce both.
 */
export function RefreshPolicyProvider({ client, children }: { client: SupabaseClient; children: React.ReactNode }) {
  const source = React.useMemo(() => loginPolicySourceOver(appPolicyStore(client)), [client]);
  return <LoginPolicyContext.Provider value={source}>{children}</LoginPolicyContext.Provider>;
}
