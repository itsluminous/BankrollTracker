/**
 * Static checks on the bank refresh migration. No Postgres server runs in this
 * test environment, so these read the SQL as text (comments removed,
 * lowercased, whitespace collapsed) and check the properties the migration
 * must have: additive only, backups first, RLS on every new table, no
 * plaintext secret columns, and a narrowly scoped upsert function.
 */
import { MIGRATION_FILE, firstIndex, statementsOf, withoutStrings } from '../sql-test-helpers';

const stmts = statementsOf(MIGRATION_FILE);
const all = stmts.join(';\n');
const code = withoutStrings(all);

const OLD_TABLES = ['daily_records', 'accounts', 'fixed_deposits'];
const NEW_TABLES = ['vault_keys', 'bank_logins', 'bank_accounts', 'refresh_runs', 'refresh_steps'];
const BACKUPS = OLD_TABLES.map((t) => `backup_20261205_${t}`);

const OWNER_POLICY =
  /for all to authenticated using\(\(select auth\.uid\(\)\) = user_id\) with check\(\(select auth\.uid\(\)\) = user_id\)$/;

const FN_RE = /^create or replace function public\.upsert_daily_snapshot\(/;
const fnIndex = firstIndex(stmts, FN_RE);
const fnStmt = stmts[fnIndex] ?? '';
const fnBody = (/\$\$(.*)\$\$/.exec(fnStmt) ?? ['', ''])[1];

const guardIndex = firstIndex(
  stmts,
  /^do \$\$.*is distinct from.*raise exception 'bank_refresh migration aborted: % accounts rows and % fixed_deposits rows/,
);

/** Split a create table body into column/constraint definitions. */
function tableDefs(table: string): string[] {
  const stmt = stmts.find((s) => s.startsWith(`create table public.${table}(`));
  if (!stmt) return [];
  const body = stmt.slice(stmt.indexOf('(') + 1, stmt.lastIndexOf(')'));
  const defs: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of body) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      defs.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) defs.push(cur.trim());
  return defs;
}

describe('bank refresh migration: shape', () => {
  it('runs in one transaction', () => {
    expect(stmts[0]).toBe('begin');
    expect(stmts[stmts.length - 1]).toBe('commit');
    expect(stmts.filter((s) => /^(begin|commit|rollback|start transaction|end)$/.test(s))).toHaveLength(2);
  });

  it('stops on Postgres older than 15, then locks the existing tables', () => {
    expect(stmts[1]).toMatch(/^do \$\$ begin if current_setting\('server_version_num'\)::integer < 150000 then raise exception/);
    expect(stmts[2]).toBe("set local lock_timeout = '10s'");
    expect(stmts[3]).toBe(
      'lock table public.daily_records,public.accounts,public.fixed_deposits in access exclusive mode',
    );
  });

  it('contains no DROP or TRUNCATE', () => {
    expect(code).not.toMatch(/\bdrop\b/);
    // TRUNCATE may only appear as a privilege being revoked.
    expect(stmts.filter((s) => /\btruncate\b/.test(withoutStrings(s)) && !s.startsWith('revoke '))).toEqual([]);
  });

  it('has exactly one DELETE, the scoped FD replace inside the function', () => {
    const deletes = code.match(/(?<!on )\bdelete\b/g) ?? [];
    expect(deletes).toHaveLength(1);
    expect(fnBody).toContain(
      'delete from public.fixed_deposits where account_id = v_account_id and user_id = v_uid;',
    );
  });

  it('runs the owner guard before any table, constraint or trigger is created', () => {
    expect(guardIndex).toBe(4);
    expect(guardIndex).toBeLessThan(firstIndex(stmts, /^create trigger/));
    expect(guardIndex).toBeLessThan(firstIndex(stmts, /^create table/));
    expect(guardIndex).toBeLessThan(firstIndex(stmts, /add constraint/));
  });

  it.each(OLD_TABLES)('backs up %s before altering any existing table', (t) => {
    const backup = firstIndex(stmts, new RegExp(`^create table public\\.backup_20261205_${t} as table public\\.${t}$`));
    const firstAlter = firstIndex(stmts, /^alter table public\.(daily_records|accounts|fixed_deposits) /);
    expect(backup).toBeGreaterThan(guardIndex);
    expect(firstAlter).toBeGreaterThan(backup);
  });

  it('compares every table with its backup after the function, before commit', () => {
    const check = firstIndex(stmts, /^do \$\$.*row counts differ from the backups/);
    expect(check).toBeGreaterThan(fnIndex);
    expect(check).toBe(stmts.length - 2);
    for (const t of OLD_TABLES) {
      expect(stmts[check]).toContain(`from public.backup_20261205_${t} except select`);
    }
  });

  it('unlinks, never blocks, when a bank account is deleted', () => {
    expect(stmts).toContain(
      'alter table public.accounts add constraint accounts_bank_account_owner_fkey foreign key(bank_account_id,user_id) references public.bank_accounts(id,user_id) on delete set null(bank_account_id)',
    );
  });

  it('every function runs as the caller with an empty search_path', () => {
    const fns = stmts.filter((s) => s.startsWith('create or replace function'));
    expect(fns).toHaveLength(4);
    for (const f of fns) expect(f).toMatch(/ language plpgsql security invoker set search_path = '' as \$\$/);
  });

  it('defaults accounts.source to manual so existing rows read as manual', () => {
    expect(stmts).toContain("alter table public.accounts add column if not exists source text not null default 'manual'");
    expect(stmts).toContain(
      "alter table public.accounts add constraint accounts_source_check check(source in('manual','refresh','carried'))",
    );
  });
});

describe('bank refresh migration: row level security', () => {
  const created = stmts
    .map((s) => /^create table public\.(\w+)/.exec(s)?.[1])
    .filter((t): t is string => Boolean(t));

  it('creates exactly the five new tables and the three backups', () => {
    expect([...created].sort()).toEqual([...NEW_TABLES, ...BACKUPS].sort());
  });

  it.each(NEW_TABLES)('%s has RLS and one owner-only policy for authenticated', (t) => {
    expect(stmts).toContain(`alter table public.${t} enable row level security`);
    const policies = stmts.filter((s) => new RegExp(`^create policy "[^"]+" on public\\.${t} `).test(s));
    expect(policies).toHaveLength(1);
    expect(policies[0]).toMatch(OWNER_POLICY);
    expect(stmts).toContain(`revoke all on table public.${t} from anon`);
    expect(stmts).toContain(`revoke truncate,references,trigger on table public.${t} from authenticated`);
  });

  it.each(NEW_TABLES)('%s user_id is not null and tied to auth.users', (t) => {
    const def = tableDefs(t).find((d) => d.startsWith('user_id '));
    expect(def).toMatch(/default auth\.uid\(\) references auth\.users\(id\) on delete cascade/);
    if (t !== 'vault_keys') expect(def).toMatch(/not null/);
  });

  it('revokes TRUNCATE, REFERENCES and TRIGGER on the original tables from the API roles', () => {
    expect(stmts).toContain(
      'revoke truncate,references,trigger on table public.daily_records,public.accounts,public.fixed_deposits from anon,authenticated',
    );
  });

  it('every policy in the file is an owner-only policy', () => {
    const policies = stmts.filter((s) => s.startsWith('create policy'));
    expect(policies).toHaveLength(NEW_TABLES.length);
    for (const p of policies) expect(p).toMatch(OWNER_POLICY);
  });

  it.each(BACKUPS)('%s has RLS, no policy and no API grants', (b) => {
    expect(stmts).toContain(`alter table public.${b} enable row level security`);
    expect(stmts).toContain(`revoke all on table public.${b} from public,anon,authenticated,service_role`);
    expect(stmts.some((s) => s.startsWith('create policy') && s.includes(`public.${b} `))).toBe(false);
    expect(stmts.some((s) => s.startsWith('grant') && s.includes(b))).toBe(false);
  });

  it('child tables reference their parents by (id, user_id)', () => {
    const fk = (t: string, cols: string, parent: string) =>
      tableDefs(t).some((d) =>
        new RegExp(`foreign key\\(${cols},user_id\\) references public\\.${parent}\\(id,user_id\\)`).test(d),
      );
    expect(fk('bank_accounts', 'bank_login_id', 'bank_logins')).toBe(true);
    expect(fk('refresh_runs', 'parent_run_id', 'refresh_runs')).toBe(true);
    expect(fk('refresh_steps', 'run_id', 'refresh_runs')).toBe(true);
    expect(fk('refresh_steps', 'bank_login_id', 'bank_logins')).toBe(true);
    // A step's account must belong to the step's own login.
    expect(
      tableDefs('refresh_steps').some((d) =>
        /foreign key\(bank_account_id,bank_login_id,user_id\) references public\.bank_accounts\(id,bank_login_id,user_id\)/.test(d),
      ),
    ).toBe(true);
  });
});

describe('bank refresh migration: secrets', () => {
  const SENSITIVE = /(password|username|secret|otp|captcha|html|token|pin)/;

  it.each(['vault_keys', 'bank_logins'])('%s keeps sensitive values only as bytea', (t) => {
    const cols = tableDefs(t).filter((d) => !d.startsWith('constraint '));
    expect(cols.length).toBeGreaterThan(0);
    for (const def of cols) {
      const [name, type] = def.split(' ');
      if (SENSITIVE.test(name)) expect(type).toBe('bytea');
    }
  });

  it('vault_keys and bank_logins hold no text column apart from names and modes', () => {
    const textCols = ['vault_keys', 'bank_logins'].flatMap((t) =>
      tableDefs(t).filter((d) => !d.startsWith('constraint ') && d.split(' ')[1] === 'text').map((d) => d.split(' ')[0]),
    );
    expect(textCols.sort()).toEqual(['bank', 'holder_name', 'kdf', 'login_mode']);
  });

  it('stores ciphertext with 12-byte IVs and room for header and tag', () => {
    for (const iv of ['username_iv', 'password_iv', 'wrap_iv']) {
      expect(all).toContain(`check(octet_length(${iv}) = 12)`);
    }
    expect(all).toContain('check(octet_length(username_ct) between 17 and 1024)');
    expect(all).toContain('check(octet_length(password_ct) between 17 and 1024)');
    expect(all).toContain('check(octet_length(wrapped_dek) between 17 and 256)');
    expect(all).toContain('check(octet_length(salt) between 16 and 64)');
    expect(all).toContain('check(iterations >= 600000)');
  });

  it('stores no plaintext fragment of a username (no hint column)', () => {
    expect(all).not.toContain('username_hint');
  });

  it('has no key_version column (it is a header byte inside each ciphertext)', () => {
    expect(all).not.toContain('key_version');
  });

  it('limits refresh_steps.error_code to a short code, never page text', () => {
    expect(tableDefs('refresh_steps').find((d) => d.startsWith('error_code '))).toContain("'^[a-z_]{1,40}$'");
  });

  it('no new table has a column for page HTML, OTP or CAPTCHA answers', () => {
    for (const t of NEW_TABLES) {
      for (const def of tableDefs(t)) {
        expect(def.split(' ')[0]).not.toMatch(/(html|otp|captcha|answer|page)/);
      }
    }
  });
});

describe('upsert_daily_snapshot', () => {
  it('exists once and runs as the caller with an empty search_path', () => {
    expect(stmts.filter((s) => FN_RE.test(s))).toHaveLength(1);
    expect(fnStmt).toContain('returns jsonb language plpgsql security invoker set search_path = \'\' as $$');
    expect(code).not.toMatch(/security definer/);
  });

  it('uses no dynamic SQL', () => {
    expect(withoutStrings(fnBody)).not.toMatch(/\bexecute\b/);
    expect(withoutStrings(fnBody)).not.toMatch(/\bformat\(/);
  });

  it('refuses an anonymous caller first', () => {
    expect(fnBody).toMatch(/^ declare v_uid uuid := auth\.uid\(\);/);
    expect(fnBody).toMatch(/begin if v_uid is null then raise exception/);
  });

  it('scopes every write to the caller', () => {
    expect(fnBody).toContain('values(v_uid,p_date)');
    expect(fnBody).toContain('where a.id = v_account_id and a.user_id = v_uid returning a.bank_account_id into v_linked;');
    expect(fnBody).toContain('values(v_account_id,v_uid,');
    expect(fnBody).toContain('where d.user_id = v_uid and d.record_date = p_date for no key update;');
  });

  it('locks the day without blocking the app\'s child inserts', () => {
    expect(fnBody).toContain('where d.user_id = v_uid and d.record_date = p_date for no key update;');
  });

  it('refuses to rename a linked row into another row of the day', () => {
    expect(fnBody).toContain("raise exception 'upsert_daily_snapshot: another row for this day already has this bank name and number'");
  });

  it('refuses a name match linked to a different bank account', () => {
    expect(fnBody).toContain('if v_bank_account_id is not null and v_linked is not null and v_linked <> v_bank_account_id then raise exception');
  });

  it('refuses the same account twice in one call', () => {
    expect(fnBody).toContain('if v_account_id = any(v_seen) then raise exception');
    expect(fnBody).toContain("raise exception 'upsert_daily_snapshot: an account appears more than once in p_accounts'");
  });

  it('caps the payload size', () => {
    expect(fnBody).toContain('octet_length(p_accounts::text) > 262144');
    expect(fnBody).toContain('jsonb_array_length(p_accounts) > 50');
    expect(fnBody).toContain("jsonb_array_length(v_item -> 'fds') > 100");
  });

  it('only replaces FDs when the payload carries an fds key', () => {
    const guard = fnBody.indexOf("if v_item ? 'fds' then");
    const del = fnBody.indexOf('delete from public.fixed_deposits');
    expect(guard).toBeGreaterThan(0);
    expect(del).toBeGreaterThan(guard);
  });

  it('refuses a day that vanished between insert and lock', () => {
    expect(fnBody).toContain("if v_record_id is null then raise exception");
  });

  it('turns a bad FD date into its own error, never the value', () => {
    expect(fnBody).toMatch(/v_maturity :=\(v_fd ->> 'maturity_date'\)::date; exception when invalid_datetime_format or datetime_field_overflow then raise exception/);
  });

  it('checks names are strings of at most 200 characters', () => {
    expect(fnBody).toContain("jsonb_typeof(v_item -> 'holder_name') is distinct from 'string'");
    expect(fnBody).toContain('char_length(v_account_number) > 200');
  });

  it('matches manual rows ignoring spaces and bank-name case', () => {
    expect(fnBody).toContain('and lower(btrim(a.bank_name)) = lower(v_bank_name) and btrim(a.account_number) = v_account_number');
  });

  it('reports the link the row actually has', () => {
    expect(fnBody).toContain('returning a.bank_account_id into v_linked;');
    expect(fnBody).toContain("'bank_account_id',v_linked");
  });

  it('raises on an ambiguous manual match instead of picking one', () => {
    expect(fnBody).toContain('select a.id,a.bank_account_id into strict v_account_id,v_linked');
    expect(fnBody).toMatch(/when too_many_rows then raise exception/);
  });

  it('is executable by authenticated only', () => {
    expect(stmts).toContain('revoke all on function public.upsert_daily_snapshot(date,jsonb) from public,anon');
    expect(stmts).toContain('grant execute on function public.upsert_daily_snapshot(date,jsonb) to authenticated');
    expect(stmts.filter((s) => s.startsWith('grant'))).toHaveLength(1);
  });
});
