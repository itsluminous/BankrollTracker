/**
 * TEST AND DEV-PREVIEW DOUBLE ONLY. An in-memory stand-in for the part of the
 * Supabase client that src/lib/db uses (PostgREST query builder: from, select,
 * insert, update, delete, eq, not, order, limit, single, maybeSingle).
 *
 * It mimics the schema behaviour the Settings UI relies on:
 * - every row gets the fake user's user_id (the auth.uid() default) and an id;
 * - deleting a bank_logins row deletes its bank_accounts and refresh_steps;
 * - deleting a bank_accounts row sets accounts.bank_account_id to null, so the
 *   day's balance rows stay, unlinked.
 * Every write is recorded in `log` so tests can check that only ciphertext was
 * sent. It never makes a network call. Never use it in production code.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

export type Row = Record<string, unknown>;
export type FakeOp = 'select' | 'insert' | 'update' | 'delete';
export interface FakeError {
  message: string;
  code?: string;
  details?: string;
}
export interface LoggedCall {
  table: string;
  op: FakeOp;
  payload?: unknown;
  filters: Array<[string, string, unknown]>;
}

type Filter = (row: Row) => boolean;

let idCounter = 0;
function newId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  idCounter += 1;
  return `00000000-0000-4000-8000-${idCounter.toString(16).padStart(12, '0')}`;
}

export class FakeSupabase {
  readonly tables: Record<string, Row[]> = {
    vault_keys: [],
    bank_logins: [],
    bank_accounts: [],
    refresh_steps: [],
    accounts: [],
  };
  readonly log: LoggedCall[] = [];
  /** Artificial delay for every call, so loading states can be seen. */
  delayMs = 0;
  readonly userId: string;
  private failures: Array<{ table: string; op: FakeOp; error: FakeError }> = [];

  constructor(userId: string) {
    this.userId = userId;
  }

  /** Make the next matching call fail with `error` (once). */
  failNext(table: string, op: FakeOp, error: FakeError = { message: 'fake failure', code: 'XX000' }): void {
    this.failures.push({ table, op, error });
  }

  /** The object to pass wherever a SupabaseClient is expected. */
  get client(): SupabaseClient {
    return { from: (table: string) => new Query(this, table) } as unknown as SupabaseClient;
  }

  takeFailure(table: string, op: FakeOp): FakeError | null {
    const i = this.failures.findIndex((f) => f.table === table && f.op === op);
    if (i < 0) return null;
    const [f] = this.failures.splice(i, 1);
    return f.error;
  }

  table(name: string): Row[] {
    if (!this.tables[name]) this.tables[name] = [];
    return this.tables[name];
  }

  insertRows(name: string, rows: Row[]): Row[] {
    const t = this.table(name);
    const now = new Date().toISOString();
    const made = rows.map((r) => {
      const row: Row = { ...r };
      if (name !== 'vault_keys' && row.id === undefined) row.id = newId();
      if (row.user_id === undefined) row.user_id = this.userId;
      if (row.created_at === undefined) row.created_at = now;
      if (name === 'vault_keys') {
        if (row.kdf === undefined) row.kdf = 'pbkdf2-sha256';
        if (row.iterations === undefined) row.iterations = 600000;
        if (row.rotated_at === undefined) row.rotated_at = null;
      }
      if (name === 'bank_logins') {
        if (row.login_mode === undefined) row.login_mode = 'user_types';
        if (row.sort_order === undefined) row.sort_order = 0;
      }
      return row;
    });
    for (const row of made) {
      const key = name === 'vault_keys' ? 'user_id' : 'id';
      if (t.some((x) => x[key] === row[key])) {
        throw { message: 'duplicate key value violates unique constraint', code: '23505' } satisfies FakeError;
      }
    }
    t.push(...made);
    return made;
  }

  deleteRows(name: string, match: Filter): Row[] {
    const t = this.table(name);
    const gone = t.filter(match);
    this.tables[name] = t.filter((r) => !match(r));
    if (name === 'bank_logins') {
      const ids = new Set(gone.map((r) => r.id));
      this.deleteRows('bank_accounts', (r) => ids.has(r.bank_login_id));
      this.tables.refresh_steps = this.table('refresh_steps').filter((r) => !ids.has(r.bank_login_id));
    }
    if (name === 'bank_accounts') {
      const ids = new Set(gone.map((r) => r.id));
      for (const acc of this.table('accounts')) {
        if (ids.has(acc.bank_account_id)) acc.bank_account_id = null;
      }
    }
    return gone;
  }
}

function project(row: Row, columns: string | null): Row {
  if (!columns || columns === '*') return { ...row };
  const out: Row = {};
  for (const c of columns.split(',').map((x) => x.trim())) out[c] = row[c];
  return out;
}

class Query implements PromiseLike<{ data: unknown; error: FakeError | null }> {
  private op: FakeOp = 'select';
  private payload: unknown;
  private columns: string | null = null;
  private returning = false;
  private filters: Filter[] = [];
  private filterLog: Array<[string, string, unknown]> = [];
  private orderBy: { col: string; asc: boolean } | null = null;
  private limitN: number | null = null;
  private mode: 'many' | 'single' | 'maybeSingle' = 'many';

  constructor(
    private readonly db: FakeSupabase,
    private readonly tableName: string,
  ) {}

  select(columns = '*'): this {
    if (this.op === 'select') this.columns = columns;
    else {
      this.columns = columns;
      this.returning = true;
    }
    return this;
  }

  insert(payload: Row | Row[]): this {
    this.op = 'insert';
    this.payload = payload;
    return this;
  }

  update(payload: Row): this {
    this.op = 'update';
    this.payload = payload;
    return this;
  }

  delete(): this {
    this.op = 'delete';
    return this;
  }

  eq(col: string, value: unknown): this {
    this.filters.push((r) => r[col] === value);
    this.filterLog.push([col, 'eq', value]);
    return this;
  }

  neq(col: string, value: unknown): this {
    this.filters.push((r) => r[col] !== value);
    this.filterLog.push([col, 'neq', value]);
    return this;
  }

  /** Compares as strings (ISO dates and timestamps sort as text). */
  gte(col: string, value: unknown): this {
    this.filters.push((r) => r[col] !== null && r[col] !== undefined && String(r[col]) >= String(value));
    this.filterLog.push([col, 'gte', value]);
    return this;
  }

  not(col: string, operator: string, value: unknown): this {
    if (operator !== 'is' || value !== null) throw new Error('fake supabase: only not(col, "is", null) is supported');
    this.filters.push((r) => r[col] !== null && r[col] !== undefined);
    this.filterLog.push([col, 'not.is', value]);
    return this;
  }

  order(col: string, opts: { ascending?: boolean } = {}): this {
    this.orderBy = { col, asc: opts.ascending !== false };
    return this;
  }

  limit(n: number): this {
    this.limitN = n;
    return this;
  }

  single(): this {
    this.mode = 'single';
    return this;
  }

  maybeSingle(): this {
    this.mode = 'maybeSingle';
    return this;
  }

  then<A = { data: unknown; error: FakeError | null }, B = never>(
    onfulfilled?: ((value: { data: unknown; error: FakeError | null }) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    const run = async () => {
      if (this.db.delayMs > 0) await new Promise((r) => setTimeout(r, this.db.delayMs));
      return this.execute();
    };
    return run().then(onfulfilled, onrejected);
  }

  private matches(row: Row): boolean {
    // RLS: only the fake user's rows are visible.
    return row.user_id === this.db.userId && this.filters.every((f) => f(row));
  }

  private execute(): { data: unknown; error: FakeError | null } {
    this.db.log.push({
      table: this.tableName,
      op: this.op,
      payload: this.payload === undefined ? undefined : structuredCloneSafe(this.payload),
      filters: this.filterLog,
    });
    const failure = this.db.takeFailure(this.tableName, this.op);
    if (failure) return { data: null, error: failure };
    if ((this.op === 'update' || this.op === 'delete') && this.filters.length === 0) {
      return { data: null, error: { message: 'UPDATE and DELETE need a filter', code: '21000' } };
    }

    let rows: Row[];
    try {
      if (this.op === 'insert') {
        const input = Array.isArray(this.payload) ? (this.payload as Row[]) : [this.payload as Row];
        if (input.some((r) => 'user_id' in r && r.user_id !== this.db.userId)) {
          return { data: null, error: { message: 'new row violates row-level security policy', code: '42501' } };
        }
        rows = this.db.insertRows(this.tableName, input);
      } else if (this.op === 'update') {
        rows = this.db.table(this.tableName).filter((r) => this.matches(r));
        for (const r of rows) Object.assign(r, this.payload as Row);
      } else if (this.op === 'delete') {
        rows = this.db.deleteRows(this.tableName, (r) => this.matches(r));
      } else {
        rows = this.db.table(this.tableName).filter((r) => this.matches(r));
      }
    } catch (e) {
      return { data: null, error: e as FakeError };
    }

    if (this.op !== 'select' && !this.returning) return { data: null, error: null };
    let out = rows.map((r) => project(r, this.columns));
    if (this.orderBy) {
      const { col, asc } = this.orderBy;
      out = [...out].sort((a, b) => {
        const x = a[col] as number | string;
        const y = b[col] as number | string;
        return x === y ? 0 : (x < y ? -1 : 1) * (asc ? 1 : -1);
      });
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

function structuredCloneSafe(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v));
}

/** Every string value the fake has ever been sent or holds, for secrecy checks. */
export function allStoredText(db: FakeSupabase): string {
  return JSON.stringify({ log: db.log, tables: db.tables });
}
