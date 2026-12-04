/**
 * Integrity gap: the original schema's child foreign keys reference only the
 * parent id, so an accounts row could carry a user_id different from its
 * daily_record's, and a fixed_deposits row a user_id different from its
 * account's. These checks require composite (id, user_id) keys that tie each
 * child row to its parent's owner, in both the migration and the fresh-install
 * script.
 */
import { MIGRATION_FILE, SETUP_FILE, repoFileExists, statementsOf } from '../sql-test-helpers';

const opt = '(?:public\\.)?';

const checks: Array<{ name: string; re: RegExp }> = [
  {
    name: 'daily_records has unique (id, user_id)',
    re: new RegExp(`^alter table ${opt}daily_records add constraint \\w+ unique\\(id,user_id\\)$`),
  },
  {
    name: 'accounts has unique (id, user_id)',
    re: new RegExp(`^alter table ${opt}accounts add constraint \\w+ unique\\(id,user_id\\)$`),
  },
  {
    name: 'accounts(daily_record_id, user_id) -> daily_records(id, user_id)',
    re: new RegExp(
      `^alter table ${opt}accounts add constraint \\w+ foreign key\\(daily_record_id,user_id\\) references ${opt}daily_records\\(id,user_id\\)`,
    ),
  },
  {
    name: 'fixed_deposits(account_id, user_id) -> accounts(id, user_id)',
    re: new RegExp(
      `^alter table ${opt}fixed_deposits add constraint \\w+ foreign key\\(account_id,user_id\\) references ${opt}accounts\\(id,user_id\\)`,
    ),
  },
];

describe.each([SETUP_FILE, MIGRATION_FILE])('owner-tied child keys in %s', (file) => {
  it('file exists', () => {
    expect(repoFileExists(file)).toBe(true);
  });

  it.each(checks)('$name', ({ re }) => {
    const stmts = repoFileExists(file) ? statementsOf(file) : [];
    expect(stmts.some((s) => re.test(s))).toBe(true);
  });
});
