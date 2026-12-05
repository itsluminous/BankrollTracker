"use client";

import * as React from 'react';
import { LoginPolicyContext } from '@/components/settings/login-policy-context';
import { appPolicyStore } from '@/lib/refresh-ui/app-policy-store';
import { loginPolicySourceOver } from '@/lib/refresh-ui/login-policy-source';

/**
 * Gives Settings the refresh engine's per-login policy (the cap after a
 * security prompt), read from the same store the engine writes
 * (appPolicyStore, also used by productionRefreshDeps). Settings only shows
 * the cap and asks for a raise; the engine enforces both.
 */
export function RefreshPolicyProvider({ children }: { children: React.ReactNode }) {
  const source = React.useMemo(() => loginPolicySourceOver(appPolicyStore()), []);
  return <LoginPolicyContext.Provider value={source}>{children}</LoginPolicyContext.Provider>;
}
