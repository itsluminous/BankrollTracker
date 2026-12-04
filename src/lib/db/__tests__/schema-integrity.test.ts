/**
 * Integrity gap: the original schema's child foreign keys reference only the
 * parent id, so an accounts row could carry a user_id different from its
 * daily_record's, and a fixed_deposits row a user_id different from its
 * account's. Both the migration and the fresh-install script must close it.
 *
 * It is closed with triggers, not composite foreign keys: the app reads
 * daily_records -> accounts -> fixed_deposits with PostgREST embedded selects
 * (src/hooks/use-bank-data.ts), and a second foreign key between the same two
 * tables makes those selects fail as ambiguous (PGRST201).
 */
import { MIGRATION_FILE, SETUP_FILE, repoFileExists, statementsOf } from '../sql-test-helpers';

const checks: Array<{ name: string; re: RegExp }> = [
  {
    name: 'accounts rows must match their daily record owner (function)',
    re: /^create or replace function public\.enforce_accounts_owner\(\) returns trigger language plpgsql security invoker set search_path = '' as \$\$.*select 1 from public\.daily_records d where d\.id = new\.daily_record_id and d\.user_id = new\.user_id.*raise exception/,
  },
  {
    name: 'accounts rows must match their daily record owner (trigger)',
    re: /^create trigger \w+ before insert or update of daily_record_id,user_id on public\.accounts for each row execute function public\.enforce_accounts_owner\(\)$/,
  },
  {
    name: 'fixed_deposits rows must match their account owner (function)',
    re: /^create or replace function public\.enforce_fixed_deposits_owner\(\) returns trigger language plpgsql security invoker set search_path = '' as \$\$.*select 1 from public\.accounts a where a\.id = new\.account_id and a\.user_id = new\.user_id.*raise exception/,
  },
  {
    name: 'fixed_deposits rows must match their account owner (trigger)',
    re: /^create trigger \w+ before insert or update of account_id,user_id on public\.fixed_deposits for each row execute function public\.enforce_fixed_deposits_owner\(\)$/,
  },
  {
    name: 'accounts.user_id cannot change',
    re: /^create or replace function public\.enforce_accounts_owner\(\).*if tg_op = 'UPDATE' and new\.user_id is distinct from old\.user_id then raise exception/,
  },
  {
    name: 'daily_records.user_id cannot change',
    re: /^create trigger \w+ before update of user_id on public\.daily_records for each row execute function public\.enforce_daily_records_owner\(\)$/,
  },
];

describe.each([SETUP_FILE, MIGRATION_FILE])('owner tie for child rows in %s', (file) => {
  const stmts = () => (repoFileExists(file) ? statementsOf(file) : []);

  it('file exists', () => {
    expect(repoFileExists(file)).toBe(true);
  });

  it.each(checks)('$name', ({ re }) => {
    expect(stmts().some((s) => re.test(s))).toBe(true);
  });

  it('adds no second foreign key between the embedded tables', () => {
    const extra = stmts().filter((s) =>
      /^alter table public\.(accounts|fixed_deposits) add constraint \w+ foreign key\((daily_record_id|account_id)/.test(s),
    );
    expect(extra).toEqual([]);
  });
});
