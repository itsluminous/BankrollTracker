/**
 * Static checks on the nightly purge of refresh history (no Postgres server
 * runs in this test environment). The purge must delete only refresh_runs
 * (their steps follow by cascade), never name a balance, deposit or
 * configuration table, never be callable from the API, keep at least 10 days,
 * and the schema must give a refresh_runs delete no path to any other table.
 */
import { readdirSync } from 'fs';
import { join } from 'path';
import { HISTORY_DAYS } from '@/lib/refresh/attempts';
import { REPO_ROOT, SETUP_FILE, readRepoFile, repoFileExists, statementsOf, withoutStrings } from '../sql-test-helpers';

const PURGE_MIGRATION = 'supabase/migrations/20261209000000_purge_refresh_history.sql';
const FN_PREFIX = 'create or replace function public.purge_refresh_history(';
/** Days of refresh history kept: the function's floor and the nightly job's argument. */
const KEEP_DAYS = 10;
const SCHEDULE = `select cron.schedule('purge-refresh-history','30 21 * * *',$$select public.purge_refresh_history(${KEEP_DAYS})$$)`;

/** Tables a purge DELETE may name. Nothing else, ever. */
const DELETE_ALLOWLIST = ['public.refresh_runs'];
/** Tables a purge delete may reach through foreign keys. */
const REACH_ALLOWLIST = ['refresh_runs', 'refresh_steps'];
/** Balance, deposit and configuration tables: never deleted from, never named by the purge. */
const PROTECTED = [
  'daily_records',
  'accounts',
  'fixed_deposits',
  'vault_keys',
  'bank_logins',
  'bank_accounts',
  'backup_20261205_daily_records',
  'backup_20261205_accounts',
  'backup_20261205_fixed_deposits',
  'backup_paise_20261205_accounts',
  'backup_paise_20261205_fixed_deposits',
];

const migration = () => (repoFileExists(PURGE_MIGRATION) ? statementsOf(PURGE_MIGRATION) : []);
const fnIn = (stmts: string[]) => stmts.find((s) => s.startsWith(FN_PREFIX)) ?? '';
const deleteTargets = (sql: string) =>
  [...withoutStrings(sql).matchAll(/(?<!on )\bdelete from ([^\s(;,]+)/g)].map((m) => m[1]);

// ---- foreign-key reach -------------------------------------------------------

interface Fk {
  child: string;
  parent: string;
  action: string;
}

/** Every foreign key in the given normalized statements (child table, parent table, ON DELETE action). */
function foreignKeys(stmts: string[]): Fk[] {
  const out: Fk[] = [];
  for (const s of stmts) {
    const owner = s.match(/^(?:create table|alter table)(?: if not exists| only)? (?:public\.)?(\w+)/)?.[1];
    if (!owner) continue;
    const re = /references (?:(\w+)\.)?(\w+)(?:\([^)]*\))?(?: on delete (cascade|set null(?:\([^)]*\))?|restrict|no action|set default))?/g;
    for (const m of s.matchAll(re)) {
      const schema = m[1] && m[1] !== 'public' ? `${m[1]}.` : '';
      out.push({ child: owner, parent: `${schema}${m[2]}`, action: m[3] ?? 'no action' });
    }
  }
  return out;
}

/** Tables whose rows a delete on `start` can delete (cascade) or rewrite (set null / set default). */
function deleteReach(fks: Fk[], start: string[]): { deleted: Set<string>; updated: Set<string> } {
  const deleted = new Set(start);
  const updated = new Set<string>();
  const queue = [...start];
  while (queue.length) {
    const t = queue.shift() as string;
    for (const fk of fks.filter((f) => f.parent === t)) {
      if (fk.action === 'cascade' && !deleted.has(fk.child)) {
        deleted.add(fk.child);
        queue.push(fk.child);
      } else if (fk.action.startsWith('set ')) {
        updated.add(fk.child);
      }
    }
  }
  return { deleted, updated };
}

const SQL_FILES = [
  SETUP_FILE,
  ...readdirSync(join(REPO_ROOT, 'supabase', 'migrations'))
    .filter((f) => f.endsWith('.sql'))
    .map((f) => `supabase/migrations/${f}`),
];
const allStatements = () => SQL_FILES.flatMap((f) => statementsOf(f));
const isDeleteTrigger = (s: string) =>
  /^create (or replace )?(constraint )?trigger \w+ (before|after|instead of) [^]*?\bdelete\b[^]*? on /.test(s);

// ---- tests ---------------------------------------------------------------------

describe('purge migration: shape', () => {
  it('exists', () => {
    expect(repoFileExists(PURGE_MIGRATION)).toBe(true);
  });

  it('runs in one transaction behind a guard', () => {
    const s = migration();
    expect(s[0]).toBe('begin');
    expect(s[s.length - 1]).toBe('commit');
    expect(s.filter((x) => /^(begin|commit|rollback|start transaction|end)$/.test(x))).toHaveLength(2);
    expect(s[1]).toMatch(/^do \$\$ begin if current_setting\('server_version_num'\)::integer < 150000/);
    expect(s[1]).toContain("to_regclass('public.refresh_runs') is null");
    expect(s[1]).toContain("from pg_available_extensions where name = 'pg_cron'");
  });

  it('refuses a live schema with a foreign key into refresh history or a trigger on its deletes or step updates', () => {
    const g = migration()[1];
    expect(g).toContain(
      "from pg_constraint c where c.contype = 'f' and c.confrelid in(to_regclass('public.refresh_runs'),to_regclass('public.refresh_steps')) and c.conrelid not in(to_regclass('public.refresh_runs'),to_regclass('public.refresh_steps'))",
    );
    expect(g).toContain("where t.tgrelid in(to_regclass('public.refresh_runs'),to_regclass('public.refresh_steps')) and not t.tgisinternal and(t.tgtype & 8) <> 0");
    expect(g).toContain(
      "where t.tgrelid = to_regclass('public.refresh_steps') and not t.tgisinternal and(t.tgtype & 16) <> 0 and t.tgname <> 'refresh_steps_retry_of_matches_parent'",
    );
    // The missing-table check comes first, so the NOT IN lists never hold a null.
    expect(g.indexOf("to_regclass('public.refresh_runs') is null")).toBeLessThan(g.indexOf('from pg_constraint'));
  });

  it('enables pg_cron the way Supabase documents it', () => {
    expect(migration()).toContain('create extension if not exists pg_cron with schema pg_catalog');
  });

  it('defines the purge function as the caller, with an empty search_path', () => {
    expect(fnIn(migration())).toMatch(
      /^create or replace function public\.purge_refresh_history\(p_keep_days integer default 10\) returns jsonb language plpgsql security invoker set search_path = '' as \$\$/,
    );
  });

  it('cannot be called through the API', () => {
    expect(migration()).toContain(
      'revoke all on function public.purge_refresh_history(integer) from public,anon,authenticated,service_role',
    );
    expect(migration().some((s) => /^grant .*purge_refresh_history/.test(s))).toBe(false);
  });

  it('refuses to keep fewer than 10 days', () => {
    expect(fnIn(migration())).toContain(`if p_keep_days is null or p_keep_days < ${KEEP_DAYS} or p_keep_days > 3650 then raise exception`);
  });

  it('schedules one nightly job that keeps 10 days', () => {
    const jobs = migration().filter((s) => s.startsWith('select cron.schedule('));
    expect(jobs).toEqual([SCHEDULE]);
  });

  it('keeps every ancestor of a young run (a parent delete cascades to its retries)', () => {
    const f = fnIn(migration());
    expect(f).toContain('with recursive keep as(');
    expect(f).toContain('join keep k on p.id = k.parent_run_id and p.user_id = k.user_id');
    expect(f).toContain('and not exists(select 1 from keep k where k.id = r.id and k.user_id = r.user_id)');
    expect(f).toContain('where r.started_at < v_cutoff and r.record_date < v_cutoff_date');
  });

  it('drops only the refresh-steps backup the owner approved, and no balance backup', () => {
    const code = withoutStrings(migration().join(';\n'));
    expect(code.match(/\bdrop\b/g) ?? []).toHaveLength(1);
    expect(migration()).toContain('drop table if exists public.backup_paise_20261205_refresh_steps');
    expect(code).not.toMatch(/\btruncate\b/);
  });
});

describe('purge deletes only from the allowlist', () => {
  it.each([PURGE_MIGRATION, SETUP_FILE])('%s: every DELETE in the purge function targets the allowlist', (file) => {
    const targets = deleteTargets(fnIn(statementsOf(file)));
    expect(targets.length).toBeGreaterThan(0);
    expect(targets.filter((t) => !DELETE_ALLOWLIST.includes(t))).toEqual([]);
  });

  it('the function body runs no dynamic SQL and writes nothing but its one DELETE', () => {
    const body = withoutStrings(fnIn(migration()).replace(/^.*? as \$\$/, ''));
    expect(body).not.toContain('"');
    expect(body).not.toMatch(/\b(execute|perform|call|update|insert|merge|truncate|copy|drop|alter|grant)\b/);
    expect(new Set(body.match(/\bpublic\.\w+/g))).toEqual(new Set(['public.refresh_runs']));
    expect(body).not.toMatch(/\b(auth|storage|cron)\./);
    const qualifiers = new Set([...body.matchAll(/\b([a-z_]\w*)\.[a-z_]/g)].map((m) => m[1]));
    expect([...qualifiers].filter((q) => !['public', 'r', 'p', 'k'].includes(q))).toEqual([]);
  });

  it('the migration has no DELETE outside the function', () => {
    const outside = migration().filter((s) => !s.startsWith(FN_PREFIX));
    expect(outside.flatMap((s) => deleteTargets(s))).toEqual([]);
  });

  it.each(PROTECTED)('the purge never names %s', (table) => {
    const body = withoutStrings(fnIn(migration()));
    const sched = migration().filter((s) => s.startsWith('select cron.'));
    expect(body).not.toMatch(new RegExp(`\\b${table}\\b`));
    for (const s of sched) expect(s).not.toMatch(new RegExp(`\\b${table}\\b`));
  });

  it('the purge never touches auth or storage', () => {
    const body = withoutStrings(fnIn(migration()));
    expect(body).not.toMatch(/\bauth\./);
    expect(body).not.toMatch(/\bstorage\./);
  });
});

describe('a refresh_runs delete reaches no balance, deposit or configuration row', () => {
  const fks = foreignKeys(allStatements());

  it('finds the schema foreign keys', () => {
    expect(fks.length).toBeGreaterThanOrEqual(15);
    expect(fks).toContainEqual({ child: 'refresh_steps', parent: 'refresh_runs', action: 'cascade' });
  });

  it('reaches only refresh_runs and refresh_steps', () => {
    const { deleted, updated } = deleteReach(fks, ['refresh_runs']);
    expect([...deleted].sort()).toEqual(REACH_ALLOWLIST);
    expect([...updated].filter((t) => !REACH_ALLOWLIST.includes(t))).toEqual([]);
  });

  it('no protected table has a foreign key into refresh_runs or refresh_steps', () => {
    expect(fks.filter((f) => REACH_ALLOWLIST.includes(f.parent) && !REACH_ALLOWLIST.includes(f.child))).toEqual([]);
  });

  it('no trigger fires on DELETE anywhere', () => {
    const delTriggers = allStatements().filter((s) => isDeleteTrigger(s));
    expect(delTriggers).toEqual([]);
  });

  it('the parsers catch a planted FK without a column list and a planted constraint trigger', () => {
    const fk = foreignKeys(['alter table public.accounts add constraint x foreign key(y) references public.refresh_runs on delete cascade']);
    expect(deleteReach([...fks, ...fk], ['refresh_runs']).deleted.has('accounts')).toBe(true);
    expect(isDeleteTrigger('create constraint trigger t after delete on public.refresh_runs for each row execute function f()')).toBe(true);
  });

  it('the check catches a planted cascade into a balance table', () => {
    const planted = [...fks, { child: 'accounts', parent: 'refresh_runs', action: 'cascade' }];
    const { deleted } = deleteReach(planted, ['refresh_runs']);
    expect(deleted.has('accounts')).toBe(true);
    expect(deleted.has('fixed_deposits')).toBe(true);
  });
});

describe('the purge window stays clear of what the app still reads', () => {
  it('the login history window (record date, the day after, HISTORY_DAYS - 1 before) is inside the kept days', () => {
    expect(HISTORY_DAYS + 1).toBeLessThan(KEEP_DAYS);
  });
});

describe('DB_Setup.sql matches the purge migration end state', () => {
  const migrationOnly = (s: string) =>
    /^(begin|commit)$/.test(s) || s.startsWith('do $$') || s.includes('backup_paise_20261205_');
  const expected = () => migration().filter((s) => !migrationOnly(s));
  const setup = statementsOf(SETUP_FILE);

  it('has something to compare', () => {
    expect(expected()).toHaveLength(4);
  });

  it('contains each statement once', () => {
    for (const stmt of expected()) expect(setup.filter((s) => s === stmt)).toHaveLength(1);
  });

  it('names the purge and cron nowhere else, in any SQL file', () => {
    const own = [fnIn(migration()), 'revoke all on function public.purge_refresh_history(integer) from public,anon,authenticated,service_role', SCHEDULE];
    const naming = allStatements().filter((s) => /purge_refresh_history|\bcron\./.test(s));
    expect(naming.filter((s) => !own.includes(s))).toEqual([]);
  });

  it('carries no backup drop', () => {
    expect(setup.some((s) => s.includes('backup_paise_20261205_'))).toBe(false);
  });
});

describe('purge verify script', () => {
  const VERIFY = 'supabase/verify_20261209_purge_refresh_history.sql';
  const text = () => (repoFileExists(VERIFY) ? readRepoFile(VERIFY) : '');

  it('starts with the paise verify script, which refuses any non-empty or Supabase-like database', () => {
    const lines = text().split('\n').filter((l) => l.trim() && !l.startsWith('--'));
    expect(lines.slice(0, 2)).toEqual(['\\set ON_ERROR_STOP on', '\\i supabase/verify_20261205_paise_followup.sql']);
  });

  it('checks every planted case and ends by printing the pass line', () => {
    expect(text()).toContain('FAIL runs:');
    expect(text()).toContain('FAIL protected:');
    expect(text()).toContain('FAIL guard:');
    expect(text()).toContain('FAIL trigger guard:');
    expect(text()).toContain('FAIL count:');
    expect(text()).toContain('FAIL retry_of:');
    expect(text()).not.toMatch(/ON_ERROR_STOP off\s*\n(?:\\echo[^\n]*\n)?select public\.purge_refresh_history/);
    expect(text().trim().endsWith("\\echo 'PURGE VERIFY PASSED'")).toBe(true);
  });
});
