/**
 * Static checks on the paise follow-up migration (no Postgres server runs in
 * this test environment; the behaviour is proven by
 * supabase/verify_20261205_paise_followup.sql on a throwaway Postgres 16).
 * The migration must be additive, back up what it rewrites before changing
 * it, keep the old amount columns, and match DB_Setup.sql's fresh install.
 */
import { firstIndex, readRepoFile, statementsOf, withoutStrings } from '../sql-test-helpers';

const MIGRATION = 'supabase/migrations/20261205120000_paise_followup.sql';
const VERIFY = 'supabase/verify_20261205_paise_followup.sql';
const stmts = statementsOf(MIGRATION);
const code = withoutStrings(stmts.join(';\n'));
const setup = statementsOf('DB_Setup.sql');

const REWRITTEN = ['accounts', 'fixed_deposits', 'refresh_steps'];
const fn = (name: string) => stmts.find((s) => s.startsWith(`create or replace function public.${name}(`)) ?? '';

describe('paise migration: shape', () => {
  it('runs in one transaction', () => {
    expect(stmts[0]).toBe('begin');
    expect(stmts[stmts.length - 1]).toBe('commit');
    expect(stmts.filter((s) => /^(begin|commit|rollback|start transaction|end)$/.test(s))).toHaveLength(2);
  });

  it('stops unless Postgres 15+, the first migration applied and this one not, then locks', () => {
    expect(stmts[1]).toMatch(/^do \$\$ begin if current_setting\('server_version_num'\)::integer < 150000/);
    // The first migration's tables and function, not its backups (which may be dropped once no longer needed).
    expect(stmts[1]).toContain("to_regprocedure('public.upsert_daily_snapshot(date,jsonb)') is null");
    expect(stmts[1]).not.toContain('backup_20261205_');
    expect(stmts[1]).toContain("'paise migration is already applied. Nothing was changed.'");
    expect(stmts[2]).toBe("set local lock_timeout = '10s'");
    expect(stmts[3]).toBe('lock table public.accounts,public.fixed_deposits,public.bank_logins,public.refresh_steps in access exclusive mode');
    expect(stmts[4]).toMatch(/^do \$\$.*not between -92233720368547758 and 92233720368547758/);
  });

  it('contains no DROP, TRUNCATE or ALTER ... TYPE, and only the function\'s scoped DELETE', () => {
    expect(code).not.toMatch(/\bdrop\b/);
    expect(code).not.toMatch(/\btruncate\b/);
    expect(code).not.toMatch(/ type /);
    expect(code.match(/(?<!on )\bdelete\b/g) ?? []).toHaveLength(1);
    expect(fn('upsert_daily_snapshot')).toContain('delete from public.fixed_deposits where account_id = v_account_id and user_id = v_uid;');
  });

  it.each(REWRITTEN)('backs up %s, locked down, before changing it', (t) => {
    const backup = firstIndex(stmts, new RegExp(`^create table public\\.backup_paise_20261205_${t} as table public\\.${t}$`));
    const firstChange = firstIndex(stmts, new RegExp(`^(alter table|update) public\\.${t} `));
    expect(backup).toBeGreaterThan(4);
    expect(firstChange).toBeGreaterThan(backup);
    expect(stmts).toContain(`alter table public.backup_paise_20261205_${t} enable row level security`);
    expect(stmts).toContain(`revoke all on table public.backup_paise_20261205_${t} from public,anon,authenticated,service_role`);
  });

  it('fills paise as exactly 100 times rupees and keeps the rupee columns, tied by a check', () => {
    expect(stmts).toContain('update public.accounts set balance_paise = balance * 100');
    expect(stmts).toContain('update public.fixed_deposits set principal_paise = principal * 100');
    expect(stmts).toContain('alter table public.accounts add constraint accounts_balance_matches_paise check(balance = round(balance_paise::numeric / 100))');
    expect(stmts).toContain(
      'alter table public.fixed_deposits add constraint fixed_deposits_principal_matches_paise check(principal = round(principal_paise::numeric / 100))',
    );
    expect(stmts).toContain(
      'create trigger accounts_balance_paise_sync before insert or update of balance,balance_paise on public.accounts for each row execute function public.sync_accounts_balance()',
    );
    expect(stmts).toContain(
      'create trigger fixed_deposits_principal_paise_sync before insert or update of principal,principal_paise on public.fixed_deposits for each row execute function public.sync_fixed_deposits_principal()',
    );
    expect(code).not.toMatch(/alter table public\.(accounts|fixed_deposits) (alter|rename|drop) column (balance|principal)\b/);
  });

  it('adds step order and a retry link tied to the same step of the parent run', () => {
    expect(stmts).toContain('alter table public.refresh_steps add constraint refresh_steps_run_order_key unique(run_id,step_order)');
    expect(stmts).toContain(
      'alter table public.refresh_steps add constraint refresh_steps_retry_of_owner_fkey foreign key(retry_of,user_id) references public.refresh_steps(id,user_id) on delete set null(retry_of)',
    );
    const retry = fn('enforce_refresh_step_retry_of');
    expect(retry).toContain('join public.refresh_runs r on r.parent_run_id = p.run_id and r.user_id = p.user_id');
    expect(retry).toContain('and p.kind = new.kind');
  });

  it('adds the login cap with a raise rule that binds every caller', () => {
    for (const c of ['login_mode_cap', 'login_cap_reason', 'login_cap_set_at', 'login_cap_blocked_until']) {
      expect(stmts.some((s) => s.startsWith(`alter table public.bank_logins add column ${c} `))).toBe(true);
    }
    const cap = fn('enforce_bank_login_cap');
    expect(cap).toContain("errcode = 'BR001'");
    expect(cap).toContain("now() + interval '30 days'");
    // Shortening is judged in whole milliseconds with 1 ms of slack for client time parsing.
    expect(cap).toContain("date_trunc('milliseconds',new.login_cap_blocked_until) < date_trunc('milliseconds',old.login_cap_blocked_until) - interval '1 millisecond'");
    // A write inside the slack keeps the stored end, so the slack cannot add up.
    expect(cap).toContain("if old.login_cap_blocked_until > now() then new.login_cap_blocked_until := greatest(new.login_cap_blocked_until,old.login_cap_blocked_until); end if; return new;");
    // A lowered cap's cool-off is floored on the database clock.
    expect(cap).toContain("if v_new_rank < v_old_rank then new.login_cap_blocked_until := greatest(new.login_cap_blocked_until,date_trunc('milliseconds',now()) + interval '7 days'); end if;");
    expect(stmts).toContain(
      'create trigger bank_logins_cap_rules before insert or update of login_mode_cap,login_cap_blocked_until on public.bank_logins for each row execute function public.enforce_bank_login_cap()',
    );
    // RLS on bank_logins is the first migration's owner-only policy; no policy or grant is added or widened.
    expect(stmts.filter((s) => /^(create policy|grant |alter default privileges)/.test(s))).toEqual([]);
  });

  it('keeps upsert_daily_snapshot\'s signature, so its grants stay', () => {
    expect(fn('upsert_daily_snapshot')).toMatch(/^create or replace function public\.upsert_daily_snapshot\(p_date date,p_accounts jsonb\) returns jsonb /);
    expect(fn('upsert_daily_snapshot')).toContain("v_balance_paise :=(v_item ->> 'balance')::bigint * 100;");
  });

  it('every function runs as the caller with an empty search_path', () => {
    const fns = stmts.filter((s) => s.startsWith('create or replace function'));
    expect(fns).toHaveLength(5);
    for (const f of fns) expect(f).toMatch(/ language plpgsql security invoker set search_path = '' as \$\$/);
  });

  it('checks every old row and every paise value before commit', () => {
    const check = stmts[stmts.length - 2];
    expect(check).toMatch(/^do \$\$/);
    for (const t of REWRITTEN) expect(check).toContain(`from public.backup_paise_20261205_${t} except select`);
    expect(check).toContain('where a.balance_paise is distinct from b.balance * 100');
    expect(check).toContain('where f.principal_paise is distinct from b.principal * 100');
  });
});

describe('DB_Setup.sql matches the paise migration end state', () => {
  const migrationOnly = (s: string) =>
    /^(begin|commit)$/.test(s) ||
    s.startsWith('lock table') ||
    s.startsWith('set local ') ||
    s.startsWith('do $$') ||
    s.startsWith('update public.') ||
    s.includes('backup_paise_20261205_');
  const expected = stmts.filter((s) => !migrationOnly(s));

  it('has something to compare', () => {
    expect(expected.length).toBeGreaterThanOrEqual(30);
  });

  it.each(expected.map((s) => [s.slice(0, 90), s]))('contains once: %s', (_label, stmt) => {
    expect(setup.filter((s) => s === stmt)).toHaveLength(1);
  });

  it('runs the paise section after the bank refresh section', () => {
    const firstFn = setup.findIndex((s) => s.startsWith('create or replace function public.upsert_daily_snapshot('));
    const paiseFn = setup.indexOf(stmts.find((s) => s.startsWith('create or replace function public.upsert_daily_snapshot(')) ?? '');
    expect(firstFn).toBeGreaterThan(0);
    expect(paiseFn).toBeGreaterThan(firstFn);
    expect(setup.indexOf('alter table public.accounts add column balance_paise bigint')).toBeGreaterThan(
      setup.indexOf("alter table public.accounts add column if not exists source text not null default 'manual'"),
    );
  });
});

describe('paise verify script', () => {
  const verify = readRepoFile(VERIFY);

  it('starts with the first verify script, which refuses any non-empty or Supabase-like database', () => {
    const lines = verify.split('\n').filter((l) => l.trim() && !l.startsWith('--'));
    expect(lines[0]).toBe('\\set ON_ERROR_STOP on');
    expect(lines[1]).toBe('\\i supabase/verify_20261205_bank_refresh.sql');
  });

  it('rolls back every check it makes after the last apply', () => {
    const lastApply = verify.lastIndexOf('\\i supabase/migrations/20261205120000_paise_followup.sql');
    const after = verify.slice(verify.indexOf('\nbegin;', lastApply + 70));
    expect(after.trimEnd().endsWith("rollback;\n\n\\echo 'PAISE VERIFY PASSED'")).toBe(true);
    expect(after.match(/\ncommit;/g)).toBeNull();
  });

  it('binds the suggested container to localhost only', () => {
    expect(verify).toContain('-p 127.0.0.1:54329:5432');
  });
});
