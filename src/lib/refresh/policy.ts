import type { LoginMode } from './types';
import type { LoginPolicy, RefreshStore } from './storage';

export const COOL_OFF_MS = 7 * 24 * 60 * 60 * 1000;

const RANK: Record<LoginMode, number> = { user_types: 0, autofill: 1, auto: 2 };

export function minMode(...modes: Array<LoginMode | null | undefined>): LoginMode {
  let best: LoginMode = 'auto';
  for (const m of modes) if (m && RANK[m] < RANK[best]) best = m;
  return best;
}

/** The mode the engine uses: the lowest of what Settings asks, what the bank's adapter allows, and any stored cap. */
export function effectiveLoginMode(requested: LoginMode, adapterMax: LoginMode, policy: LoginPolicy | null): LoginMode {
  return minMode(requested, adapterMax, policy?.modeCap ?? null);
}

/** Called by the engine when a bank shows its security prompt: cap at user_types and block raising for 7 days. */
export function capAfterSecurityPrompt(bankLoginId: string, now: number, coolOffMs = COOL_OFF_MS): LoginPolicy {
  return {
    bankLoginId,
    modeCap: 'user_types',
    raiseBlockedUntil: now + coolOffMs,
    lastSecurityPromptAt: now,
  };
}

export type RaiseResult = { ok: true } | { ok: false; reason: 'cool_off'; until: number };

/**
 * Settings calls this when the user raises a login's mode. Inside the cool-off
 * it refuses; afterwards it lifts the cap (the adapter's max still applies).
 */
export async function raiseLoginModeCap(
  store: Pick<RefreshStore, 'getLoginPolicy' | 'setLoginPolicy'>,
  bankLoginId: string,
  now: number,
): Promise<RaiseResult> {
  const policy = await store.getLoginPolicy(bankLoginId);
  if (!policy || policy.modeCap === null) return { ok: true };
  if (policy.raiseBlockedUntil !== null && now < policy.raiseBlockedUntil) {
    return { ok: false, reason: 'cool_off', until: policy.raiseBlockedUntil };
  }
  await store.setLoginPolicy({ ...policy, modeCap: null, raiseBlockedUntil: null });
  return { ok: true };
}
