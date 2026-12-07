/**
 * A refresh run end to end: the engine reads the example bank (balances,
 * a negative balance, FDs) and stores them through the production
 * SupabaseResultSink into the day store that follows upsert_daily_snapshot.
 */
import { FakeDayStore } from '@/hooks/testing/fake-day-store';
import { FakeClock, MemoryRefreshStore, RefreshEngine, type RefreshRun, type RefreshStep } from '@/lib/refresh';
import { exampleAdapter } from '@/lib/refresh/adapters/example';
import { blockNetwork } from '@/lib/refresh/testing/network-guard';
import { exampleHost, exampleLogin, ScriptedPrompter, settle } from '@/lib/refresh/testing/scenario';
import { uuidV4 } from '../production-deps';
import { SupabaseResultSink } from '../supabase-sink';

blockNetwork();

const USER = '00000000-0000-4000-8000-0000000000aa';
const LOGIN = '22222222-2222-4222-8222-222222222222';
const SAVINGS = '33333333-3333-4333-8333-333333333333';
const CURRENT = '44444444-4444-4444-8444-444444444444';

/** Writes each run into the day store too, as the Supabase store would, so the sink can find its date. */
class LinkedStore extends MemoryRefreshStore {
  constructor(private readonly db: FakeDayStore) {
    super();
  }
  override async createRun(run: RefreshRun, steps: RefreshStep[]): Promise<void> {
    if (!this.db.tables.refresh_runs.some((r) => r.id === run.id)) {
      this.db.tables.refresh_runs.push({ id: run.id, user_id: USER, record_date: run.recordDate, mode: run.mode, parent_run_id: run.parentRunId, device: 'Test', status: 'running', started_at: new Date(run.startedAt).toISOString(), finished_at: null });
    }
    return super.createRun(run, steps);
  }
}

it('stores what a refresh reads on the run date, leaving the other accounts as they were', async () => {
  const db = new FakeDayStore(USER);
  db.tables.bank_logins.push({ id: LOGIN, user_id: USER, bank: 'HDFC', holder_name: 'Ravi Kumar' });
  db.tables.bank_accounts.push(
    { id: SAVINGS, user_id: USER, bank_login_id: LOGIN, kind: 'savings', account_last4: '1234', has_fds: true },
    { id: CURRENT, user_id: USER, bank_login_id: LOGIN, kind: 'current', account_last4: '5678', has_fds: false },
  );
  db.seedAccount('2026-12-04', { holder_name: 'Ravi Kumar', bank_name: 'HDFC Bank', account_number: '001234', balance_paise: 1 });
  db.seedAccount('2026-12-04', { holder_name: 'Ravi Kumar', bank_name: 'HDFC Bank', account_number: '005678', balance_paise: 2 });
  db.seedAccount('2026-12-04', { holder_name: 'Ravi Kumar', bank_name: 'SBI', account_number: '9999', balance_paise: 300 });

  const clock = new FakeClock();
  const login = exampleLogin(LOGIN, {
    accounts: [
      { id: SAVINGS, kind: 'savings', last4: '1234', hasFds: true },
      { id: CURRENT, kind: 'current', last4: '5678', hasFds: false },
    ],
  });
  const store = new LinkedStore(db);
  const engine = new RefreshEngine({
    host: exampleHost(clock, { captcha: false, otp: false }, [LOGIN]),
    adapters: [exampleAdapter],
    store,
    sink: new SupabaseResultSink({ client: db.client }),
    prompter: new ScriptedPrompter(clock, []),
    clock,
    newId: uuidV4,
  });
  const summary = await settle(clock, engine.run({ recordDate: '2026-12-05', mode: 'full', logins: [login] }));

  expect(summary.steps.map((s) => `${s.kind}=${s.status}${s.errorCode ? `(${s.errorCode})` : ''}`)).toEqual(['login=done', 'balance=done', 'fds=done', 'balance=done']);
  const today = db.accountsOn('2026-12-05');
  const by = (n: string) => today.find((a) => a.account_number === n)!;
  expect(by('001234')).toMatchObject({ balance_paise: 12345678, bank_account_id: SAVINGS });
  expect(db.fdsOf(by('001234').id as string).map((f) => [f.principal_paise, f.maturity_date])).toEqual([
    [5000000, '2027-03-15'],
    [10000000, '2027-12-01'],
  ]);
  expect(by('005678')).toMatchObject({ balance_paise: -250000, bank_account_id: CURRENT });
  expect(by('9999')).toMatchObject({ balance_paise: 300, bank_account_id: null });
  expect(today).toHaveLength(3);
});
