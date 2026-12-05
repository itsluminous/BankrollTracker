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
 * Seam for the refresh engine's per-login policy (src/lib/refresh on branch
 * pnb-adapter: LoginPolicy in storage.ts, raiseLoginModeCap in policy.ts).
 * After a bank's security prompt the engine caps a login at 'user_types' and
 * blocks raising it for a cool-off. That store is not on this branch yet;
 * once the branches are combined, AppProviders passes an adapter over
 * RefreshStore here. Without one, Settings shows no cap.
 * The shapes match pnb-adapter's so the adapter is a thin pass-through.
 *
 * Settings is not the enforcement point. login_mode is the user's preference;
 * the engine must run min(login_mode, adapter maximum, modeCap) and must
 * refuse a raise inside the cool-off itself (pnb-adapter: effectiveLoginMode
 * in engine.ts and raiseLoginModeCap). A stale or hand-edited row, or a
 * Settings view that could not read the policy, must not change what runs.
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
