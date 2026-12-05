import { COOL_OFF_MS, MAX_REFUSED_SUBMITS, systemClock, validatePolicy, type Clock, type LoginPolicy } from '@/lib/refresh';

/** The part of the Web Storage API this store uses; injectable for tests. */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const POLICY_STORAGE_KEY = 'bankroll.refresh.loginPolicy.v1';

/** Where the engine keeps per-login automation limits (the 7-day cap after a security prompt). */
export interface PolicyStore {
  getLoginPolicy(bankLoginId: string): Promise<LoginPolicy | null>;
  setLoginPolicy(policy: LoginPolicy): Promise<void>;
}

/**
 * Keeps login policies on this device only (Project Agent answer 1=a: no
 * schema change). Clearing app data or moving to a new phone drops them.
 *
 * Fails closed: when the stored data cannot be read or does not validate, every
 * login is treated as capped at user_types with raising blocked for the full
 * cool-off, so a corrupt entry can never unlock automation.
 */
export class LocalPolicyStore implements PolicyStore {
  private readonly memory = new Map<string, LoginPolicy>();

  constructor(
    private readonly storage: KeyValueStorage | null,
    private readonly clock: Clock = systemClock,
  ) {}

  async getLoginPolicy(bankLoginId: string): Promise<LoginPolicy | null> {
    const remembered = this.memory.get(bankLoginId);
    if (remembered) return { ...remembered };
    const all = this.readAll();
    if (all === 'unreadable') return this.closed(bankLoginId);
    const entry = all[bankLoginId];
    if (entry === undefined) return null;
    try {
      validatePolicy(entry);
    } catch {
      return this.closed(bankLoginId);
    }
    if ((entry as LoginPolicy).bankLoginId !== bankLoginId) return this.closed(bankLoginId);
    return { ...(entry as LoginPolicy) };
  }

  async setLoginPolicy(policy: LoginPolicy): Promise<void> {
    validatePolicy(policy);
    if (!this.storage) {
      // No storage at all: remembered for this session (a cap still applies), and the caller is told.
      // The password-submit record stays fail-closed: nothing kept only in memory may loosen it.
      this.memory.set(policy.bankLoginId, { ...policy, loginAttempts: this.closed(policy.bankLoginId).loginAttempts });
      throw new Error('Device storage is unavailable');
    }
    const read = this.readAll();
    // Never replace unreadable data: writing one login would drop every other login's fail-closed
    // policy. Nothing is remembered either, so a failed write cannot loosen the fail-closed answer.
    if (read === 'unreadable') throw new Error('Device policy storage is unreadable');
    const all = read;
    all[policy.bankLoginId] = { ...policy };
    this.storage.setItem(POLICY_STORAGE_KEY, JSON.stringify(all));
    this.memory.set(policy.bankLoginId, { ...policy });
  }

  private readAll(): Record<string, unknown> | 'unreadable' {
    if (!this.storage) return 'unreadable';
    let raw: string | null;
    try {
      raw = this.storage.getItem(POLICY_STORAGE_KEY);
    } catch {
      return 'unreadable';
    }
    if (raw === null) return {};
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return 'unreadable';
      return { ...(parsed as Record<string, unknown>) };
    } catch {
      return 'unreadable';
    }
  }

  private closed(bankLoginId: string): LoginPolicy {
    return {
      bankLoginId,
      modeCap: 'user_types',
      raiseBlockedUntil: this.clock.now() + COOL_OFF_MS,
      lastSecurityPromptAt: null,
      // Password submits unknown: a bank with an attempt-lock limit is not logged in to (attempts.ts).
      loginAttempts: { refusedSubmits: MAX_REFUSED_SUBMITS, stepIds: [], settledStepId: null, refusedWith: null },
    };
  }
}

/** window.localStorage when it exists and works, else null. */
export function browserStorage(): KeyValueStorage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}
