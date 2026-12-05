/**
 * Static checks on supabase/verify_20261205_bank_refresh.sql. The script runs
 * only with psql against a disposable Postgres, which this test environment
 * does not have, so these catch the mistakes that would stop it early or make
 * it unsafe: a role the migration names but the stand-in never creates (a
 * REVOKE from a missing role is an error), and a missing refusal or rollback.
 */
import { MIGRATION_FILE, VERIFY_FILE, readRepoFile, statementsOf } from '../sql-test-helpers';

const migration = statementsOf(MIGRATION_FILE);
const verify = readRepoFile(VERIFY_FILE);

function rolesNamed(stmts: string[]): Set<string> {
  const roles = new Set<string>();
  for (const s of stmts) {
    const m = /^(?:grant|revoke) .* (?:to|from) ([a-z_,]+)$/.exec(s);
    if (m) for (const r of m[1].split(',')) roles.add(r);
  }
  roles.delete('public');
  return roles;
}

describe('verify script', () => {
  it.each([...rolesNamed(migration)])('creates role %s before loading the migration', (role) => {
    const create = verify.indexOf(`create role ${role} `);
    expect(create).toBeGreaterThan(0);
    expect(create).toBeLessThan(verify.indexOf('\\i supabase/migrations/20261205000000_bank_refresh.sql'));
  });

  it('refuses a non-empty or Supabase-like database inside its first transaction', () => {
    const begin = verify.indexOf('\nbegin;');
    const refuse = verify.indexOf("raise exception 'verify script refuses to run");
    const firstCommit = verify.indexOf('\ncommit;');
    expect(verify.indexOf('\\set ON_ERROR_STOP on')).toBeLessThan(begin);
    expect(begin).toBeGreaterThan(0);
    expect(refuse).toBeGreaterThan(begin);
    expect(refuse).toBeLessThan(firstCommit);
    expect(verify.slice(begin, refuse)).not.toMatch(/\n(create|insert|grant|alter) /);
    expect(verify).toContain("to_regclass('public.daily_records') is not null");
    expect(verify).toContain("rolname in ('supabase_admin', 'authenticator', 'anon', 'authenticated', 'service_role')");
    expect(verify).toContain("where n.nspname = 'public') then");
  });

  it('rolls back every check it makes after the migration', () => {
    const lastApply = verify.lastIndexOf('\\i supabase/migrations/20261205000000_bank_refresh.sql');
    const after = verify.slice(lastApply);
    expect(after.indexOf('\nbegin;')).toBeGreaterThan(0);
    expect(after.trimEnd().endsWith("rollback;\n\n\\echo 'VERIFY PASSED'")).toBe(true);
    expect(after.match(/\ncommit;/g)).toBeNull();
  });

  it('binds the suggested container to localhost only', () => {
    expect(verify).toContain('-p 127.0.0.1:54329:5432');
  });
});
