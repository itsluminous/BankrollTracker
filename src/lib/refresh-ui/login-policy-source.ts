import { raiseLoginModeCap, systemClock, type Clock, type RefreshStore } from '@/lib/refresh';
import type { LoginPolicySource } from '@/lib/settings/login-mode';

/** The part of the engine's RefreshStore that holds per-login policies. */
export type PolicyStoreLike = Pick<RefreshStore, 'getLoginPolicy' | 'setLoginPolicy'>;

/**
 * Settings' view of the refresh engine's per-login policy (the cap after a
 * bank's security prompt). Reads come straight from the engine's store; a
 * raise goes through the engine's own raiseLoginModeCap, so the cool-off is
 * enforced by the engine's rule, not by Settings.
 */
export function loginPolicySourceOver(store: PolicyStoreLike, clock: Clock = systemClock): LoginPolicySource {
  return {
    async get(bankLoginId) {
      const p = await store.getLoginPolicy(bankLoginId);
      return p
        ? {
            bankLoginId: p.bankLoginId,
            modeCap: p.modeCap,
            raiseBlockedUntil: p.raiseBlockedUntil,
            lastSecurityPromptAt: p.lastSecurityPromptAt,
          }
        : null;
    },
    raise(bankLoginId) {
      return raiseLoginModeCap(store, bankLoginId, clock.now());
    },
  };
}
