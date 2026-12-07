import type { SupabaseClient } from '@supabase/supabase-js';
import { getRefreshRun, upsertDailySnapshot, validateSnapshotInput } from '@/lib/db/bank-refresh-repo';
import type { Bank, SnapshotAccountInput, SnapshotFd } from '@/lib/db/bank-refresh-types';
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
 * the first refresh save), else the one row of that bank whose account number
 * ends in those 4 digits (the holder name breaks a tie). The newest day with a
 * candidate is used, up to LOOKBACK_DAYS days with a record back.
 *
 * On the run's date the row keeps its holder, bank name and number and gets
 * the read balance (in paise) and the link. A value not read this run keeps
 * the stored one. If the date has no record yet, the last earlier day's other
 * accounts are copied in unchanged in the same call, as the entry form does,
 * so the day's total stays whole. Failures are SaveError codes only.
 */
export class SupabaseResultSink implements ResultSink {
  private readonly runDates = new Map<string, string>();

  constructor(private readonly o: SupabaseResultSinkOptions) {}

  async saveAccount(save: AccountSave): Promise<void> {
    if (save.balance === undefined && save.fds === undefined) return;
    const { date, bank, holder, last4 } = await this.lookup(save);
    const days = await this.days(date);
    const today = days.find((d) => d.date === date) ?? null;

    const found = this.findRow(days, save.accountId, bank, holder, last4);
    const fromToday = found.day === today;

    let item: SnapshotAccountInput;
    try {
      item = {
        bankAccountId: save.accountId,
        holderName: found.row.holder_name,
        bankName: found.row.bank_name,
        accountNumber: found.row.account_number,
        balancePaise:
          save.balance !== undefined ? toPaise(save.balance, { allowNegative: true }) : paiseOf(found.row.balance_paise, found.row.balance),
      };
      if (save.fds !== undefined) {
        item.fds = save.fds.map((fd) => ({ principalPaise: toPaise(fd.principal), maturityDate: fd.maturityDate }));
      } else if (!fromToday) {
        // Not read this run and not yet on this day: keep the last known FDs.
        item.fds = storedFds(found.row);
      }
    } catch {
      return refuse('save_refused');
    }

    const items = [item];
    if (!today) {
      const last = days.find((d) => d.date < date);
      for (const row of last?.accounts ?? []) if (row !== found.row) items.push(carried(row));
    }
    try {
      validateSnapshotInput(date, items);
    } catch {
      return refuse('save_refused');
    }

    try {
      await upsertDailySnapshot(this.o.client, date, items);
    } catch (e) {
      return refuse(answered(e) ? 'save_refused' : 'save_failed');
    }
    try {
      this.o.onSaved?.();
    } catch {
      // A dashboard that cannot reload does not undo the save.
    }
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
      let matches = day.accounts.filter(
        (r) =>
          (r.bank_account_id === null || r.bank_account_id === undefined) &&
          BANK_NAME[bank].test(normalize(r.bank_name)) &&
          String(r.account_number ?? '').replace(/\D/g, '').endsWith(last4),
      );
      if (matches.length === 0) continue;
      if (matches.length > 1) matches = matches.filter((r) => normalize(r.holder_name) === normalize(holder));
      if (matches.length !== 1) return refuse('save_ambiguous');
      return { day, row: matches[0] };
    }
    return refuse('save_no_match');
  }
}
