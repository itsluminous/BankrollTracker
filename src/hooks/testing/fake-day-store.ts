/**
 * TEST AND DEV-PREVIEW DOUBLE ONLY. An in-memory stand-in for the part of the
 * Supabase client that the manual save path and the refresh sink use: the
 * daily_records, accounts and fixed_deposits tables (select with the embedded
 * accounts and fixed_deposits, insert, delete, eq, in, lt, lte, order, limit,
 * single), the upsert_daily_snapshot RPC, and plain refresh_runs, bank_logins
 * and bank_accounts rows for the sink's lookups (seed them in `tables`).
 *
 * It mimics what the live schema does on these tables:
 * - every row belongs to the fake user (RLS) and gets an id;
 * - the paise sync triggers: an insert with whole rupees fills the paise, an
 *   insert with paise fills the rupees (rounded, halves away from zero), and a
 *   non-integer rupee amount is refused like a bigint column refuses it;
 * - deleting a day deletes its accounts, deleting an account deletes its FDs;
 * - upsert_daily_snapshot follows supabase/migrations/20261205120000_paise_followup.sql
 *   section 5: match by bank_account_id, then by bank name (trimmed, any case)
 *   and account number (trimmed); refusals with SQLSTATE 21000 and 22023;
 *   source 'refresh' and refreshed_at now on every row it writes; an account's
 *   FDs replaced when `fds` is given.
 *
 * `beforeCall` lets a test run something (a refresh, say) just before a given
 * call executes, to reproduce races. It never makes a network call. Never use
 * it in production code.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type Row = Record<string, unknown>;
export interface FakeError {
  message: string;
  code?: string;
}
export interface CallInfo {
  table: string;
  op: 'select' | 'insert' | 'delete' | 'rpc';
  payload?: unknown;
}

let counter = 0;
function newId(): string {
  counter += 1;
  return `00000000-0000-4000-8000-${counter.toString(16).padStart(12, '0')}`;
}

function roundHalfAway(paise: number): number {
  const r = Math.round(Math.abs(paise) / 100) * Math.sign(paise);
  return r === 0 ? 0 : r;
}

function trimSpaces(s: string): string {
  return s.replace(/^ +| +$/g, '');
}

export class FakeDayStore {
  readonly tables: {
    daily_records: Row[]; accounts: Row[]; fixed_deposits: Row[];
    refresh_runs: Row[]; bank_logins: Row[]; bank_accounts: Row[];
  } = {
    daily_records: [],
    accounts: [],
    fixed_deposits: [],
    refresh_runs: [],
    bank_logins: [],
    bank_accounts: [],
  };
  readonly calls: CallInfo[] = [];
  /** Runs before each call; a test may change the tables here to model a concurrent writer. */
  beforeCall: ((call: CallInfo, db: FakeDayStore) => void) | null = null;
  /** Artificial delay for every call, so a preview can show the saving state. */
  delayMs = 0;
  private failures: Array<{ op: CallInfo['op']; table: string; error: FakeError }> = [];
  private lostAnswers: Array<{ fn: string; error: FakeError }> = [];
  now = () => new Date().toISOString();

  constructor(readonly userId: string) {}

  get client(): SupabaseClient {
    return {
      from: (table: string) => new Query(this, table),
      rpc: (fn: string, args: Record<string, unknown>) => this.callRpc(fn, args),
    } as unknown as SupabaseClient;
  }

  /** Make the next matching call fail with `error` (once). */
  failNext(op: CallInfo['op'], table: string, error: FakeError): void {
    this.failures.push({ op, table, error });
  }

  /** Let the next call of `fn` commit, then report `error` as if its answer was lost. */
  loseNextAnswer(fn: string, error: FakeError): void {
    this.lostAnswers.push({ fn, error });
  }

  takeFailure(op: CallInfo['op'], table: string): FakeError | null {
    const i = this.failures.findIndex((f) => f.op === op && f.table === table);
    if (i < 0) return null;
    return this.failures.splice(i, 1)[0].error;
  }

  // ---- seeding and inspection -------------------------------------------

  seedDay(date: string): string {
    const found = this.tables.daily_records.find((d) => d.record_date === date && d.user_id === this.userId);
    if (found) return found.id as string;
    const id = newId();
    this.tables.daily_records.push({ id, user_id: this.userId, record_date: date });
    return id;
  }

  seedAccount(date: string, acc: {
    holder_name: string; bank_name: string; account_number: string; balance_paise: number;
    bank_account_id?: string | null; source?: string; refreshed_at?: string | null;
    fds?: Array<{ principal_paise: number; maturity_date: string }>;
  }): string {
    const dayId = this.seedDay(date);
    const id = newId();
    this.tables.accounts.push({
      id, daily_record_id: dayId, user_id: this.userId,
      holder_name: acc.holder_name, bank_name: acc.bank_name, account_number: acc.account_number,
      balance_paise: acc.balance_paise, balance: roundHalfAway(acc.balance_paise),
      bank_account_id: acc.bank_account_id ?? null, source: acc.source ?? 'manual', refreshed_at: acc.refreshed_at ?? null,
    });
    for (const fd of acc.fds ?? []) {
      this.tables.fixed_deposits.push({
        id: newId(), account_id: id, user_id: this.userId,
        principal_paise: fd.principal_paise, principal: roundHalfAway(fd.principal_paise), maturity_date: fd.maturity_date,
      });
    }
    return id;
  }

  accountsOn(date: string): Row[] {
    const day = this.tables.daily_records.find((d) => d.record_date === date);
    if (!day) return [];
    return this.tables.accounts.filter((a) => a.daily_record_id === day.id);
  }

  fdsOf(accountId: string): Row[] {
    return this.tables.fixed_deposits.filter((f) => f.account_id === accountId);
  }

  // ---- table writes with the schema's rules -------------------------------

  insert(table: keyof FakeDayStore['tables'], input: Row): Row {
    const row: Row = { ...input };
    if (row.id === undefined) row.id = newId();
    if (row.user_id === undefined) row.user_id = this.userId;
    if (row.user_id !== this.userId) throw { message: 'new row violates row-level security policy', code: '42501' };
    if (table === 'daily_records') {
      if (this.tables.daily_records.some((d) => d.user_id === row.user_id && d.record_date === row.record_date)) {
        throw { message: 'duplicate key value violates unique constraint', code: '23505' };
      }
    }
    if (table === 'accounts') {
      this.syncAmount(row, 'balance', 'balance_paise');
      if (row.source === undefined) row.source = 'manual';
      if (row.refreshed_at === undefined) row.refreshed_at = null;
      if (row.bank_account_id === undefined) row.bank_account_id = null;
    }
    if (table === 'fixed_deposits') this.syncAmount(row, 'principal', 'principal_paise');
    this.tables[table].push(row);
    return row;
  }

  private syncAmount(row: Row, rupeeKey: string, paiseKey: string): void {
    const rupees = row[rupeeKey];
    const paise = row[paiseKey];
    if (paise === undefined || paise === null) {
      if (typeof rupees !== 'number' || !Number.isInteger(rupees)) {
        throw { message: `invalid input syntax for type bigint: "${String(rupees)}"`, code: '22P02' };
      }
      row[paiseKey] = rupees * 100;
    } else if (rupees === undefined || rupees === null) {
      row[rupeeKey] = roundHalfAway(paise as number);
    } else if (rupees !== roundHalfAway(paise as number)) {
      throw { message: 'violates check constraint', code: '23514' };
    }
  }

  deleteWhere(table: keyof FakeDayStore['tables'], match: (r: Row) => boolean): Row[] {
    const gone = this.tables[table].filter(match);
    this.tables[table] = this.tables[table].filter((r) => !match(r)) as Row[];
    if (table === 'daily_records') {
      const ids = new Set(gone.map((r) => r.id));
      this.deleteWhere('accounts', (a) => ids.has(a.daily_record_id));
    }
    if (table === 'accounts') {
      const ids = new Set(gone.map((r) => r.id));
      this.deleteWhere('fixed_deposits', (f) => ids.has(f.account_id));
    }
    return gone;
  }

  // ---- upsert_daily_snapshot ----------------------------------------------

  async callRpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: FakeError | null }> {
    if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
    const call: CallInfo = { table: fn, op: 'rpc', payload: JSON.parse(JSON.stringify(args)) };
    this.beforeCall?.(call, this);
    this.calls.push(call);
    const failure = this.takeFailure('rpc', fn);
    if (failure) return { data: null, error: failure };
    if (fn !== 'upsert_daily_snapshot') return { data: null, error: { message: `unknown function ${fn}`, code: '42883' } };
    // One transaction: work on a copy, keep it only if the whole call succeeds.
    const before = JSON.stringify(this.tables);
    try {
      const data = this.upsertDailySnapshot(args.p_date as string, args.p_accounts as Row[]);
      const lost = this.lostAnswers.findIndex((l) => l.fn === fn);
      if (lost >= 0) return { data: null, error: this.lostAnswers.splice(lost, 1)[0].error };
      return { data, error: null };
    } catch (e) {
      const saved = JSON.parse(before);
      this.tables.daily_records = saved.daily_records;
      this.tables.accounts = saved.accounts;
      this.tables.fixed_deposits = saved.fixed_deposits;
      return { data: null, error: e as FakeError };
    }
  }

  private upsertDailySnapshot(date: string, items: Row[]): Row {
    const fail = (message: string, code: string): never => {
      throw { message: `upsert_daily_snapshot: ${message}`, code };
    };
    if (!Array.isArray(items) || items.length < 1 || items.length > 50) fail('p_accounts must be an array of 1 to 50 accounts', '22023');
    const dayId = this.seedDay(date);
    const seen: string[] = [];
    const results: Row[] = [];
    for (const item of items) {
      const holder = trimSpaces(String(item.holder_name ?? ''));
      const bank = trimSpaces(String(item.bank_name ?? ''));
      const number = trimSpaces(String(item.account_number ?? ''));
      if (!holder || !bank || !number) fail('holder_name, bank_name and account_number need 1 to 200 characters', '22023');
      const paise = item.balance_paise;
      if (typeof paise !== 'number' || !Number.isInteger(paise)) fail('balance_paise must be an integer', '22023');
      const link = (item.bank_account_id as string | null | undefined) ?? null;
      const dayRows = this.tables.accounts.filter((a) => a.daily_record_id === dayId && a.user_id === this.userId);
      const byName = (a: Row) => trimSpaces(String(a.bank_name)).toLowerCase() === bank.toLowerCase()
        && trimSpaces(String(a.account_number)) === number;
      let target: Row | undefined;
      if (link) {
        target = dayRows.find((a) => a.bank_account_id === link);
        if (target && dayRows.some((a) => a !== target && byName(a))) fail('another row for this day already has this bank name and number', '21000');
      }
      if (!target) {
        const matches = dayRows.filter(byName);
        if (matches.length > 1) fail('more than one row matches an account for this day; fix them by hand first', '21000');
        target = matches[0];
        if (target && link && target.bank_account_id && target.bank_account_id !== link) {
          fail('the matching row for this day is linked to a different bank account', '21000');
        }
      }
      if (target && seen.includes(target.id as string)) fail('an account appears more than once in p_accounts', '22023');
      if (!target) {
        target = this.insert('accounts', {
          daily_record_id: dayId, holder_name: holder, bank_name: bank, account_number: number,
          balance_paise: paise, bank_account_id: link, source: 'refresh', refreshed_at: this.now(),
        });
      } else {
        Object.assign(target, {
          holder_name: holder, bank_name: bank, account_number: number,
          balance_paise: paise, balance: roundHalfAway(paise as number),
          bank_account_id: link ?? target.bank_account_id, source: 'refresh', refreshed_at: this.now(),
        });
      }
      if (item.fds !== undefined) {
        const fds = item.fds as Row[];
        if (!Array.isArray(fds) || fds.length > 100) fail('fds must be an array of at most 100 deposits', '22023');
        const accountId = target.id;
        this.deleteWhere('fixed_deposits', (f) => f.account_id === accountId);
        for (const fd of fds) {
          const p = fd.principal_paise;
          if (typeof p !== 'number' || !Number.isInteger(p) || p < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(String(fd.maturity_date))) {
            fail('each fd needs an integer principal_paise and a yyyy-mm-dd maturity_date', '22023');
          }
          this.insert('fixed_deposits', { account_id: accountId, principal_paise: p, maturity_date: fd.maturity_date });
        }
      }
      seen.push(target.id as string);
      results.push({ account_id: target.id, bank_account_id: target.bank_account_id, source: 'refresh' });
    }
    return { daily_record_id: dayId, accounts: results };
  }
}

type Filter = (r: Row) => boolean;

class Query implements PromiseLike<{ data: unknown; error: FakeError | null }> {
  private op: 'select' | 'insert' | 'delete' = 'select';
  private payload: unknown;
  private columns = '*';
  private returning = false;
  private filters: Filter[] = [];
  private orderBy: { col: string; asc: boolean } | null = null;
  private limitN: number | null = null;
  private mode: 'many' | 'single' | 'maybeSingle' = 'many';

  constructor(private readonly db: FakeDayStore, private readonly table: string) {}

  select(columns = '*'): this {
    this.columns = columns;
    if (this.op !== 'select') this.returning = true;
    return this;
  }
  insert(payload: Row | Row[]): this { this.op = 'insert'; this.payload = payload; return this; }
  delete(): this { this.op = 'delete'; return this; }
  eq(col: string, v: unknown): this { this.filters.push((r) => r[col] === v); return this; }
  in(col: string, vs: unknown[]): this { this.filters.push((r) => vs.includes(r[col])); return this; }
  lt(col: string, v: unknown): this { this.filters.push((r) => (r[col] as string) < (v as string)); return this; }
  lte(col: string, v: unknown): this { this.filters.push((r) => (r[col] as string) <= (v as string)); return this; }
  order(col: string, o: { ascending?: boolean } = {}): this { this.orderBy = { col, asc: o.ascending !== false }; return this; }
  limit(n: number): this { this.limitN = n; return this; }
  single(): this { this.mode = 'single'; return this; }
  maybeSingle(): this { this.mode = 'maybeSingle'; return this; }

  then<A = { data: unknown; error: FakeError | null }, B = never>(
    ok?: ((v: { data: unknown; error: FakeError | null }) => A | PromiseLike<A>) | null,
    bad?: ((e: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    const run = async () => {
      if (this.db.delayMs > 0) await new Promise((r) => setTimeout(r, this.db.delayMs));
      return this.execute();
    };
    return run().then(ok, bad);
  }

  private visible(r: Row): boolean {
    return r.user_id === this.db.userId && this.filters.every((f) => f(r));
  }

  private embed(row: Row): Row {
    const out: Row = { ...row };
    if (this.table === 'daily_records' && /accounts\s*\(/.test(this.columns)) {
      out.accounts = this.db.tables.accounts
        .filter((a) => a.daily_record_id === row.id && a.user_id === this.db.userId)
        .map((a) => ({ ...a, fixed_deposits: this.db.fdsOf(a.id as string).map((f) => ({ ...f })) }));
    }
    return out;
  }

  private execute(): { data: unknown; error: FakeError | null } {
    const table = this.table as keyof FakeDayStore['tables'];
    const call: CallInfo = { table: this.table, op: this.op, payload: this.payload === undefined ? undefined : JSON.parse(JSON.stringify(this.payload)) };
    this.db.beforeCall?.(call, this.db);
    this.db.calls.push(call);
    const failure = this.db.takeFailure(this.op, this.table);
    if (failure) return { data: null, error: failure };
    let rows: Row[];
    try {
      if (this.op === 'insert') {
        const input = Array.isArray(this.payload) ? (this.payload as Row[]) : [this.payload as Row];
        rows = input.map((r) => this.db.insert(table, r));
      } else if (this.op === 'delete') {
        if (this.filters.length === 0) return { data: null, error: { message: 'DELETE needs a filter', code: '21000' } };
        rows = this.db.deleteWhere(table, (r) => this.visible(r));
      } else {
        rows = this.db.tables[table].filter((r) => this.visible(r));
      }
    } catch (e) {
      return { data: null, error: e as FakeError };
    }
    if (this.op !== 'select' && !this.returning) return { data: null, error: null };
    let out = rows.map((r) => this.embed(r));
    if (this.orderBy) {
      const { col, asc } = this.orderBy;
      out = [...out].sort((a, b) => ((a[col] as string) < (b[col] as string) ? -1 : (a[col] as string) > (b[col] as string) ? 1 : 0) * (asc ? 1 : -1));
    }
    if (this.limitN !== null) out = out.slice(0, this.limitN);
    if (this.mode === 'single') {
      if (out.length !== 1) return { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned', code: 'PGRST116' } };
      return { data: out[0], error: null };
    }
    if (this.mode === 'maybeSingle') {
      if (out.length > 1) return { data: null, error: { message: 'multiple rows returned', code: 'PGRST116' } };
      return { data: out[0] ?? null, error: null };
    }
    return { data: out, error: null };
  }
}
