import type { SupabaseClient } from '@supabase/supabase-js';
import {
  getRefreshRun,
  MAX_SNAPSHOT_ACCOUNTS,
  MAX_SNAPSHOT_PAYLOAD_BYTES,
  upsertDailySnapshot,
  validateSnapshotInput,
} from '@/lib/db/bank-refresh-repo';
import type { Bank, SnapshotAccountInput, SnapshotFd } from '@/lib/db/bank-refresh-types';
import { DAY_WRITE_HOLD_MS, withDayWriteLock } from '@/lib/day-write-lock';
import { DAY_COLUMNS } from '@/lib/manual-save';
import { toPaise } from '@/lib/money';
import { SaveError, type AccountSave, type ResultSink, type SaveErrorCode } from '@/lib/refresh';

/** How far back a stored account is looked for (days with a record, newest first). */
const LOOKBACK_DAYS = 31;

type Row = Record<string, any>;

interface Day {
  date: string;
  accounts: Row[];
}

export interface SupabaseResultSinkOptions {
  client: SupabaseClient;
  /** Called after each account is stored, so the dashboard can reload. Its errors are ignored. */
  onSaved?: () => void;
  /** A save still waiting after this long fails as save_failed and frees the day write lock. */
  timeoutMs?: number;
}

/** Bank names the person may have typed for a bank, lower-case, spaces collapsed. */
const BANK_NAME: Record<Bank, RegExp> = {
  HDFC: /hdfc/,
  PNB: /(^|[^a-z])pnb([^a-z]|$)|punjab ?national/,
};

const normalize = (s: unknown) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** Titles dropped before holder names are compared. */
const TITLES = new Set(['mr', 'mrs', 'ms', 'miss', 'dr', 'smt', 'shri', 'shrimati', 'prof']);

/** A holder name as words: Unicode-normalised, lower-case, punctuation and titles removed. */
function holderTokens(name: unknown): string[] {
  return String(name ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{M}\p{N}]+/u)
    .filter((t) => t !== '' && !TITLES.has(t));
}

/**
 * Same holder: every word of the shorter name matches its own word of the
 * longer one, a single letter matching a word it starts. A one-word name must
 * be the longer name's first word, so "Asha" finds "Asha Rao" and "Rao" does
 * not find "Arun Rao" (it would find a surname-first "Rao Arun": the order of
 * a name cannot be told apart). "A. Rao", "Rao Asha" and "Mrs. Asha Rao" are
 * all "Asha Rao", and "Arun Rao" is not; "A. Rao" also fits "Arun Rao", so an
 * initial is only as safe as the bank and last 4 digits that also have to match.
 */
function sameHolder(a: unknown, b: unknown): boolean {
  const x = holderTokens(a);
  const y = holderTokens(b);
  if (x.length === 0 || y.length === 0) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length === 1) return short[0].length > 1 && short[0] === long[0];
  const pool = [...long];
  return short.every((t) => {
    const i = pool.findIndex((u) => u === t || (t.length === 1 && u.startsWith(t)) || (u.length === 1 && t.startsWith(u)));
    if (i < 0) return false;
    pool.splice(i, 1);
    return true;
  });
}

const sameFullHolder = (a: unknown, b: unknown) => holderTokens(a).join(' ') === holderTokens(b).join(' ');

/** The key upsert_daily_snapshot matches a row by: bank name (spaces trimmed, any case) and number. */
const matchKey = (bankName: unknown, accountNumber: unknown) =>
  `${String(bankName ?? '').replace(/^ +| +$/g, '').toLowerCase()}|${String(accountNumber ?? '').replace(/^ +| +$/g, '')}`;

function utf8Bytes(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

/** Bytes of an account as upsertDailySnapshot sends it (its snake_case keys). */
function rpcBytes(a: SnapshotAccountInput): number {
  return utf8Bytes(
    JSON.stringify({
      bank_account_id: a.bankAccountId ?? null,
      holder_name: a.holderName,
      bank_name: a.bankName,
      account_number: a.accountNumber,
      balance_paise: a.balancePaise,
      ...(a.fds !== undefined ? { fds: a.fds.map((fd) => ({ principal_paise: fd.principalPaise, maturity_date: fd.maturityDate })) } : {}),
    }),
  );
}

/** An answer from Supabase carries a code: the request was refused and changed nothing. */
function answered(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code !== '';
}

const refuse = (code: SaveErrorCode): never => {
  throw new SaveError(code);
};

function paiseOf(paise: unknown, rupees: unknown): number {
  if (paise !== null && paise !== undefined) return Number(paise);
  return Math.round(Number(rupees) * 100);
}

function storedFds(row: Row): SnapshotFd[] {
  return ((row.fixed_deposits ?? []) as Row[]).map((fd) => ({
    principalPaise: paiseOf(fd.principal_paise, fd.principal),
    maturityDate: String(fd.maturity_date).slice(0, 10),
  }));
}

/** A stored row as it is, to carry it into a new day unchanged. */
function carried(row: Row): SnapshotAccountInput {
  return {
    bankAccountId: row.bank_account_id ?? null,
    holderName: row.holder_name,
    bankName: row.bank_name,
    accountNumber: row.account_number,
    balancePaise: paiseOf(row.balance_paise, row.balance),
    fds: storedFds(row),
  };
}

/**
 * The engine's ResultSink over upsert_daily_snapshot. Settings knows a bank
 * account only by bank, holder and last 4 digits, so the sink saves into the
 * person's own stored row for it: the row linked to the bank account (set by
 * the first refresh save), else the one unlinked row of that bank whose
 * account number ends in those 4 digits and whose holder is the login's
 * (sameHolder; the full name breaks a tie). The newest day with a candidate is
 * used, up to LOOKBACK_DAYS days with a record back.
 *
 * The two tables (see DB_Setup.sql): bank_accounts is the Settings entry read
 * here as the refresh target; accounts holds the per-day balance rows written
 * here, linked back by bank_account_id. With no stored row to save into, the
 * save is refused (save_no_match, or save_holder_differs when the only match
 * is another holder's): a refresh never creates an account from bank_accounts
 * alone.
 *
 * On the run's date the row keeps its holder, bank name and number and gets
 * the read balance (in paise) and the link. A value not read this run keeps
 * the stored one. If the date has no accounts yet (no record, or every account
 * removed), the last earlier day's other accounts are copied in unchanged in
 * the same call, as the entry form does, so the day's total stays whole; an
 * account listed twice is carried once, and a row the database would refuse
 * (an empty name, past the size limits) is left out. The read and the write run under
 * the app's day write lock (day-write-lock.ts), so a manual save in this app
 * never lands between them; a save still waiting after timeoutMs fails as
 * save_failed and frees the lock. Failures are SaveError codes only.
 *
 * The run's abort signal is not used: what was already read is saved even
 * after a stop, so a stopped run keeps its reads.
 */
export class SupabaseResultSink implements ResultSink {
  private readonly runDates = new Map<string, string>();

  constructor(private readonly o: SupabaseResultSinkOptions) {}

  async saveAccount(save: AccountSave): Promise<void> {
    if (save.balance === undefined && save.fds === undefined) return;
    const { date, bank, holder, last4 } = await this.lookup(save);
    // Set when the write was sent: a save_failed after it may have landed, so the dashboard reloads.
    let sent = false;
    const timeoutMs = this.o.timeoutMs ?? DAY_WRITE_HOLD_MS;
    try {
      // Read the day and write it under the app's day lock, so a manual save cannot land in between.
      await withDayWriteLock(async () => {
        // The time runs from holding the lock, the same span the lock allows its holder.
        let timedOut = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            reject(new SaveError('save_failed'));
          }, timeoutMs);
        });
        const work = (async () => {
          const days = await this.days(date);
          // A day that exists with no accounts (all removed) is filled like a new day.
          const today = days.find((d) => d.date === date && d.accounts.length > 0) ?? null;
          const found = this.findRow(days, save.accountId, bank, holder, last4);
          const item = this.readItem(save, found.row, found.day === today);
          const items = [item];
          if (!today) {
            const last = days.find((d) => d.date < date && d.accounts.length > 0);
            items.push(...this.carryable(date, last?.accounts ?? [], found.row, item));
          }
          try {
            validateSnapshotInput(date, items);
          } catch {
            refuse('save_refused');
          }
          // Past the deadline the lock may be someone else's: send nothing.
          if (timedOut) refuse('save_failed');
          sent = true;
          try {
            await upsertDailySnapshot(this.o.client, date, items);
          } catch (e) {
            refuse(answered(e) ? 'save_refused' : 'save_failed');
          }
        })();
        work.catch(() => undefined);
        try {
          await Promise.race([work, deadline]);
        } finally {
          clearTimeout(timer);
        }
      }, timeoutMs);
    } catch (e) {
      if (sent && e instanceof SaveError && e.code === 'save_failed') this.notify();
      throw e;
    }
    this.notify();
  }

  private notify(): void {
    try {
      this.o.onSaved?.();
    } catch {
      // A dashboard that cannot reload does not undo the save.
    }
  }

  /** The read account's row for the run date: its stored names, the read values, and the link. */
  private readItem(save: AccountSave, row: Row, fromToday: boolean): SnapshotAccountInput {
    try {
      const item: SnapshotAccountInput = {
        bankAccountId: save.accountId,
        holderName: row.holder_name,
        bankName: row.bank_name,
        accountNumber: row.account_number,
        balancePaise: save.balance !== undefined ? toPaise(save.balance, { allowNegative: true }) : paiseOf(row.balance_paise, row.balance),
      };
      if (save.fds !== undefined) {
        item.fds = save.fds.map((fd) => ({ principalPaise: toPaise(fd.principal), maturityDate: fd.maturityDate }));
      } else if (!fromToday) {
        // Not read this run and not yet on this day: keep the last known FDs.
        item.fds = storedFds(row);
      }
      return item;
    } catch {
      return refuse('save_refused');
    }
  }

  /**
   * The previous day's other accounts, as they are, for a new day. A row the
   * database would refuse (an empty name, a bank and number listed twice, the
   * read account's own bank and number) is left out rather than blocking the
   * save; so are rows past the RPC's account and size limits.
   */
  private carryable(date: string, rows: Row[], found: Row, read: SnapshotAccountInput): SnapshotAccountInput[] {
    const seenKeys = new Set([matchKey(read.bankName, read.accountNumber)]);
    const seenLinks = new Set([read.bankAccountId]);
    const out: SnapshotAccountInput[] = [];
    // The array's brackets and commas, then each account.
    let bytes = 2 + rpcBytes(read);
    // In id order, so which copy of an account listed twice is carried does not depend on the read's row order.
    const ordered = [...rows].sort((a, b) => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0));
    for (const r of ordered) {
      if (r === found || out.length >= MAX_SNAPSHOT_ACCOUNTS - 1) continue;
      // An account listed twice is carried once: the first copy, by id, the database accepts.
      const k = matchKey(r.bank_name, r.account_number);
      const link = r.bank_account_id ?? null;
      if (seenKeys.has(k) || (link !== null && seenLinks.has(link))) continue;
      const c = carried(r);
      try {
        validateSnapshotInput(date, [c]);
      } catch {
        continue;
      }
      const size = 1 + rpcBytes(c);
      if (bytes + size > MAX_SNAPSHOT_PAYLOAD_BYTES) continue;
      bytes += size;
      seenKeys.add(k);
      if (link !== null) seenLinks.add(link);
      out.push(c);
    }
    return out;
  }

  /** The run's date and the bank account as Settings stores it; only the caller's rows are visible (RLS). */
  private async lookup(save: AccountSave): Promise<{ date: string; bank: Bank; holder: string; last4: string }> {
    const c = this.o.client;
    try {
      let date = this.runDates.get(save.runId);
      if (!date) {
        const run = await getRefreshRun(c, save.runId);
        if (!run) return refuse('save_refused');
        date = run.recordDate;
        this.runDates.set(save.runId, date);
      }
      const [login, account] = await Promise.all([
        c.from('bank_logins').select('id,bank,holder_name').eq('id', save.bankLoginId).maybeSingle(),
        c.from('bank_accounts').select('id,bank_login_id,account_last4').eq('id', save.accountId).maybeSingle(),
      ]);
      if (login.error) throw login.error;
      if (account.error) throw account.error;
      const l = login.data as Row | null;
      const a = account.data as Row | null;
      if (!l || !a || a.bank_login_id !== l.id || !Object.prototype.hasOwnProperty.call(BANK_NAME, String(l.bank))) return refuse('save_refused');
      return { date, bank: l.bank as Bank, holder: String(l.holder_name ?? ''), last4: String(a.account_last4) };
    } catch (e) {
      if (e instanceof SaveError) throw e;
      return refuse(answered(e) ? 'save_refused' : 'save_failed');
    }
  }

  /** The run's date (if it has a record) and the days before it, newest first. */
  private async days(date: string): Promise<Day[]> {
    const { data, error } = await this.o.client
      .from('daily_records')
      .select(DAY_COLUMNS)
      .lte('record_date', date)
      .order('record_date', { ascending: false })
      .limit(LOOKBACK_DAYS);
    if (error) return refuse(answered(error) ? 'save_refused' : 'save_failed');
    return ((data ?? []) as Row[]).map((r) => ({ date: String(r.record_date).slice(0, 10), accounts: (r.accounts ?? []) as Row[] }));
  }

  private findRow(days: Day[], accountId: string, bank: Bank, holder: string, last4: string): { day: Day; row: Row } {
    let otherHolder = false;
    for (const day of days) {
      const linked = day.accounts.find((r) => r.bank_account_id === accountId);
      if (linked) return { day, row: linked };
      const candidates = day.accounts.filter(
        (r) =>
          (r.bank_account_id === null || r.bank_account_id === undefined) &&
          BANK_NAME[bank].test(normalize(r.bank_name)) &&
          String(r.account_number ?? '').replace(/\D/g, '').endsWith(last4),
      );
      // Only a row of the login's own holder: one person's account never takes another's balance.
      let matches = candidates.filter((r) => sameHolder(r.holder_name, holder));
      if (matches.length === 0) {
        otherHolder ||= candidates.length > 0;
        continue;
      }
      if (matches.length > 1) matches = matches.filter((r) => sameFullHolder(r.holder_name, holder));
      if (matches.length !== 1) return refuse('save_ambiguous');
      return { day, row: matches[0] };
    }
    return refuse(otherHolder ? 'save_holder_differs' : 'save_no_match');
  }
}
