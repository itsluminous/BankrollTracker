/**
 * The day write lock is a module-level chain, so these run in their own file.
 * N2 of the second review: a request that never answers must not hold it forever.
 */
import { FakeDayStore } from '@/hooks/testing/fake-day-store';
import { withDayWriteLock } from '@/lib/day-write-lock';
import { persistManualDay } from '@/lib/manual-save';
import { SupabaseResultSink } from '@/lib/refresh-ui/supabase-sink';

const USER = '00000000-0000-4000-8000-0000000000aa';
const RUN = '11111111-1111-4111-8111-111111111111';
const LOGIN = '22222222-2222-4222-8222-222222222222';
const SAVINGS = '33333333-3333-4333-8333-333333333333';

it('lets the next writer in once a holder exceeds its bound', async () => {
  const order: string[] = [];
  void withDayWriteLock(() => new Promise(() => {}), 30);
  await withDayWriteLock(async () => {
    order.push('second');
  });
  expect(order).toEqual(['second']);
});

it('N2: a refresh save whose request never answers fails as save_failed and frees the lock for a manual save', async () => {
  const db = new FakeDayStore(USER);
  db.tables.refresh_runs.push({ id: RUN, user_id: USER, record_date: '2026-12-07', mode: 'full', parent_run_id: null, device: 'x', status: 'running', started_at: '2026-12-07T02:00:00.000Z', finished_at: null });
  db.tables.bank_logins.push({ id: LOGIN, user_id: USER, bank: 'HDFC', holder_name: 'Asha Rao' });
  db.tables.bank_accounts.push({ id: SAVINGS, user_id: USER, bank_login_id: LOGIN, kind: 'savings', account_last4: '5678', has_fds: false });
  db.seedAccount('2026-12-06', { holder_name: 'Asha Rao', bank_name: 'HDFC', account_number: '50100012345678', balance_paise: 1 });
  const real = db.client;
  const hanging = { from: real.from.bind(real), rpc: () => new Promise(() => {}) } as unknown as typeof real;
  const onSaved = jest.fn();
  const refresh = new SupabaseResultSink({ client: hanging, onSaved, timeoutMs: 50 }).saveAccount({ runId: RUN, bankLoginId: LOGIN, accountId: SAVINGS, balance: 2 });

  const other = new FakeDayStore(USER);
  const manual = persistManualDay({
    client: other.client, userId: USER, date: '2026-11-01', previousIds: [], known: {},
    accounts: [{ id: 'n', holderName: 'Ravi', bankName: 'SBI', accountNumber: '1', balance: 5, fds: [], bankAccountId: null }],
  });
  await expect(refresh).rejects.toMatchObject({ code: 'save_failed' });
  expect(onSaved).toHaveBeenCalledTimes(1);
  const outcome = await Promise.race([manual.then((r) => r.result.ok), new Promise((r) => setTimeout(() => r('still waiting'), 2000))]);
  expect(outcome).toBe(true);
});

it('R3-1: a refresh save past its deadline sends nothing once its read finally answers', async () => {
  const db = new FakeDayStore(USER);
  db.tables.refresh_runs.push({ id: RUN, user_id: USER, record_date: '2026-12-07', mode: 'full', parent_run_id: null, device: 'x', status: 'running', started_at: '2026-12-07T02:00:00.000Z', finished_at: null });
  db.tables.bank_logins.push({ id: LOGIN, user_id: USER, bank: 'HDFC', holder_name: 'Asha Rao' });
  db.tables.bank_accounts.push({ id: SAVINGS, user_id: USER, bank_login_id: LOGIN, kind: 'savings', account_last4: '5678', has_fds: false });
  db.seedAccount('2026-12-06', { holder_name: 'Asha Rao', bank_name: 'HDFC', account_number: '50100012345678', balance_paise: 1 });
  const real = db.client;
  let answerRead!: () => void;
  const gate = new Promise<void>((ok) => { answerRead = ok; });
  // The day read answers only after the deadline.
  const slow = {
    rpc: real.rpc.bind(real),
    from: (table: string) => {
      const q = real.from(table);
      if (table !== 'daily_records') return q;
      const then = (q as unknown as PromiseLike<unknown>).then.bind(q);
      return Object.assign(q, { then: (ok: never, bad: never) => gate.then(() => then(ok, bad)) });
    },
  } as unknown as typeof real;
  await expect(new SupabaseResultSink({ client: slow, timeoutMs: 40 }).saveAccount({ runId: RUN, bankLoginId: LOGIN, accountId: SAVINGS, balance: 2 }))
    .rejects.toMatchObject({ code: 'save_failed' });
  answerRead();
  await new Promise((r) => setTimeout(r, 30));
  expect(db.calls.some((c) => c.op === 'rpc')).toBe(false);
});

it('R3-2: a refresh save queued behind a hung writer gets its full time once it holds the lock', async () => {
  const db = new FakeDayStore(USER);
  db.tables.refresh_runs.push({ id: RUN, user_id: USER, record_date: '2026-12-07', mode: 'full', parent_run_id: null, device: 'x', status: 'running', started_at: '2026-12-07T02:00:00.000Z', finished_at: null });
  db.tables.bank_logins.push({ id: LOGIN, user_id: USER, bank: 'HDFC', holder_name: 'Asha Rao' });
  db.tables.bank_accounts.push({ id: SAVINGS, user_id: USER, bank_login_id: LOGIN, kind: 'savings', account_last4: '5678', has_fds: false });
  db.seedAccount('2026-12-06', { holder_name: 'Asha Rao', bank_name: 'HDFC', account_number: '50100012345678', balance_paise: 1 });
  db.delayMs = 30;
  // Another writer holds the lock until its bound (400 ms): longer than the sink's own 250 ms, counted from its call.
  void withDayWriteLock(() => new Promise(() => {}), 400);
  await new SupabaseResultSink({ client: db.client, timeoutMs: 250 }).saveAccount({ runId: RUN, bankLoginId: LOGIN, accountId: SAVINGS, balance: 2 });
  expect(db.accountsOn('2026-12-07').find((a) => a.account_number === '50100012345678')!.balance_paise).toBe(200);
});
