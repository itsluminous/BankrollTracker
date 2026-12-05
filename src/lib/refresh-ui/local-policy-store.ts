import { COOL_OFF_MS, systemClock, validatePolicy, type Clock, type LoginMode, type LoginPolicy } from '@/lib/refresh';
import {
  closedAttempts,
  copyAttempts,
  isAttemptsRecord,
  sameAttempts,
  splitPolicy,
  withAttempts,
  type LoginAttemptsRecord,
} from './login-attempts';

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
  /**
   * Each login's refused-password record (LoginPolicy.loginAttempts). Kept only
   * here: bank_logins has no column for it. Only what storage read back counts;
   * a login with no record since closedSince reads as tries used up.
   */
  attempts: Record<string, LoginAttemptsRecord>;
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
 *
 * The same holds for each login's refused-password record (loginAttempts):
 * from that moment every login reads as having used up its tries until a
 * record is written for it, and a record counts only once storage reads it
 * back, so a write the device did not keep fails instead of being lost.
 */
export class LocalPolicyStore implements PolicyStore {
  private readonly memory: Omit<CacheState, 'attempts'> = { policies: {}, closedSince: null, released: [] };

  constructor(
    private readonly storage: KeyValueStorage | null,
    private readonly clock: Clock = systemClock,
  ) {}

  async getLoginPolicy(bankLoginId: string): Promise<LoginPolicy | null> {
    return withAttempts(this.capsFor(bankLoginId), bankLoginId, this.attemptsFor(bankLoginId));
  }

  /** The cap part of a login's policy (only the four cap fields), failing closed as described above. */
  capsFor(bankLoginId: string): LoginPolicy | null {
    const state = this.load();
    const entry = this.memory.policies[bankLoginId] ?? state.policies[bankLoginId] ?? null;
    const closed =
      state.closedSince !== null && !state.released.includes(bankLoginId) ? closedPolicy(bankLoginId, state.closedSince) : null;
    const p = stricterPolicy(entry, closed);
    return p && { bankLoginId: p.bankLoginId, modeCap: p.modeCap, raiseBlockedUntil: p.raiseBlockedUntil, lastSecurityPromptAt: p.lastSecurityPromptAt };
  }

  /** A login's refused-password record as storage holds it; tries used up when that cannot be vouched for. */
  attemptsFor(bankLoginId: string): LoginAttemptsRecord | undefined {
    const state = this.load();
    if (this.read() === 'unreadable') return closedAttempts();
    const own = state.attempts[bankLoginId];
    if (own) return copyAttempts(own);
    return state.closedSince !== null ? closedAttempts() : undefined;
  }

  /**
   * Store a login's refused-password record; throws unless storage reads it back. Writing the
   * record the login already reads as (for example the closed one, spread back by a caller) is a
   * no-op, so it never fails on a device that cannot keep records.
   */
  setAttempts(bankLoginId: string, attempts: LoginAttemptsRecord): void {
    if (!isAttemptsRecord(attempts)) throw new Error('login policy.loginAttempts is not a valid record');
    const now = this.attemptsFor(bankLoginId);
    if (now && sameAttempts(now, attempts)) return;
    if (!this.storage) throw new Error('Device storage is unavailable');
    const state = this.load();
    state.attempts[bankLoginId] = copyAttempts(attempts);
    this.save(state);
    const back = this.read();
    const kept = back === 'unreadable' ? undefined : back.attempts[bankLoginId];
    if (!kept || !sameAttempts(kept, attempts)) throw new Error('Device storage did not keep the login attempts record');
  }

  async setLoginPolicy(policy: LoginPolicy): Promise<void> {
    const { caps, attempts } = splitPolicy(policy);
    validatePolicy(caps);
    // The record first; if the device did not keep it, the caps are still written, then the call fails.
    let notKept: unknown = null;
    if (attempts) {
      try {
        this.setAttempts(caps.bankLoginId, attempts);
      } catch (e) {
        notKept = e;
      }
    }
    await this.setCaps(caps);
    if (notKept) throw notKept;
  }

  private async setCaps(policy: LoginPolicy): Promise<void> {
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
          this.save({ policies: { ...this.memory.policies }, closedSince: this.memory.closedSince, released: [...this.memory.released], attempts: {} });
        } catch {
          // Remembered for this session.
        }
      }
      return { policies: { ...this.memory.policies }, closedSince: this.memory.closedSince, released: [...this.memory.released], attempts: {} };
    }
    const closedSince =
      read.closedSince === null ? this.memory.closedSince : this.memory.closedSince === null ? read.closedSince : Math.min(read.closedSince, this.memory.closedSince);
    const released = closedSince === null ? [] : [...new Set([...read.released, ...this.memory.released])];
    return { policies: read.policies, closedSince, released, attempts: read.attempts };
  }

  private save(state: CacheState): void {
    if (!this.storage) throw new Error('Device storage is unavailable');
    this.storage.setItem(
      POLICY_STORAGE_KEY,
      JSON.stringify({
        v: 2,
        policies: state.policies,
        closedSince: state.closedSince,
        released: state.closedSince === null ? [] : state.released,
        ...(Object.keys(state.attempts).length ? { attempts: state.attempts } : {}),
      }),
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
    if (raw === null) return { policies: {}, closedSince: null, released: [], attempts: {} };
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
    const attempts = v2 && 'attempts' in obj ? obj.attempts : {};
    if (typeof policies !== 'object' || policies === null || Array.isArray(policies)) return 'unreadable';
    if (closedSince !== null && !(typeof closedSince === 'number' && Number.isFinite(closedSince) && closedSince >= 0)) return 'unreadable';
    if (!Array.isArray(released) || !released.every((id) => typeof id === 'string' && ID_RE.test(id))) return 'unreadable';
    if (v2 && Object.keys(obj).some((k) => !['v', 'policies', 'closedSince', 'released', 'attempts'].includes(k))) return 'unreadable';
    if (typeof attempts !== 'object' || attempts === null || Array.isArray(attempts)) return 'unreadable';
    const outAttempts: Record<string, LoginAttemptsRecord> = {};
    for (const [id, entry] of Object.entries(attempts as Record<string, unknown>)) {
      if (!ID_RE.test(id) || !isAttemptsRecord(entry)) return 'unreadable';
      outAttempts[id] = copyAttempts(entry);
    }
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
    return { policies: out, closedSince: closedSince as number | null, released: released as string[], attempts: outAttempts };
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
