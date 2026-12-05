"use client";

import * as React from 'react';
import type { LoginPolicySource } from '@/lib/settings/login-mode';

/**
 * Where Settings reads the refresh engine's per-login cap. The app provides
 * it with RefreshPolicyProvider (components/refresh-policy-provider.tsx);
 * with no provider (null) Settings shows no cap. Kept apart from the Settings
 * UI so the root layout's provider does not pull that UI into every route.
 */
export const LoginPolicyContext = React.createContext<LoginPolicySource | null>(null);
