import type { Bank, LoginMode } from '@/lib/db/bank-refresh-types';

/** Low to high: how much of the bank login the app does on its own. */
export const LOGIN_MODE_ORDER: readonly LoginMode[] = ['user_types', 'autofill', 'auto'];

/**
 * The modes Settings offers per bank. The HDFC adapter refuses 'auto', so HDFC
 * offers only typing and autofill. PNB may use all three.
 */
export const LOGIN_MODES_BY_BANK: Record<Bank, readonly LoginMode[]> = {
  HDFC: ['user_types', 'autofill'],
  PNB: ['user_types', 'autofill', 'auto'],
};

const rank = (m: LoginMode) => LOGIN_MODE_ORDER.indexOf(m);

/** The lower of two modes; null means "no limit". */
export function lowerMode(a: LoginMode, b: LoginMode | null): LoginMode {
  return b !== null && rank(b) < rank(a) ? b : a;
}

/**
 * The modes offered for a bank. A bank this build does not know (a row written
 * by a newer build) gets typing only rather than crashing the card.
 */
export function offeredModes(bank: Bank): readonly LoginMode[] {
  return LOGIN_MODES_BY_BANK[bank] ?? ['user_types'];
}

/** The stored mode, clamped to what Settings offers for this bank. */
export function offeredMode(bank: Bank, stored: LoginMode): LoginMode {
  const offered = offeredModes(bank);
  return lowerMode(stored, offered[offered.length - 1]);
}

/**
 * The login_mode to write when a login moves to `bank`, or undefined when the
 * stored mode is still allowed there. Moving a PNB login saved as 'auto' to
 * HDFC must not leave 'auto' on an HDFC row.
 */
export function modeForBank(bank: Bank, stored: LoginMode): LoginMode | undefined {
  const allowed = offeredMode(bank, stored);
  return allowed === stored ? undefined : allowed;
}

/**
 * Settings' view of the refresh engine's per-login policy (LoginPolicy in
 * src/lib/refresh/storage.ts, raiseLoginModeCap in src/lib/refresh/policy.ts).
 * After a bank's security prompt the engine caps a login at 'user_types' and
 * blocks raising it for a cool-off; the cap lives on the login's bank_logins
 * row. RefreshPolicyProvider (in AppProviders) supplies
 * loginPolicySourceOver(appPolicyStore(client)), a pass-through over the
 * store the engine writes. Without a provider, Settings shows no cap.
 *
 * Settings is not the enforcement point. login_mode is the user's preference;
 * the engine runs min(login_mode, adapter maximum, modeCap) and refuses a
 * raise inside the cool-off itself (effectiveLoginMode in engine.ts and
 * raiseLoginModeCap); the database refuses a raise inside the cool-off for
 * every client. A stale row, or a Settings view that could not read the
 * policy, must not change what runs.
 */
export interface LoginPolicyView {
  bankLoginId: string;
  /** Highest mode the engine may use, or null for no cap. */
  modeCap: LoginMode | null;
  /** Until this time (ms since epoch) the cap must not be raised. */
  raiseBlockedUntil: number | null;
  /** When the bank last showed a security prompt (ms since epoch). */
  lastSecurityPromptAt: number | null;
}

export type RaiseResult = { ok: true } | { ok: false; reason: 'cool_off'; until: number };

export interface LoginPolicySource {
  get(bankLoginId: string): Promise<LoginPolicyView | null>;
  /** Lift the cap on purpose; refused inside the cool-off. */
  raise(bankLoginId: string): Promise<RaiseResult>;
}
