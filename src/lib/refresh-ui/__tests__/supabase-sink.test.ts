/**
 * The production refresh sink: what productionRefreshDeps saves a read
 * account with, against the in-memory day store that follows the live
 * upsert_daily_snapshot contract (paise, match by link then bank and number).
 */
import { FakeDayStore } from '@/hooks/testing/fake-day-store';
import { persistManualDay, toAccount } from '@/lib/manual-save';
import type { DailyRecord } from '@/lib/types';
import { productionRefreshDeps } from '../production-deps';
import { SupabaseResultSink } from '../supabase-sink';

const USER = '00000000-0000-4000-8000-0000000000aa';
const RUN = '11111111-1111-4111-8111-111111111111';
const HDFC_LOGIN = '22222222-2222-4222-8222-222222222222';
const HDFC_SAVINGS = '33333333-3333-4333-8333-333333333333';
const HDFC_CURRENT = '44444444-4444-4444-8444-444444444444';
const PNB_LOGIN = '55555555-5555-4555-8555-555555555555';
const PNB_SAVINGS = '66666666-6666-4666-8666-666666666666';
const TODAY = '2026-12-07';
const YESTERDAY = '2026-12-06';

function store(): FakeDayStore {
  const db = new FakeDayStore(USER);
  db.tables.refresh_runs.push({
    id: RUN, user_id: USER, record_date: TODAY, mode: 'full', parent_run_id: null, device: 'Android app',
    status: 'running', started_at: '2026-12-07T02:00:00.000Z', finished_at: null,
  });
  db.tables.bank_logins.push(
    { id: HDFC_LOGIN, user_id: USER, bank: 'HDFC', holder_name: 'Asha Rao' },
    { id: PNB_LOGIN, user_id: USER, bank: 'PNB', holder_name: 'Asha Rao' },
  );
  db.tables.bank_accounts.push(
    { id: HDFC_SAVINGS, user_id: USER, bank_login_id: HDFC_LOGIN, kind: 'savings', account_last4: '5678', has_fds: true },
    { id: HDFC_CURRENT, user_id: USER, bank_login_id: HDFC_LOGIN, kind: 'current', account_last4: '9012', has_fds: false },
    { id: PNB_SAVINGS, user_id: USER, bank_login_id: PNB_LOGIN, kind: 'savings', account_last4: '4321', has_fds: true },
  );
  // The days kupraki typed by hand: no row is linked to a bank account yet.
  db.seedAccount(YESTERDAY, {
    holder_name: 'Asha Rao', bank_name: 'HDFC Bank', account_number: '50100012345678', balance_paise: 100000,
    fds: [{ principal_paise: 5000000, maturity_date: '2027-03-15' }],
  });
  db.seedAccount(YESTERDAY, { holder_name: 'Asha Rao', bank_name: 'HDFC Bank', account_number: '50200099999012', balance_paise: 20000 });
  db.seedAccount(YESTERDAY, { holder_name: 'Asha Rao', bank_name: 'Punjab National Bank', account_number: '0123000104321', balance_paise: 30000 });
  db.seedAccount(YESTERDAY, {
    holder_name: 'Ravi Rao', bank_name: 'SBI', account_number: '11112222', balance_paise: 70000,
    fds: [{ principal_paise: 1000000, maturity_date: '2028-01-01' }],
  });
  return db;
}

function sinkOf(db: FakeDayStore) {
  return productionRefreshDeps({ client: db.client, platform: null }).sink;
}

const row = (db: FakeDayStore, date: string, number: string) => db.accountsOn(date).find((a) => a.account_number === number)!;

describe('production refresh sink', () => {
  it('saves a read balance in paise on the run date, linked, with the day carried over from the last day', async () => {
    const db = store();
    await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2345.67 });

    const today = db.accountsOn(TODAY);
    expect(today).toHaveLength(4);
    const hdfc = row(db, TODAY, '50100012345678');
    expect(hdfc).toMatchObject({ holder_name: 'Asha Rao', bank_name: 'HDFC Bank', balance_paise: 234567, bank_account_id: HDFC_SAVINGS, source: 'refresh' });
    // The FDs were not read this run, so the last day's stay.
    expect(db.fdsOf(hdfc.id as string).map((f) => [f.principal_paise, f.maturity_date])).toEqual([[5000000, '2027-03-15']]);
    // Accounts this run does not read keep the last day's values, FDs included.
    const sbi = row(db, TODAY, '11112222');
    expect(sbi).toMatchObject({ balance_paise: 70000, bank_account_id: null });
    expect(db.fdsOf(sbi.id as string).map((f) => f.principal_paise)).toEqual([1000000]);
    // Yesterday is untouched.
    expect(row(db, YESTERDAY, '50100012345678').balance_paise).toBe(100000);
  });

  it('updates only its own row once the day exists, and replaces FDs when they were read', async () => {
    const db = store();
    const sink = sinkOf(db);
    await sink.saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 10 });
    const callsAfterFirst = db.calls.filter((c) => c.op === 'rpc').length;
    await sink.saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_CURRENT, balance: -2500 });
    await sink.saveAccount({
      runId: RUN, bankLoginId: PNB_LOGIN, accountId: PNB_SAVINGS, balance: 400.5,
      fds: [{ principal: 25000, maturityDate: '2027-06-30', linkedLast4: '4321' }],
    });

    const rpcs = db.calls.filter((c) => c.op === 'rpc').slice(callsAfterFirst);
    expect(rpcs.map((c) => (c.payload as { p_accounts: unknown[] }).p_accounts.length)).toEqual([1, 1]);
    expect(db.accountsOn(TODAY)).toHaveLength(4);
    expect(row(db, TODAY, '50200099999012')).toMatchObject({ balance_paise: -250000, bank_account_id: HDFC_CURRENT });
    const pnb = row(db, TODAY, '0123000104321');
    expect(pnb).toMatchObject({ balance_paise: 40050, bank_account_id: PNB_SAVINGS });
    expect(db.fdsOf(pnb.id as string).map((f) => [f.principal_paise, f.maturity_date])).toEqual([[2500000, '2027-06-30']]);
    expect(row(db, TODAY, '50100012345678').balance_paise).toBe(1000);
  });

  it('keeps the stored balance when only FDs were read', async () => {
    const db = store();
    db.seedAccount(TODAY, { holder_name: 'Asha Rao', bank_name: 'HDFC Bank', account_number: '50100012345678', balance_paise: 777700 });
    await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, fds: [] });
    const hdfc = row(db, TODAY, '50100012345678');
    expect(hdfc.balance_paise).toBe(777700);
    expect(db.fdsOf(hdfc.id as string)).toEqual([]);
    // The day already existed, so nothing else was copied in.
    expect(db.accountsOn(TODAY)).toHaveLength(1);
  });

  it('finds an account by its link before its name, so a renamed row is still the one updated', async () => {
    const db = store();
    db.seedAccount('2026-12-01', { holder_name: 'A. Rao', bank_name: 'My HDFC', account_number: 'savings', balance_paise: 1, bank_account_id: HDFC_SAVINGS });
    db.tables.accounts = db.tables.accounts.filter((a) => a.account_number !== '50100012345678');
    await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 5 });
    expect(row(db, TODAY, 'savings')).toMatchObject({ bank_name: 'My HDFC', balance_paise: 500, bank_account_id: HDFC_SAVINGS });
  });

  it('refuses with save_no_match when no stored account has this bank and last 4 digits, and writes nothing', async () => {
    const db = store();
    db.tables.bank_accounts.find((a) => a.id === HDFC_CURRENT)!.account_last4 = '0000';
    await expect(sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_CURRENT, balance: 1 }))
      .rejects.toMatchObject({ code: 'save_no_match' });
    expect(db.calls.some((c) => c.op === 'rpc')).toBe(false);
  });

  it('refuses with save_ambiguous when two stored accounts of the same holder match', async () => {
    const db = store();
    db.seedAccount(YESTERDAY, { holder_name: 'Asha Rao', bank_name: 'hdfc', account_number: '99995678', balance_paise: 1 });
    await expect(sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 1 }))
      .rejects.toMatchObject({ code: 'save_ambiguous' });
    expect(db.calls.some((c) => c.op === 'rpc')).toBe(false);
  });

  it('uses the holder name only to tell matching accounts apart', async () => {
    const db = store();
    db.seedAccount(YESTERDAY, { holder_name: 'Ravi Rao', bank_name: 'HDFC', account_number: '77775678', balance_paise: 1 });
    await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 3 });
    expect(row(db, TODAY, '50100012345678').balance_paise).toBe(300);
    expect(row(db, TODAY, '77775678')).toMatchObject({ balance_paise: 1, bank_account_id: null });
  });

  it('reports a database refusal as save_refused and a lost answer as save_failed', async () => {
    const db = store();
    db.failNext('rpc', 'upsert_daily_snapshot', { message: 'upsert_daily_snapshot: the matching row for this day is linked to a different bank account', code: '21000' });
    await expect(sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 1 }))
      .rejects.toMatchObject({ code: 'save_refused' });
    db.failNext('rpc', 'upsert_daily_snapshot', { message: 'TypeError: Failed to fetch' });
    await expect(sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 1 }))
      .rejects.toMatchObject({ code: 'save_failed' });
  });

  it('refuses a run or account it cannot see (another user, by RLS) without writing', async () => {
    const db = store();
    db.tables.refresh_runs[0].user_id = 'someone-else';
    await expect(sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 1 }))
      .rejects.toMatchObject({ code: 'save_refused' });
    expect(db.calls.some((c) => c.op === 'rpc')).toBe(false);
  });

  describe('independent review round', () => {
    it('does not overwrite a manual save made while it saves a new day (P1)', async () => {
      const db = store();
      let manual: Promise<unknown> | null = null;
      db.beforeCall = (call) => {
        if (call.op !== 'rpc' || manual) return;
        // kupraki saves today's SBI by hand just before the refresh's write.
        manual = persistManualDay({
          client: db.client, userId: USER, date: TODAY, previousIds: [], known: {},
          accounts: [{ id: 'typed', holderName: 'Ravi Rao', bankName: 'SBI', accountNumber: '11112222', balance: 999999, fds: [], bankAccountId: null }],
        });
      };
      await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2 });
      await manual;
      expect(row(db, TODAY, '11112222').balance_paise).toBe(99999900);
      expect(row(db, TODAY, '50100012345678').balance_paise).toBe(200);
    });

    it('fills a day that exists with no accounts like a new day (P2)', async () => {
      const db = store();
      db.seedDay(TODAY);
      await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2 });
      expect(db.accountsOn(TODAY).map((a) => a.account_number).sort()).toEqual(['0123000104321', '11112222', '50100012345678', '50200099999012']);
    });

    it('refuses a single bank and last-4 match of another holder as save_holder_differs (P3)', async () => {
      const db = store();
      db.tables.accounts = db.tables.accounts.filter((a) => a.account_number !== '50100012345678');
      db.seedAccount(YESTERDAY, { holder_name: 'Ravi Rao', bank_name: 'HDFC', account_number: '50100099995678', balance_paise: 123 });
      await expect(sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2000 }))
        .rejects.toMatchObject({ code: 'save_holder_differs' });
      expect(row(db, YESTERDAY, '50100099995678')).toMatchObject({ balance_paise: 123, bank_account_id: null });
      expect(db.calls.some((c) => c.op === 'rpc')).toBe(false);
    });

    it('matches the holder by first name, so a shorter name in Settings still finds the row', async () => {
      const db = store();
      db.tables.bank_logins.find((l) => l.id === HDFC_LOGIN)!.holder_name = 'asha';
      await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2 });
      expect(row(db, TODAY, '50100012345678').balance_paise).toBe(200);
    });

    it('still saves when the previous day has rows the database would refuse, carrying a twice-listed account once (P4)', async () => {
      const db = store();
      db.seedAccount(YESTERDAY, { holder_name: 'Ravi Rao', bank_name: 'sbi', account_number: '11112222', balance_paise: 1 });
      db.seedAccount(YESTERDAY, { holder_name: '', bank_name: 'ICICI', account_number: '42', balance_paise: 5 });
      await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2 });
      expect(db.accountsOn(TODAY).map((a) => a.account_number).sort()).toEqual(['0123000104321', '11112222', '50100012345678', '50200099999012']);
    });

    it('reloads the dashboard after a save whose answer was lost, since it may have landed', async () => {
      const db = store();
      const onSaved = jest.fn();
      db.loseNextAnswer('upsert_daily_snapshot', { message: 'TypeError: Failed to fetch' });
      await expect(new SupabaseResultSink({ client: db.client, onSaved }).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2 }))
        .rejects.toMatchObject({ code: 'save_failed' });
      expect(onSaved).toHaveBeenCalledTimes(1);
      // A refusal answered by the database changed nothing: no reload.
      db.failNext('rpc', 'upsert_daily_snapshot', { message: 'refused', code: '21000' });
      await expect(new SupabaseResultSink({ client: db.client, onSaved }).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2 }))
        .rejects.toMatchObject({ code: 'save_refused' });
      expect(onSaved).toHaveBeenCalledTimes(1);
    });
  });

  describe('second independent review round', () => {
    const loaded = (db: FakeDayStore, date: string): DailyRecord => ({
      date,
      accounts: db.accountsOn(date).map((a) => toAccount({ ...a, fixed_deposits: db.fdsOf(a.id as string) })),
    });

    it('N1: a form prefilled before a refresh keeps the refreshed balance of an account it did not change', async () => {
      const db = store();
      const known: Record<string, DailyRecord> = { [YESTERDAY]: loaded(db, YESTERDAY) };
      const prefill = JSON.parse(JSON.stringify(known[YESTERDAY].accounts));
      await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2000 });
      prefill.find((a: { accountNumber: string }) => a.accountNumber === '11112222').balance = 800;
      const { result } = await persistManualDay({ client: db.client, userId: USER, date: TODAY, accounts: prefill, previousIds: [], known });
      expect(result.ok).toBe(true);
      expect(row(db, TODAY, '50100012345678').balance_paise).toBe(200000);
      expect(row(db, TODAY, '11112222').balance_paise).toBe(80000);
      expect(db.accountsOn(TODAY)).toHaveLength(4);
    });

    it('N1: an account the person did change in the stale form still takes the typed value', async () => {
      const db = store();
      const known: Record<string, DailyRecord> = { [YESTERDAY]: loaded(db, YESTERDAY) };
      const prefill = JSON.parse(JSON.stringify(known[YESTERDAY].accounts));
      await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2000 });
      prefill.find((a: { accountNumber: string }) => a.accountNumber === '50100012345678').balance = 3000;
      await persistManualDay({ client: db.client, userId: USER, date: TODAY, accounts: prefill, previousIds: [], known });
      expect(row(db, TODAY, '50100012345678').balance_paise).toBe(300000);
    });

    it('N3: an account listed twice on the previous day is carried once', async () => {
      const db = store();
      db.seedAccount(YESTERDAY, { holder_name: 'Ravi Rao', bank_name: 'sbi ', account_number: '11112222', balance_paise: 70000 });
      await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2 });
      expect(db.accountsOn(TODAY).filter((a) => a.account_number === '11112222')).toHaveLength(1);
      expect(row(db, TODAY, '11112222').balance_paise).toBe(70000);
    });

    it('N4: a shared title does not make another person match (save_holder_differs)', async () => {
      const db = store();
      db.tables.bank_logins.find((l) => l.id === HDFC_LOGIN)!.holder_name = 'Mr Asha Rao';
      db.tables.accounts = db.tables.accounts.filter((a) => a.account_number !== '50100012345678');
      db.seedAccount(YESTERDAY, { holder_name: 'Mr Arun Rao', bank_name: 'HDFC Bank', account_number: '50100099995678', balance_paise: 1 });
      await expect(sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2000 }))
        .rejects.toMatchObject({ code: 'save_holder_differs' });
      expect(db.calls.some((c) => c.op === 'rpc')).toBe(false);
    });

    it.each([
      ['Mr Asha Rao', 'Asha Rao'],
      ['Asha Rao', 'Mrs. Asha Rao'],
      ['Rao Asha', 'Asha Rao'],
      ['A. Rao', 'Asha Rao'],
      ['Asha.Rao', 'Asha Rao'],
      ['Jos\u00e9 Rao', 'Jose\u0301 Rao'],
    ])('N4: Settings holder %p finds the stored holder %p', async (settings, stored) => {
      const db = store();
      db.tables.bank_logins.find((l) => l.id === HDFC_LOGIN)!.holder_name = settings;
      db.tables.accounts = db.tables.accounts.filter((a) => a.account_number !== '50100012345678');
      db.seedAccount(YESTERDAY, { holder_name: stored, bank_name: 'HDFC Bank', account_number: '50100012345678', balance_paise: 100000 });
      await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2000 });
      expect(row(db, TODAY, '50100012345678').balance_paise).toBe(200000);
    });

    it('N8: carries a previous day whose payload fits the real size limit', async () => {
      const db = store();
      const fds = Array.from({ length: 100 }, (_, i) => ({ principal_paise: 5000000 + i, maturity_date: '2027-03-15' }));
      for (let i = 0; i < 20; i++) db.seedAccount(YESTERDAY, { holder_name: 'Ravi Rao', bank_name: 'ICICI', account_number: `9000${i}`, balance_paise: i, fds });
      await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2 });
      expect(db.accountsOn(TODAY).filter((a) => a.bank_name === 'ICICI')).toHaveLength(20);
    });
  });

  describe('subagent review of the round-3 delta', () => {
    const loaded = (db: FakeDayStore, date: string): DailyRecord => ({
      date,
      accounts: db.accountsOn(date).map((a) => toAccount({ ...a, fixed_deposits: db.fdsOf(a.id as string) })),
    });

    it('R3-4: a prefilled account edited in another field keeps the refreshed balance', async () => {
      const db = store();
      const known: Record<string, DailyRecord> = { [YESTERDAY]: loaded(db, YESTERDAY) };
      const prefill = JSON.parse(JSON.stringify(known[YESTERDAY].accounts));
      await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2000 });
      const hdfc = prefill.find((a: { accountNumber: string }) => a.accountNumber === '50100012345678');
      hdfc.fds.push({ principal: 100, maturityDate: '2028-01-01' });
      await persistManualDay({ client: db.client, userId: USER, date: TODAY, accounts: prefill, previousIds: [], known });
      const r = row(db, TODAY, '50100012345678');
      expect(r.balance_paise).toBe(200000);
      expect(db.fdsOf(r.id as string).map((f) => f.principal_paise).sort()).toEqual([10000, 5000000]);
    });

    it('R3-4: a prefilled account whose FDs were left keeps the FDs the refresh stored', async () => {
      const db = store();
      const known: Record<string, DailyRecord> = { [YESTERDAY]: loaded(db, YESTERDAY) };
      const prefill = JSON.parse(JSON.stringify(known[YESTERDAY].accounts));
      await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2000, fds: [] });
      prefill.find((a: { accountNumber: string }) => a.accountNumber === '50100012345678').balance = 3000;
      await persistManualDay({ client: db.client, userId: USER, date: TODAY, accounts: prefill, previousIds: [], known });
      const r = row(db, TODAY, '50100012345678');
      expect(r.balance_paise).toBe(300000);
      expect(db.fdsOf(r.id as string)).toEqual([]);
    });

    it.each([
      ['Rao', 'Arun Rao'],
      ['Mrs Rao', 'Arun Rao'],
      ['Anita Kumari', 'Anita Sharma'],
      ['Sri Ram', 'Sri Lakshmi'],
    ])('R3-3: Settings holder %p does not match the stored holder %p', async (settings, stored) => {
      const db = store();
      db.tables.bank_logins.find((l) => l.id === HDFC_LOGIN)!.holder_name = settings;
      db.tables.accounts = db.tables.accounts.filter((a) => a.account_number !== '50100012345678');
      db.seedAccount(YESTERDAY, { holder_name: stored, bank_name: 'HDFC Bank', account_number: '50100012345678', balance_paise: 1 });
      await expect(sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2 }))
        .rejects.toMatchObject({ code: 'save_holder_differs' });
    });

    it('R3-5: of an account listed twice, the same copy is carried whatever order the rows come in', async () => {
      const db = store();
      db.seedAccount(YESTERDAY, { holder_name: 'Ravi Rao', bank_name: 'sbi', account_number: '11112222', balance_paise: 5 });
      const pick = async (reverse: boolean) => {
        const copy = new FakeDayStore(USER);
        Object.assign(copy.tables, JSON.parse(JSON.stringify(db.tables)));
        if (reverse) copy.tables.accounts.reverse();
        await sinkOf(copy).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2 });
        return row(copy, TODAY, '11112222').balance_paise;
      };
      expect(await pick(false)).toBe(await pick(true));
    });
  });

  describe('subagent review of the disposition fixes', () => {
    it('R4-1: a prefilled account renamed in the form updates the refreshed row instead of adding a second', async () => {
      const db = store();
      const known: Record<string, DailyRecord> = {
        [YESTERDAY]: { date: YESTERDAY, accounts: db.accountsOn(YESTERDAY).map((a) => toAccount({ ...a, fixed_deposits: db.fdsOf(a.id as string) })) },
      };
      const prefill = JSON.parse(JSON.stringify(known[YESTERDAY].accounts));
      await sinkOf(db).saveAccount({ runId: RUN, bankLoginId: HDFC_LOGIN, accountId: HDFC_SAVINGS, balance: 2000 });
      prefill.find((a: { accountNumber: string }) => a.accountNumber === '50100012345678').bankName = 'HDFC Savings';
      await persistManualDay({ client: db.client, userId: USER, date: TODAY, accounts: prefill, previousIds: [], known });
      const hdfc = db.accountsOn(TODAY).filter((a) => String(a.account_number) === '50100012345678');
      expect(hdfc).toHaveLength(1);
      expect(hdfc[0]).toMatchObject({ bank_name: 'HDFC Savings', balance_paise: 200000, bank_account_id: HDFC_SAVINGS });
    });
  });
});
