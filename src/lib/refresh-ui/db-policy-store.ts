import type { SupabaseClient } from '@supabase/supabase-js';
import { getBankLoginPolicy, LoginCapCoolOffError, setBankLoginPolicy } from '@/lib/db/bank-refresh-repo';
import type { BankLoginPolicy } from '@/lib/db/bank-refresh-types';
import { systemClock, validatePolicy, type Clock, type LoginPolicy } from '@/lib/refresh';
import { closedPolicy, samePolicy, stricterPolicy, type LocalPolicyStore, type PolicyStore } from './local-policy-store';

function toMs(iso: string | null): number | null {
  if (iso === null) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

const toIso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

export function fromDbPolicy(row: BankLoginPolicy): LoginPolicy | null {
  const policy: LoginPolicy = {
    bankLoginId: row.bankLoginId,
    modeCap: row.modeCap,
    raiseBlockedUntil: toMs(row.blockedUntil),
    lastSecurityPromptAt: row.reason === 'security_prompt' ? toMs(row.setAt) : null,
  };
  return policy.modeCap === null && policy.raiseBlockedUntil === null && policy.lastSecurityPromptAt === null ? null : policy;
}

export function toDbPolicy(p: LoginPolicy): Omit<BankLoginPolicy, 'bankLoginId'> {
  return {
    modeCap: p.modeCap,
    reason: p.lastSecurityPromptAt === null ? null : 'security_prompt',
    setAt: toIso(p.lastSecurityPromptAt),
    blockedUntil: toIso(p.raiseBlockedUntil),
  };
}

/**
 * The engine's per-login policy, stored on the login's bank_logins row, so it
 * follows the user to every device and survives clearing app data. The
 * database lets anyone lower a cap and refuses a raise inside the cool-off.
 *
 * The device cache (LocalPolicyStore) is only a fallback, and it fails closed:
 * - a lowered cap goes to the cache first, then to the database, and stays in
 *   the cache until the database holds it (a later read writes it again);
 * - a read takes the stricter of the database row and the cache;
 * - when the database cannot be read, every login reads as capped at
 *   user_types with the raise blocked for a full cool-off;
 * - when the cache itself is unreadable, every login reads closed from the
 *   moment that was found until it is raised on purpose (LocalPolicyStore).
 *
 * A cap is lifted only by writing modeCap null, as raiseLoginModeCap does. That
 * write goes to the database first and is refused (LoginCapCoolOffError) while
 * the stricter view still blocks it.
 */
export class DbPolicyStore implements PolicyStore {
  constructor(
    private readonly client: SupabaseClient,
    private readonly cache: LocalPolicyStore,
    private readonly clock: Clock = systemClock,
  ) {}

  async getLoginPolicy(bankLoginId: string): Promise<LoginPolicy | null> {
    const local = await this.cache.getLoginPolicy(bankLoginId);
    let db: LoginPolicy | null;
    try {
      const row = await getBankLoginPolicy(this.client, bankLoginId);
      db = row ? fromDbPolicy(row) : null;
    } catch {
      return stricterPolicy(local, closedPolicy(bankLoginId, this.clock.now()));
    }
    await this.flush(bankLoginId, db);
    return stricterPolicy(db, local);
  }

  async setLoginPolicy(policy: LoginPolicy): Promise<void> {
    validatePolicy(policy);
    if (policy.modeCap === null) {
      await this.raise(policy);
      return;
    }
    try {
      await this.cache.setLoginPolicy(policy);
    } catch {
      // Device storage failed; the cache still holds it for this session.
    }
    const row = await getBankLoginPolicy(this.client, policy.bankLoginId);
    const want = stricterPolicy(row ? fromDbPolicy(row) : null, policy) as LoginPolicy;
    await setBankLoginPolicy(this.client, policy.bankLoginId, toDbPolicy(want));
    this.cache.forget(policy.bankLoginId);
  }

  private async raise(policy: LoginPolicy): Promise<void> {
    // Read the database directly: an unreachable database is a failed save, not a cool-off.
    const row = await getBankLoginPolicy(this.client, policy.bankLoginId);
    const db = row ? fromDbPolicy(row) : null;
    await this.flush(policy.bankLoginId, db);
    const current = stricterPolicy(db, await this.cache.getLoginPolicy(policy.bankLoginId));
    if (current?.raiseBlockedUntil != null && this.clock.now() < current.raiseBlockedUntil) {
      throw new LoginCapCoolOffError();
    }
    await setBankLoginPolicy(this.client, policy.bankLoginId, toDbPolicy(policy));
    try {
      await this.cache.setLoginPolicy(policy);
    } catch {
      // The database holds it; the cache remembers the release for this session.
    }
  }

  /** Write a cached cap the database does not hold yet; drop it once it does. */
  private async flush(bankLoginId: string, db: LoginPolicy | null): Promise<void> {
    const pending = this.cache.pendingFor(bankLoginId);
    if (!pending) return;
    const want = stricterPolicy(db, pending);
    // Nothing to write when the database already holds it, or when it caps nothing.
    if (samePolicy(want, db) || (want!.modeCap === null && want!.raiseBlockedUntil === null)) {
      this.cache.forget(bankLoginId);
      return;
    }
    try {
      await setBankLoginPolicy(this.client, bankLoginId, toDbPolicy(want as LoginPolicy));
      this.cache.forget(bankLoginId);
    } catch {
      // Stays in the cache; the read still applies it.
    }
  }
}
