/**
 * Test-only: an in-memory stand-in for the parts of the Supabase client that
 * src/lib/db uses for refresh tables. It never touches the network. Rows are
 * stored as the database would return them (snake_case, ISO times).
 */
import type { SupabaseClient } from '@supabase/supabase-js';

type Row = Record<string, unknown>;
type Result = { data: unknown; error: unknown };

export interface FakeSupabase {
  client: SupabaseClient;
  tables: Record<string, Row[]>;
  /** Every write, for leak checks. */
  writes: Array<{ table: string; op: 'insert' | 'update'; payload: unknown }>;
  /** Makes the next N operations on a table fail. */
  failNext(table: string, times?: number): void;
  /** The next write to the table commits but its response is lost (the caller sees an error). */
  loseNextResponse(table: string): void;
  /** Every later update to the table fails with this error (a database rule refusing it). */
  refuseUpdates(table: string, error: { code: string; message: string }): void;
  /** Stop refusing updates on a table. */
  allowUpdates(table: string): void;
}

let seq = 0;
const uuid = () => {
  seq++;
  const hex = seq.toString(16).padStart(12, '0');
  return `00000000-0000-4000-8000-${hex}`;
};

export function fakeSupabase(now: () => number = () => Date.UTC(2026, 11, 5, 4, 0, 0)): FakeSupabase {
  const tables: Record<string, Row[]> = { refresh_runs: [], refresh_steps: [], bank_logins: [], bank_accounts: [] };
  const writes: FakeSupabase['writes'] = [];
  const failures = new Map<string, number>();
  const lost = new Set<string>();
  const refused = new Map<string, { code: string; message: string }>();

  const defaults = (table: string, row: Row): Row => {
    const out: Row = { ...row };
    out.id ??= uuid();
    if (table === 'refresh_runs') {
      out.status ??= 'running';
      out.started_at ??= new Date(now()).toISOString();
      out.finished_at ??= null;
    }
    if (table === 'refresh_steps') {
      out.status ??= 'pending';
      out.error_code ??= null;
      out.started_at ??= null;
      out.finished_at ??= null;
    }
    return out;
  };

  function builder(table: string) {
    let op: 'select' | 'insert' | 'update' = 'select';
    let payload: unknown = null;
    const filters: Array<[string, unknown]> = [];
    const orders: Array<{ col: string; asc: boolean }> = [];
    let limit: number | null = null;
    let single: 'single' | 'maybe' | null = null;

    const run = (): Result => {
      const left = failures.get(table) ?? 0;
      if (left > 0) {
        failures.set(table, left - 1);
        return { data: null, error: new Error(`fake ${table} failure`) };
      }
      const rows = (tables[table] ??= []);
      if (op === 'update' && refused.has(table)) return { data: null, error: refused.get(table) };
      let out: Row[];
      if (op === 'insert') {
        const items = (Array.isArray(payload) ? payload : [payload]) as Row[];
        for (const it of items) {
          if (it.id !== undefined && rows.some((r) => r.id === it.id)) {
            return { data: null, error: Object.assign(new Error('duplicate key'), { code: '23505' }) };
          }
        }
        out = items.map((it) => defaults(table, it));
        rows.push(...out);
        writes.push({ table, op, payload });
        if (lost.delete(table)) return { data: null, error: new Error(`fake ${table} response lost`) };
      } else {
        out = rows.filter((r) => filters.every(([c, v]) => r[c] === v));
        if (op === 'update') {
          out.forEach((r) => Object.assign(r, payload as Row));
          writes.push({ table, op, payload });
        }
      }
      if (orders.length) {
        const key = (v: unknown) => (typeof v === 'number' ? v : String(v));
        out = [...out].sort((a, b) => {
          for (const { col, asc } of orders) {
            const c = key(a[col]) < key(b[col]) ? -1 : key(a[col]) > key(b[col]) ? 1 : 0;
            if (c !== 0) return c * (asc ? 1 : -1);
          }
          return 0;
        });
      }
      if (limit !== null) out = out.slice(0, limit);
      const copy = out.map((r) => ({ ...r }));
      if (single === 'single') {
        return copy.length === 1 ? { data: copy[0], error: null } : { data: null, error: new Error('not exactly one row') };
      }
      if (single === 'maybe') return { data: copy[0] ?? null, error: null };
      return { data: copy, error: null };
    };

    const b = {
      select: () => b,
      insert: (p: unknown) => ((op = 'insert'), (payload = p), b),
      update: (p: unknown) => ((op = 'update'), (payload = p), b),
      eq: (c: string, v: unknown) => (filters.push([c, v]), b),
      order: (col: string, o?: { ascending?: boolean }) => (orders.push({ col, asc: o?.ascending !== false }), b),
      limit: (n: number) => ((limit = n), b),
      single: () => ((single = 'single'), b),
      maybeSingle: () => ((single = 'maybe'), b),
      then: (resolve: (r: Result) => unknown, reject: (e: unknown) => unknown) => Promise.resolve().then(run).then(resolve, reject),
    };
    return b;
  }

  const client = { from: (table: string) => builder(table), rpc: async () => ({ data: null, error: new Error('rpc not faked') }) };
  return {
    client: client as unknown as SupabaseClient,
    tables,
    writes,
    failNext(table, times = 1) {
      failures.set(table, times);
    },
    loseNextResponse(table) {
      lost.add(table);
    },
    refuseUpdates(table, error) {
      refused.set(table, error);
    },
    allowUpdates(table) {
      refused.delete(table);
    },
  };
}
