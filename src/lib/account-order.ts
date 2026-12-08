/**
 * The order a day's accounts are listed in. The database returns a day's
 * embedded accounts in no defined order, so without this two dates can list
 * the same accounts differently. The order:
 *
 * 1. Accounts linked to a bank login (bank_account_id), by the login's
 *    Settings order (bank_logins.sort_order, then created_at, then id, so
 *    equal sort_order values still order the same way every time), then by
 *    when the bank account was added (bank_accounts.created_at).
 * 2. Accounts typed by hand (or whose link is gone), after them.
 * 3. Within each, by bank name, holder and account number (trimmed, any
 *    case), then the row id, so the same data always gives the same order.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Account } from '@/lib/types';

interface LinkedPosition {
  /** The login's place in Settings order. */
  loginRank: number;
  /** When the bank account was added to its login (ISO text), '' if unknown. */
  addedAt: string;
}

/** bank_accounts.id -> where its accounts go. Empty when the logins could not be read. */
export type AccountOrder = ReadonlyMap<string, LinkedPosition>;

export interface LoginOrderRow {
  id: string;
  sort_order: number | null;
  created_at?: string | null;
}

export interface BankAccountOrderRow {
  id: string;
  bank_login_id: string;
  created_at?: string | null;
}

function cmpText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpNumber(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Builds the order from the Settings rows. Pure, so tests and previews can use it. */
export function buildAccountOrder(logins: LoginOrderRow[], bankAccounts: BankAccountOrderRow[]): AccountOrder {
  const ranked = [...logins].sort(
    (a, b) =>
      cmpNumber(Number(a.sort_order ?? 0), Number(b.sort_order ?? 0)) ||
      cmpText(String(a.created_at ?? ''), String(b.created_at ?? '')) ||
      cmpText(String(a.id), String(b.id)),
  );
  const rank = new Map(ranked.map((l, i) => [l.id, i]));
  const order = new Map<string, LinkedPosition>();
  for (const acc of bankAccounts) {
    const loginRank = rank.get(acc.bank_login_id);
    if (loginRank === undefined) continue;
    order.set(acc.id, { loginRank, addedAt: String(acc.created_at ?? '') });
  }
  return order;
}

function textKey(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

/** Compares two accounts of one day by the order described at the top of this file. */
export function compareAccounts(order: AccountOrder, a: Account, b: Account): number {
  const pa = a.bankAccountId ? order.get(a.bankAccountId) : undefined;
  const pb = b.bankAccountId ? order.get(b.bankAccountId) : undefined;
  if (pa && !pb) return -1;
  if (!pa && pb) return 1;
  if (pa && pb) {
    const byLink = cmpNumber(pa.loginRank, pb.loginRank) || cmpText(pa.addedAt, pb.addedAt);
    if (byLink) return byLink;
  }
  return (
    cmpText(textKey(a.bankName), textKey(b.bankName)) ||
    cmpText(textKey(a.holderName), textKey(b.holderName)) ||
    cmpText(textKey(a.accountNumber), textKey(b.accountNumber)) ||
    cmpText(String(a.bankName ?? ''), String(b.bankName ?? '')) ||
    cmpText(String(a.holderName ?? ''), String(b.holderName ?? '')) ||
    cmpText(String(a.accountNumber ?? ''), String(b.accountNumber ?? '')) ||
    cmpText(String(a.id ?? ''), String(b.id ?? ''))
  );
}

/** A new array of the day's accounts in display order; the input is not changed. */
export function sortDayAccounts(accounts: Account[], order: AccountOrder): Account[] {
  return [...accounts].sort((a, b) => compareAccounts(order, a, b));
}

/**
 * Reads the Settings order for the signed-in user (RLS limits both tables to
 * their own rows; the user_id filter only repeats that). Never throws: if
 * either read fails it logs a warning and every account is ordered as if
 * typed by hand, which is still the same order on every date.
 */
export async function loadAccountOrder(client: SupabaseClient, userId: string): Promise<AccountOrder> {
  try {
    const [logins, accounts] = await Promise.all([
      client.from('bank_logins').select('id,sort_order,created_at').eq('user_id', userId),
      client.from('bank_accounts').select('id,bank_login_id,created_at').eq('user_id', userId),
    ]);
    if (logins?.error || accounts?.error) {
      // Only the message: the Settings order falls back to the hand-typed order.
      console.warn('Account order: could not read the Settings order:', (logins?.error ?? accounts?.error)?.message);
      return new Map();
    }
    if (!Array.isArray(logins?.data) || !Array.isArray(accounts?.data)) return new Map();
    return buildAccountOrder(logins.data as LoginOrderRow[], accounts.data as BankAccountOrderRow[]);
  } catch (error) {
    console.warn('Account order: could not read the Settings order:', error instanceof Error ? error.message : String(error));
    return new Map();
  }
}
