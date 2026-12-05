/**
 * A fresh install (DB_Setup.sql) must end in the same schema as an existing
 * database that ran the migration. Every schema statement in the migration,
 * apart from the migration-only steps (transaction, lock and its timeout, guard, backups,
 * VALIDATE and the row checks), must appear in DB_Setup.sql unchanged, with
 * NOT VALID removed.
 */
import { MIGRATION_FILE, SETUP_FILE, statementsOf } from '../sql-test-helpers';

const migration = statementsOf(MIGRATION_FILE);
const setup = statementsOf(SETUP_FILE);

const migrationOnly = (s: string) =>
  /^(begin|commit)$/.test(s) ||
  s.startsWith('lock table') ||
  s.startsWith('set local ') ||
  s.startsWith('do $$') ||
  s.includes('backup_20261205_') ||
  / validate constraint /.test(s);

const expected = migration.filter((s) => !migrationOnly(s)).map((s) => s.replace(/ not valid$/, ''));

describe('DB_Setup.sql matches the migration end state', () => {
  it('has something to compare', () => {
    expect(expected.length).toBeGreaterThan(40);
  });

  it.each(expected.map((s) => [s.slice(0, 90), s]))('contains: %s', (_label, stmt) => {
    expect(setup).toContain(stmt);
  });

  it('contains each statement once', () => {
    for (const stmt of expected) {
      expect(setup.filter((s) => s === stmt)).toHaveLength(1);
    }
  });

  it('carries none of the migration-only steps', () => {
    expect(setup.some((s) => s.includes('backup_20261205_'))).toBe(false);
    expect(setup.some((s) => s.startsWith('lock table') || s.startsWith('set local ') || s.startsWith('do $$'))).toBe(false);
    expect(setup.some((s) => / not valid$/.test(s) || / validate constraint /.test(s))).toBe(false);
    expect(setup.some((s) => /^(begin|commit)$/.test(s))).toBe(false);
  });

  it('keeps the original tables and policies', () => {
    for (const t of ['daily_records', 'accounts', 'fixed_deposits']) {
      expect(setup.some((s) => s.startsWith(`create table public.${t}(`))).toBe(true);
      expect(setup).toContain(`alter table public.${t} enable row level security`);
    }
    expect(setup.filter((s) => s.startsWith('create policy'))).toHaveLength(12 + 5);
  });
});
