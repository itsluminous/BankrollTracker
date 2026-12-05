import type { LoginPolicy } from '@/lib/refresh';

/**
 * A login's record of refused password submits, for banks that lock after a
 * few tries (the PNB attempt-lock work keeps it as LoginPolicy.loginAttempts).
 * Counts and step ids only, never a value. It has no bank_logins column: the
 * policy stores keep it on the device (LocalPolicyStore) and attach it to the
 * policy they return. Same shape and bounds as the engine's LoginAttempts.
 */
export interface LoginAttemptsRecord {
  refusedSubmits: number;
  stepIds: string[];
  settledStepId: string | null;
  refusedWith: 'login_rejected' | 'captcha_wrong' | 'locked' | null;
}

export type PolicyWithAttempts = LoginPolicy & { loginAttempts?: LoginAttemptsRecord };

/** Same bounds as the engine's MAX_REFUSED_SUBMITS and MAX_LEDGER_STEPS. */
export const ATTEMPTS_MAX_REFUSED = 1000;
export const ATTEMPTS_MAX_STEPS = 20;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const KEYS = ['refusedSubmits', 'stepIds', 'settledStepId', 'refusedWith'] as const;
const REFUSED_WITH = ['login_rejected', 'captcha_wrong', 'locked'];

/** What a login's record reads as when it cannot be vouched for: the tries are used up. */
export function closedAttempts(): LoginAttemptsRecord {
  return { refusedSubmits: ATTEMPTS_MAX_REFUSED, stepIds: [], settledStepId: null, refusedWith: null };
}

export function isAttemptsRecord(v: unknown): v is LoginAttemptsRecord {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).length !== KEYS.length || !KEYS.every((k) => k in o)) return false;
  const n = o.refusedSubmits;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > ATTEMPTS_MAX_REFUSED) return false;
  const ids = o.stepIds;
  if (!Array.isArray(ids) || ids.length > ATTEMPTS_MAX_STEPS || !ids.every((x) => typeof x === 'string' && ID_RE.test(x))) return false;
  if (o.settledStepId !== null && !(typeof o.settledStepId === 'string' && ID_RE.test(o.settledStepId))) return false;
  return o.refusedWith === null || (typeof o.refusedWith === 'string' && REFUSED_WITH.includes(o.refusedWith));
}

export function copyAttempts(a: LoginAttemptsRecord): LoginAttemptsRecord {
  return { refusedSubmits: a.refusedSubmits, stepIds: [...a.stepIds], settledStepId: a.settledStepId, refusedWith: a.refusedWith };
}

export function sameAttempts(a: LoginAttemptsRecord, b: LoginAttemptsRecord): boolean {
  return (
    a.refusedSubmits === b.refusedSubmits &&
    a.settledStepId === b.settledStepId &&
    a.refusedWith === b.refusedWith &&
    a.stepIds.length === b.stepIds.length &&
    a.stepIds.every((x, i) => x === b.stepIds[i])
  );
}

/**
 * The policy without its device-local record, and the record if the caller
 * gave one (a malformed one throws). The caps go to the database; the record
 * never does.
 */
export function splitPolicy(policy: LoginPolicy): { caps: LoginPolicy; attempts: LoginAttemptsRecord | undefined } {
  if (typeof policy !== 'object' || policy === null) return { caps: policy, attempts: undefined };
  const { loginAttempts, ...caps } = policy as PolicyWithAttempts;
  if (loginAttempts === undefined) return { caps: caps as LoginPolicy, attempts: undefined };
  if (!isAttemptsRecord(loginAttempts)) throw new Error('login policy.loginAttempts is not a valid record');
  return { caps: caps as LoginPolicy, attempts: copyAttempts(loginAttempts) };
}

/** A policy with the record attached; an absent policy becomes an uncapped one so the record is not lost. */
export function withAttempts(policy: LoginPolicy | null, bankLoginId: string, attempts: LoginAttemptsRecord | undefined): LoginPolicy | null {
  if (attempts === undefined) return policy;
  const caps = policy ?? { bankLoginId, modeCap: null, raiseBlockedUntil: null, lastSecurityPromptAt: null };
  return { ...caps, loginAttempts: copyAttempts(attempts) } as LoginPolicy;
}
