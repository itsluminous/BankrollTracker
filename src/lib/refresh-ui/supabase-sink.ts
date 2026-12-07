import type { SupabaseClient } from '@supabase/supabase-js';
import {
  getRefreshRun,
  MAX_SNAPSHOT_ACCOUNTS,
  MAX_SNAPSHOT_PAYLOAD_BYTES,
  upsertDailySnapshot,
  validateSnapshotInput,
} from '@/lib/db/bank-refresh-repo';
import type { Bank, SnapshotAccountInput, SnapshotFd } from '@/lib/db/bank-refresh-types';
import { withDayWriteLock } from '@/lib/day-write-lock';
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
}

/** Bank names the person may have typed for a bank, lower-case, spaces collapsed. */
const BANK_NAME: Record<Bank, RegExp> = {
  HDFC: /hdfc/,
  PNB: /(^|[^a-z])pnb([^a-z]|$)|punjab ?national/,
};

const normalize = (s: unknown) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** Same holder: the first word of the name agrees, so "Asha" in Settings finds "Asha Rao". */
function sameHolder(a: unknown, b: unknown): boolean {
  const first = (x: unknown) => normalize(x).split(' ')[0];
  return first(a) !== '' && first(a) === first(b);
}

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
 * account number ends in those 4 digits and whose holder's first name is the
 * login's (the full name breaks a tie). The newest day with a candidate is
 * used, up to LOOKBACK_DAYS days with a record back.
 *
 * On the run's date the row keeps its holder, bank name and number and gets
 * the read balance (in paise) and the link. A value not read this run keeps
 * the stored one. If the date has no accounts yet (no record, or every account
 * removed), the last earlier day's other accounts are copied in unchanged in
 * the same call, as the entry form does, so the day's total stays whole; rows
 * the database would refuse are left out. The read and the write run under
 * the app's day write lock (day-write-lock.ts), so a manual save in this app
 * never lands between them. Failures are SaveError codes only.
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
    try {
      // Read the day and write it under the app's day lock, so a manual save cannot land in between.
      await withDayWriteLock(async () => {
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
        sent = true;
        try {
          await upsertDailySnapshot(this.o.client, date, items);
        } catch (e) {
          refuse(answered(e) ? 'save_refused' : 'save_failed');
        }
      });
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
    const keyCount = new Map<string, number>();
    for (const r of rows) {
      const k = matchKey(r.bank_name, r.account_number);
      keyCount.set(k, (keyCount.get(k) ?? 0) + 1);
    }
    const readKey = matchKey(read.bankName, read.accountNumber);
    const out: SnapshotAccountInput[] = [];
    let bytes = utf8Bytes(JSON.stringify(read));
    for (const r of rows) {
      if (r === found || out.length >= MAX_SNAPSHOT_ACCOUNTS - 1) continue;
      const k = matchKey(r.bank_name, r.account_number);
      if (k === readKey || keyCount.get(k) !== 1 || r.bank_account_id === read.bankAccountId) continue;
      const c = carried(r);
      try {
        validateSnapshotInput(date, [c]);
      } catch {
        continue;
      }
      // Leave room for the RPC's own key names (snake_case is longer).
      const size = utf8Bytes(JSON.stringify(c)) * 2;
      if (bytes + size > MAX_SNAPSHOT_PAYLOAD_BYTES) continue;
      bytes += size;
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
    for (const day of days) {
      const linked = day.accounts.find((r) => r.bank_account_id === accountId);
      if (linked) return { day, row: linked };
      // Only a row of the login's own holder: one person's account never takes another's balance.
      let matches = day.accounts.filter(
        (r) =>
          (r.bank_account_id === null || r.bank_account_id === undefined) &&
          BANK_NAME[bank].test(normalize(r.bank_name)) &&
          String(r.account_number ?? '').replace(/\D/g, '').endsWith(last4) &&
          sameHolder(r.holder_name, holder),
      );
      if (matches.length === 0) continue;
      if (matches.length > 1) matches = matches.filter((r) => normalize(r.holder_name) === normalize(holder));
      if (matches.length !== 1) return refuse('save_ambiguous');
      return { day, row: matches[0] };
    }
    return refuse('save_no_match');
  }
}
