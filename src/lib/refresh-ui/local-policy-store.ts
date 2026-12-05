import { COOL_OFF_MS, systemClock, validatePolicy, type Clock, type LoginMode, type LoginPolicy } from '@/lib/refresh';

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

const RANK: Record<LoginMode, number> = { user_types: 0, autofill: 1, auto: 2 };
const capRank = (cap: LoginMode | null) => (cap === null ? 3 : RANK[cap]);
const later = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));

/** The stricter of two policies for one login: the lower cap, the later cool-off end, the later prompt. */
export function stricterPolicy(a: LoginPolicy | null, b: LoginPolicy | null): LoginPolicy | null {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  return {
    bankLoginId: a.bankLoginId,
    modeCap: capRank(a.modeCap) <= capRank(b.modeCap) ? a.modeCap : b.modeCap,
    raiseBlockedUntil: later(a.raiseBlockedUntil, b.raiseBlockedUntil),
    lastSecurityPromptAt: later(a.lastSecurityPromptAt, b.lastSecurityPromptAt),
  };
}

export function samePolicy(a: LoginPolicy | null, b: LoginPolicy | null): boolean {
  if (!a || !b) return a === b;
  return (
    a.bankLoginId === b.bankLoginId &&
    a.modeCap === b.modeCap &&
    a.raiseBlockedUntil === b.raiseBlockedUntil &&
    a.lastSecurityPromptAt === b.lastSecurityPromptAt
  );
}

/** What a login reads as when its policy cannot be vouched for: typing only, raise blocked for a full cool-off. */
export function closedPolicy(bankLoginId: string, since: number): LoginPolicy {
  return { bankLoginId, modeCap: 'user_types', raiseBlockedUntil: since + COOL_OFF_MS, lastSecurityPromptAt: null };
}

interface CacheState {
  policies: Record<string, LoginPolicy>;
  /** When the cache was found unreadable; until a login is released, it reads closed from then. */
  closedSince: number | null;
  /** Logins raised on purpose (through the engine's rule) since closedSince. */
  released: string[];
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Per-login policies kept on this device. Used on its own it is the whole
 * policy store; under DbPolicyStore it is the fallback cache that holds caps
 * the database has not confirmed yet.
 *
 * Fails closed for EVERY login when the stored data cannot be read or does
 * not validate (or storage is unavailable): from the moment that is first
 * found, each login reads as capped at user_types with raising blocked for a
 * full cool-off, until a raise for that login passes the engine's rule. That
 * moment is written back, so the cool-off does not roll forward on every read,
 * and a later write keeps it, so a cap written over a bad blob no longer
 * leaves the other logins uncapped (review R2-F3).
 */
export class LocalPolicyStore implements PolicyStore {
  private readonly memory: CacheState = { policies: {}, closedSince: null, released: [] };

  constructor(
    private readonly storage: KeyValueStorage | null,
    private readonly clock: Clock = systemClock,
  ) {}

  async getLoginPolicy(bankLoginId: string): Promise<LoginPolicy | null> {
    const state = this.load();
    const entry = this.memory.policies[bankLoginId] ?? state.policies[bankLoginId] ?? null;
    const closed =
      state.closedSince !== null && !state.released.includes(bankLoginId) ? closedPolicy(bankLoginId, state.closedSince) : null;
    return stricterPolicy(entry, closed);
  }

  async setLoginPolicy(policy: LoginPolicy): Promise<void> {
    validatePolicy(policy);
    this.memory.policies[policy.bankLoginId] = { ...policy };
    // A cap lifted on purpose has passed raiseLoginModeCap against the closed view.
    if (policy.modeCap === null && !this.memory.released.includes(policy.bankLoginId)) {
      this.memory.released.push(policy.bankLoginId);
    }
    const state = this.load();
    if (!this.storage) throw new Error('Device storage is unavailable');
    state.policies[policy.bankLoginId] = { ...policy };
    this.save(state);
  }

  /** The cached entry for a login (not the closed default), if any. */
  pendingFor(bankLoginId: string): LoginPolicy | null {
    const entry = this.memory.policies[bankLoginId] ?? this.load().policies[bankLoginId];
    return entry ? { ...entry } : null;
  }

  /** Drop a login's cached entry once the database holds it. The closed state, if any, stays. */
  forget(bankLoginId: string): void {
    delete this.memory.policies[bankLoginId];
    const state = this.load();
    if (!(bankLoginId in state.policies)) return;
    delete state.policies[bankLoginId];
    try {
      this.save(state);
    } catch {
      // Kept on the device; the next read re-checks it against the database.
    }
  }

  /** Stored state merged with this instance's memory; an unreadable store becomes the closed state. */
  private load(): CacheState {
    const read = this.read();
    if (read === 'unreadable') {
      if (this.memory.closedSince === null) {
        this.memory.closedSince = this.clock.now();
        try {
          this.save({ policies: { ...this.memory.policies }, closedSince: this.memory.closedSince, released: [...this.memory.released] });
        } catch {
          // Remembered for this session.
        }
      }
      return { policies: { ...this.memory.policies }, closedSince: this.memory.closedSince, released: [...this.memory.released] };
    }
    const closedSince =
      read.closedSince === null ? this.memory.closedSince : this.memory.closedSince === null ? read.closedSince : Math.min(read.closedSince, this.memory.closedSince);
    const released = closedSince === null ? [] : [...new Set([...read.released, ...this.memory.released])];
    return { policies: read.policies, closedSince, released };
  }

  private save(state: CacheState): void {
    if (!this.storage) throw new Error('Device storage is unavailable');
    this.storage.setItem(
      POLICY_STORAGE_KEY,
      JSON.stringify({ v: 2, policies: state.policies, closedSince: state.closedSince, released: state.closedSince === null ? [] : state.released }),
    );
  }

  private read(): CacheState | 'unreadable' {
    if (!this.storage) return 'unreadable';
    let raw: string | null;
    try {
      raw = this.storage.getItem(POLICY_STORAGE_KEY);
    } catch {
      return 'unreadable';
    }
    if (raw === null) return { policies: {}, closedSince: null, released: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return 'unreadable';
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return 'unreadable';
    const obj = parsed as Record<string, unknown>;
    // Version 1 (the device-only store) was a plain map of login id to policy.
    const v2 = obj.v === 2;
    const policies = v2 ? obj.policies : obj;
    const closedSince = v2 ? obj.closedSince : null;
    const released = v2 ? obj.released : [];
    if (typeof policies !== 'object' || policies === null || Array.isArray(policies)) return 'unreadable';
    if (closedSince !== null && !(typeof closedSince === 'number' && Number.isFinite(closedSince) && closedSince >= 0)) return 'unreadable';
    if (!Array.isArray(released) || !released.every((id) => typeof id === 'string' && ID_RE.test(id))) return 'unreadable';
    if (v2 && Object.keys(obj).some((k) => !['v', 'policies', 'closedSince', 'released'].includes(k))) return 'unreadable';
    const out: Record<string, LoginPolicy> = {};
    for (const [id, entry] of Object.entries(policies as Record<string, unknown>)) {
      try {
        validatePolicy(entry);
      } catch {
        return 'unreadable';
      }
      if ((entry as LoginPolicy).bankLoginId !== id) return 'unreadable';
      out[id] = { ...(entry as LoginPolicy) };
    }
    return { policies: out, closedSince: closedSince as number | null, released: released as string[] };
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
