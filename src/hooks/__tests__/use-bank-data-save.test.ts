/**
 * Manual save must not lose data. The old save deleted a day's rows and
 * inserted them again (no transaction), so it rounded paise, dropped the
 * refresh link (bank_account_id), and raced a refresh. These tests drive the
 * hook against an in-memory stand-in for the database that follows the live
 * schema and upsert_daily_snapshot (src/hooks/testing/fake-day-store.ts).
 */
import { renderHook, act, waitFor } from '@testing-library/react';
import type { FakeDayStore } from '../testing/fake-day-store';
import { useBankData } from '../use-bank-data';
import { useAuth } from '../use-auth';
import { checkSupabaseConnection } from '@/lib/supabase';

jest.mock('../use-auth');
jest.mock('@/lib/supabase', () => {
  const { FakeDayStore: Store } = jest.requireActual('../testing/fake-day-store');
  const db = new Store('user-1');
  return { supabase: db.client, checkSupabaseConnection: jest.fn(async () => true), __db: db };
});

const db: FakeDayStore = require('@/lib/supabase').__db;
const mockUseAuth = useAuth as jest.Mock;

const DAY = '2026-12-05';
const DATE = new Date(2026, 11, 5);
const LINK = '11111111-1111-4111-8111-111111111111';
const REFRESHED_AT = '2026-12-05T04:00:00.000Z';

function reset() {
  db.tables.daily_records = [];
  db.tables.accounts = [];
  db.tables.fixed_deposits = [];
  db.calls.length = 0;
  db.beforeCall = null;
}

/** A day as a refresh left it: one linked PNB account with paise and an FD with paise, one hand-typed SBI account. */
function seedRefreshedDay() {
  const pnb = db.seedAccount(DAY, {
    holder_name: 'User1', bank_name: 'PNB', account_number: '1111',
    balance_paise: 123456, bank_account_id: LINK, source: 'refresh', refreshed_at: REFRESHED_AT,
    fds: [{ principal_paise: 1000050, maturity_date: '2027-06-01' }],
  });
  const sbi = db.seedAccount(DAY, {
    holder_name: 'User2', bank_name: 'SBI', account_number: '2222', balance_paise: 5000000,
  });
  return { pnb, sbi };
}

async function loaded() {
  const hook = renderHook(() => useBankData());
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  await waitFor(() => expect(hook.result.current.data[DAY]).toBeDefined());
  return hook;
}

/** What the day's form hands to saveData after the person changes one balance. */
function withBalance(record: { accounts: any[] }, bank: string, balance: number) {
  return { accounts: record.accounts.map((a) => (a.bankName === bank ? { ...a, balance } : a)) };
}

beforeEach(() => {
  reset();
  (checkSupabaseConnection as jest.Mock).mockClear();
  mockUseAuth.mockReturnValue({ user: { id: 'user-1' }, loading: false });
});

describe('manual save of a whole day', () => {
  it('keeps the paise of an account the person did not change', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    await act(async () => { await result.current.saveData(DATE, withBalance(result.current.data[DAY], 'SBI', 60000)); });
    const pnb = db.accountsOn(DAY).find((a) => a.bank_name === 'PNB')!;
    expect(pnb.balance_paise).toBe(123456);
    expect(db.fdsOf(pnb.id as string).map((f) => f.principal_paise)).toEqual([1000050]);
  });

  it('shows the stored paise, not the rounded rupees', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    const pnb = result.current.data[DAY].accounts.find((a) => a.bankName === 'PNB')!;
    expect(pnb.balance).toBe(1234.56);
    expect(pnb.fds[0].principal).toBe(10000.5);
  });

  it('stores a balance typed with paise exactly', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    await act(async () => { await result.current.saveData(DATE, withBalance(result.current.data[DAY], 'SBI', 1234.56)); });
    expect(db.accountsOn(DAY).find((a) => a.bank_name === 'SBI')!.balance_paise).toBe(123456);
  });

  it('keeps the refresh link and the row itself', async () => {
    const { pnb } = seedRefreshedDay();
    const { result } = await loaded();
    await act(async () => { await result.current.saveData(DATE, withBalance(result.current.data[DAY], 'SBI', 60000)); });
    const rows = db.accountsOn(DAY);
    expect(rows).toHaveLength(2);
    const row = rows.find((a) => a.bank_name === 'PNB')!;
    expect(row.id).toBe(pnb);
    expect(row.bank_account_id).toBe(LINK);
  });

  it('keeps an account a refresh added after the form was loaded', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    db.seedAccount(DAY, { holder_name: 'User3', bank_name: 'HDFC', account_number: '3333', balance_paise: 777, source: 'refresh' });
    await act(async () => { await result.current.saveData(DATE, withBalance(result.current.data[DAY], 'SBI', 60000)); });
    expect(db.accountsOn(DAY).map((a) => a.bank_name).sort()).toEqual(['HDFC', 'PNB', 'SBI']);
  });

  it('leaves one row per account when a refresh writes the same account during the save', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    let refreshed = false;
    db.beforeCall = (call, store) => {
      // The refresh lands right after the save's first write to the day.
      const write = call.op === 'rpc' || (call.table === 'accounts' && call.op !== 'select');
      if (!write || refreshed) return;
      refreshed = true;
      queueMicrotask(() => {
        void store.callRpc('upsert_daily_snapshot', {
          p_date: DAY,
          p_accounts: [{ bank_account_id: LINK, holder_name: 'User1', bank_name: 'PNB', account_number: '1111', balance_paise: 123499 }],
        });
      });
    };
    await act(async () => { await result.current.saveData(DATE, withBalance(result.current.data[DAY], 'SBI', 60000)); });
    const pnbRows = db.accountsOn(DAY).filter((a) => a.bank_name === 'PNB');
    expect(pnbRows).toHaveLength(1);
    expect(pnbRows[0].bank_account_id).toBe(LINK);
  });

  it('removes only the account the person removed', async () => {
    const { pnb } = seedRefreshedDay();
    const { result } = await loaded();
    const record = result.current.data[DAY];
    await act(async () => { await result.current.saveData(DATE, { accounts: record.accounts.filter((a) => a.bankName !== 'SBI') }); });
    const rows = db.accountsOn(DAY);
    expect(rows.map((a) => a.id)).toEqual([pnb]);
    expect(rows[0].bank_account_id).toBe(LINK);
    expect(rows[0].balance_paise).toBe(123456);
  });

  it('reports a refused save instead of failing silently', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    db.failNext('rpc', 'upsert_daily_snapshot', {
      code: '21000',
      message: 'upsert_daily_snapshot: more than one row matches an account for this day; fix them by hand first',
    });
    let outcome: unknown;
    await act(async () => { outcome = await result.current.saveData(DATE, withBalance(result.current.data[DAY], 'SBI', 60000)); });
    expect(outcome).toEqual(expect.objectContaining({ ok: false, reason: 'ambiguous_match', message: expect.stringMatching(/more than one row/i) }));
    expect(db.accountsOn(DAY)).toHaveLength(2);
  });
});

describe('single-account edit and removal', () => {
  it('saves only the edited account and leaves the others as they were', async () => {
    const { pnb, sbi } = seedRefreshedDay();
    const before = JSON.parse(JSON.stringify(db.accountsOn(DAY).find((a) => a.id === pnb)));
    const { result } = await loaded();
    const sbiAcc = result.current.data[DAY].accounts.find((a) => a.id === sbi)!;
    let outcome: unknown;
    await act(async () => { outcome = await result.current.saveAccount(DATE, { ...sbiAcc, balance: 42.07 }); });
    expect(outcome).toEqual({ ok: true });
    const rpc = db.calls.filter((c) => c.op === 'rpc');
    expect(rpc).toHaveLength(1);
    expect((rpc[0].payload as any).p_accounts).toEqual([
      expect.objectContaining({ bank_name: 'SBI', account_number: '2222', balance_paise: 4207, fds: [] }),
    ]);
    expect(db.accountsOn(DAY).find((a) => a.id === pnb)).toEqual(before);
    expect(db.accountsOn(DAY).find((a) => a.id === sbi)!.balance_paise).toBe(4207);
  });

  it('keeps the link when a linked account is renamed in the dialog', async () => {
    const { pnb } = seedRefreshedDay();
    const { result } = await loaded();
    const acc = result.current.data[DAY].accounts.find((a) => a.id === pnb)!;
    // The dialog's form drops fields it does not show, such as the link.
    const { bankAccountId: _drop, ...shown } = acc;
    await act(async () => { await result.current.saveAccount(DATE, { ...shown, accountNumber: '1112' }); });
    const rows = db.accountsOn(DAY).filter((a) => a.bank_name === 'PNB');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({ id: pnb, account_number: '1112', bank_account_id: LINK }));
  });

  it('replaces the old row when an unlinked account is renamed, without leaving a duplicate', async () => {
    const { sbi } = seedRefreshedDay();
    const { result } = await loaded();
    const acc = result.current.data[DAY].accounts.find((a) => a.id === sbi)!;
    await act(async () => { await result.current.saveAccount(DATE, { ...acc, accountNumber: '2223' }); });
    const rows = db.accountsOn(DAY).filter((a) => a.bank_name === 'SBI');
    expect(rows.map((a) => a.account_number)).toEqual(['2223']);
    expect(rows[0].balance_paise).toBe(5000000);
  });

  it('refuses to rename an account onto another account of the day', async () => {
    const { sbi } = seedRefreshedDay();
    const { result } = await loaded();
    const acc = result.current.data[DAY].accounts.find((a) => a.id === sbi)!;
    let outcome: any;
    await act(async () => { outcome = await result.current.saveAccount(DATE, { ...acc, bankName: 'PNB', accountNumber: '1111' }); });
    expect(outcome).toEqual(expect.objectContaining({ ok: false, reason: 'name_taken' }));
    expect(db.calls.filter((c) => c.op === 'rpc')).toHaveLength(0);
    expect(db.accountsOn(DAY)).toHaveLength(2);
  });

  it('removes one account and its FDs, and nothing else', async () => {
    const { pnb, sbi } = seedRefreshedDay();
    const { result } = await loaded();
    await act(async () => { await result.current.deleteAccount(DATE, pnb); });
    expect(db.accountsOn(DAY).map((a) => a.id)).toEqual([sbi]);
    expect(db.tables.fixed_deposits).toHaveLength(0);
    expect(db.calls.some((c) => c.op === 'rpc')).toBe(false);
  });

  it('removes nothing when the id is not one of the day\u2019s rows', async () => {
    seedRefreshedDay();
    const other = db.seedAccount('2026-12-04', { holder_name: 'User1', bank_name: 'PNB', account_number: '1111', balance_paise: 1 });
    const { result } = await loaded();
    await act(async () => { await result.current.deleteAccount(DATE, other); });
    expect(db.tables.accounts).toHaveLength(3);
  });

  it('reports a removal that failed after the balances were saved', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    db.failNext('delete', 'accounts', { message: 'network down', code: 'XX000' });
    let outcome: any;
    await act(async () => {
      outcome = await result.current.saveData(DATE, { accounts: result.current.data[DAY].accounts.filter((a) => a.bankName === 'PNB') });
    });
    expect(outcome).toEqual(expect.objectContaining({ ok: false, reason: 'removal_failed' }));
  });

  it('removes every account of the day without calling the RPC with an empty list', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    let outcome: unknown;
    await act(async () => { outcome = await result.current.saveData(DATE, { accounts: [] }); });
    expect(outcome).toEqual({ ok: true });
    expect(db.accountsOn(DAY)).toHaveLength(0);
    expect(db.calls.some((c) => c.op === 'rpc')).toBe(false);
  });
});

describe('a new day filled from the previous one', () => {
  it('never duplicates a refresh row of the day, and keeps its newer balance over an unchanged prefill', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    const next = new Date(2026, 11, 6);
    // A refresh already wrote the next day; this device has not reloaded.
    db.seedAccount('2026-12-06', {
      holder_name: 'User1', bank_name: 'PNB', account_number: '1111', balance_paise: 200000,
      bank_account_id: LINK, source: 'refresh', refreshed_at: REFRESHED_AT,
    });
    const prefilled = result.current.data[DAY].accounts.map(({ bankAccountId: _l, ...a }) => a);
    await act(async () => { await result.current.saveData(next, { accounts: prefilled }); });
    const rows = db.accountsOn('2026-12-06');
    expect(rows).toHaveLength(2);
    // The prefilled PNB row was left as filled: the balance the refresh stored since stays.
    expect(rows.filter((a) => a.bank_name === 'PNB')).toEqual([expect.objectContaining({ bank_account_id: LINK, balance_paise: 200000 })]);
    // The previous day is untouched.
    expect(db.accountsOn(DAY)).toHaveLength(2);
  });
});

describe('amounts', () => {
  it('refuses a balance that is not a whole number of paise, and saves nothing', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    let outcome: any;
    await act(async () => { outcome = await result.current.saveData(DATE, withBalance(result.current.data[DAY], 'SBI', 0.1 + 0.2)); });
    expect(outcome).toEqual(expect.objectContaining({ ok: false, reason: 'invalid_amount' }));
    expect(db.calls.some((c) => c.op === 'rpc' || c.op === 'delete')).toBe(false);
  });

  it('sends amounts as integer paise only', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    await act(async () => { await result.current.saveData(DATE, withBalance(result.current.data[DAY], 'SBI', 1234.5)); });
    const items = (db.calls.find((c) => c.op === 'rpc')!.payload as any).p_accounts;
    for (const item of items) {
      expect(item).not.toHaveProperty('balance');
      expect(Number.isInteger(item.balance_paise)).toBe(true);
      for (const fd of item.fds) {
        expect(fd).not.toHaveProperty('principal');
        expect(Number.isInteger(fd.principal_paise)).toBe(true);
      }
    }
    expect(items.find((i: any) => i.bank_name === 'SBI').balance_paise).toBe(123450);
  });
});

describe('review follow-ups', () => {
  it('saves a day that holds an overdrawn account a refresh stored, even when that account is edited', async () => {
    seedRefreshedDay();
    db.seedAccount(DAY, { holder_name: 'User3', bank_name: 'PNB', account_number: '9999', balance_paise: -50025, source: 'refresh' });
    const { result } = await loaded();
    const accounts = result.current.data[DAY].accounts.map((a) => (a.accountNumber === '9999' ? { ...a, holderName: 'User3 renamed' } : a));
    let outcome: unknown;
    await act(async () => { outcome = await result.current.saveData(DATE, { accounts }); });
    expect(outcome).toEqual({ ok: true });
    const sent = (db.calls.find((c) => c.op === 'rpc')!.payload as any).p_accounts;
    expect(sent).toEqual([expect.objectContaining({ account_number: '9999', balance_paise: -50025 })]);
    expect(db.accountsOn(DAY).find((a) => a.account_number === '9999')!.holder_name).toBe('User3 renamed');
  });

  it('refuses a new negative balance, even one equal to another account\u2019s overdraft', async () => {
    seedRefreshedDay();
    db.seedAccount(DAY, { holder_name: 'User3', bank_name: 'PNB', account_number: '9999', balance_paise: -50025, source: 'refresh' });
    const { result } = await loaded();
    db.calls.length = 0;
    let outcome: any;
    await act(async () => { outcome = await result.current.saveData(DATE, withBalance(result.current.data[DAY], 'SBI', -500.25)); });
    expect(outcome).toEqual(expect.objectContaining({ ok: false, reason: 'invalid_amount' }));
    expect(db.calls.filter((c) => c.op !== 'select')).toHaveLength(0);
  });

  it('does not overwrite an account the person left untouched with a stale value', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    // A refresh writes a newer PNB balance after this device loaded the day.
    db.accountsOn(DAY).find((a) => a.bank_name === 'PNB')!.balance_paise = 200000;
    await act(async () => { await result.current.saveData(DATE, withBalance(result.current.data[DAY], 'SBI', 1)); });
    const pnb = db.accountsOn(DAY).find((a) => a.bank_name === 'PNB')!;
    expect(pnb.balance_paise).toBe(200000);
    expect(pnb.refreshed_at).toBe(REFRESHED_AT);
    const sent = (db.calls.find((c) => c.op === 'rpc')!.payload as any).p_accounts.map((a: any) => a.bank_name);
    expect(sent).toEqual(['SBI']);
  });

  it('makes no request when nothing changed', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    db.calls.length = 0;
    let outcome: unknown;
    await act(async () => { outcome = await result.current.saveData(DATE, result.current.data[DAY]); });
    expect(outcome).toEqual({ ok: true });
    expect(db.calls.filter((c) => c.op !== 'select')).toHaveLength(0);
  });

  it('reloads after a lost answer, so a changed retry does not leave a phantom row', async () => {
    const { sbi } = seedRefreshedDay();
    const { result } = await loaded();
    const renamed = (number: string) => ({ accounts: result.current.data[DAY].accounts.map((a) => (a.id === sbi ? { ...a, accountNumber: number } : a)) });
    // The rename commits (a new SBI row), but the answer is lost before the old row is removed.
    db.loseNextAnswer('upsert_daily_snapshot', { message: 'TypeError: Failed to fetch', code: '' });
    let first: any;
    await act(async () => { first = await result.current.saveData(DATE, renamed('2223')); });
    expect(first).toEqual(expect.objectContaining({ ok: false, reason: 'answer_lost' }));
    // The day was reloaded: the person now sees both SBI rows, as stored.
    await waitFor(() => expect(result.current.data[DAY].accounts.filter((a) => a.bankName === 'SBI')).toHaveLength(2));
    // Saving what is now shown, without the extra row, leaves one SBI row.
    const shown = result.current.data[DAY].accounts.filter((a) => a.accountNumber !== '2223');
    let second: unknown;
    await act(async () => { second = await result.current.saveData(DATE, { accounts: shown }); });
    expect(second).toEqual({ ok: true });
    expect(db.accountsOn(DAY).filter((a) => a.bank_name === 'SBI').map((a) => a.account_number)).toEqual(['2222']);
  });

  it('an identical save after a lost answer does not duplicate anything', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    const edit = () => ({ accounts: [...result.current.data[DAY].accounts.filter((a) => a.bankName !== 'ICICI').map((a) => (a.bankName === 'SBI' ? { ...a, balance: 1 } : a)),
      { id: 'new_1', holderName: 'User4', bankName: 'ICICI', accountNumber: '4444', balance: 10.01, fds: [] }] });
    db.loseNextAnswer('upsert_daily_snapshot', { message: 'TypeError: Failed to fetch', code: '' });
    await act(async () => { await result.current.saveData(DATE, edit()); });
    await act(async () => { await result.current.saveData(DATE, edit()); });
    const rows = db.accountsOn(DAY);
    expect(rows.map((a) => a.bank_name).sort()).toEqual(['ICICI', 'PNB', 'SBI']);
    expect(rows.find((a) => a.bank_name === 'ICICI')!.balance_paise).toBe(1001);
  });

  it('keeps an overdraft carried from the previous day into a new day', async () => {
    seedRefreshedDay();
    db.seedAccount(DAY, { holder_name: 'User3', bank_name: 'PNB', account_number: '9999', balance_paise: -50025, source: 'refresh' });
    const { result } = await loaded();
    let outcome: unknown;
    await act(async () => { outcome = await result.current.saveData(new Date(2026, 11, 6), { accounts: result.current.data[DAY].accounts }); });
    expect(outcome).toEqual({ ok: true });
    expect(db.accountsOn('2026-12-06').find((a) => a.account_number === '9999')!.balance_paise).toBe(-50025);
  });

  it('does not reload after a client-side refusal (too-long name)', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    db.calls.length = 0;
    let outcome: any;
    await act(async () => {
      outcome = await result.current.saveData(DATE, { accounts: result.current.data[DAY].accounts.map((a) => (a.bankName === 'SBI' ? { ...a, holderName: 'x'.repeat(201) } : a)) });
    });
    expect(outcome).toEqual(expect.objectContaining({ ok: false, reason: 'invalid_input' }));
    expect(db.calls).toHaveLength(0);
  });

  it('does not reload after a refusal, so the form keeps what was typed', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    db.calls.length = 0;
    db.failNext('rpc', 'upsert_daily_snapshot', { message: 'upsert_daily_snapshot: the matching row for this day is linked to a different bank account', code: '21000' });
    let outcome: any;
    await act(async () => { outcome = await result.current.saveData(DATE, withBalance(result.current.data[DAY], 'SBI', 1)); });
    expect(outcome).toEqual(expect.objectContaining({ ok: false, reason: 'linked_elsewhere' }));
    expect(db.calls.some((c) => c.op === 'select')).toBe(false);
  });

  it('keeps the shown day and says so when the reload after a lost answer also fails', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    const before = result.current.data;
    db.loseNextAnswer('upsert_daily_snapshot', { message: 'TypeError: Failed to fetch', code: '' });
    db.failNext('select', 'daily_records', { message: 'TypeError: Failed to fetch', code: '' });
    let outcome: any;
    await act(async () => { outcome = await result.current.saveData(DATE, withBalance(result.current.data[DAY], 'SBI', 1)); });
    expect(outcome).toEqual(expect.objectContaining({ ok: false, reason: 'reload_failed' }));
    expect(result.current.data).toBe(before);
    expect(result.current.dbUnavailable).toBe(false);
    // The quiet reload never takes the page-load path that probes the database.
    expect(checkSupabaseConnection).not.toHaveBeenCalled();
  });

  it('says the save landed when only the reload after it failed', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    db.failNext('select', 'daily_records', { message: 'TypeError: Failed to fetch', code: '' });
    let outcome: any;
    await act(async () => { outcome = await result.current.saveData(DATE, withBalance(result.current.data[DAY], 'SBI', 1)); });
    expect(outcome).toEqual(expect.objectContaining({ ok: false, reason: 'saved_not_reloaded' }));
    expect(db.accountsOn(DAY).find((a) => a.bank_name === 'SBI')!.balance_paise).toBe(100);
  });

  it('keeps a removal failure when the reload after it also fails', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    const before = result.current.data;
    db.failNext('delete', 'accounts', { message: 'permission denied', code: '42501' });
    db.failNext('select', 'daily_records', { message: 'TypeError: Failed to fetch', code: '' });
    let outcome: any;
    await act(async () => { outcome = await result.current.saveData(DATE, { accounts: result.current.data[DAY].accounts.filter((a) => a.bankName === 'PNB') }); });
    expect(outcome).toEqual(expect.objectContaining({ ok: false, reason: 'removal_failed' }));
    expect(result.current.data).toBe(before);
  });

  it('treats a delete without an answer as a lost answer and reloads', async () => {
    seedRefreshedDay();
    const { result } = await loaded();
    db.calls.length = 0;
    db.failNext('delete', 'accounts', { message: 'TypeError: Failed to fetch', code: '' });
    let outcome: any;
    await act(async () => { outcome = await result.current.saveData(DATE, { accounts: result.current.data[DAY].accounts.filter((a) => a.bankName === 'PNB') }); });
    expect(outcome).toEqual(expect.objectContaining({ ok: false, reason: 'answer_lost' }));
    expect(db.calls.some((c) => c.op === 'select' && c.table === 'daily_records')).toBe(true);
  });
});
