import { LoginCapCoolOffError } from '@/lib/db/bank-refresh-repo';
import { raiseLoginModeCap, systemClock, type Clock, type RefreshStore } from '@/lib/refresh';
import type { LoginPolicySource } from '@/lib/settings/login-mode';

/** The part of the engine's RefreshStore that holds per-login policies. */
export type PolicyStoreLike = Pick<RefreshStore, 'getLoginPolicy' | 'setLoginPolicy'>;

/**
 * Settings' view of the refresh engine's per-login policy (the cap after a
 * bank's security prompt), stored on the login's bank_logins row. Reads come
 * straight from the engine's store; a raise goes through the engine's own
 * raiseLoginModeCap, so the cool-off is enforced by the engine's rule, and the
 * database enforces it again for every client. A raise the database (or the
 * store's stricter device view) refuses reads as a cool-off, with its end.
 */
export function loginPolicySourceOver(store: PolicyStoreLike, clock: Clock = systemClock): LoginPolicySource {
  const get = async (bankLoginId: string) => {
    const p = await store.getLoginPolicy(bankLoginId);
    return p
      ? {
          bankLoginId: p.bankLoginId,
          modeCap: p.modeCap,
          raiseBlockedUntil: p.raiseBlockedUntil,
          lastSecurityPromptAt: p.lastSecurityPromptAt,
        }
      : null;
  };
  return {
    get,
    async raise(bankLoginId) {
      try {
        return await raiseLoginModeCap(store, bankLoginId, clock.now());
      } catch (e) {
        if (!(e instanceof LoginCapCoolOffError)) throw e;
        const p = await get(bankLoginId);
        return { ok: false, reason: 'cool_off', until: p?.raiseBlockedUntil ?? clock.now() };
      }
    },
  };
}
