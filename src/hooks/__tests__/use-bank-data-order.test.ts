/**
 * A day's accounts must come out in one order on every date: accounts linked
 * to a bank login first, by the login's Settings order (sort_order), then the
 * accounts typed by hand, by bank, holder and number. The database returns a
 * day's embedded accounts in no defined order (no ORDER BY), so two dates whose
 * rows were written in a different sequence used to list them differently.
 * The in-memory store returns rows in the order they were written, which is
 * how the dates below end up stored in different orders.
 */
import { renderHook, waitFor } from '@testing-library/react';
import type { FakeDayStore } from '../testing/fake-day-store';
import { useBankData } from '../use-bank-data';
import { useAuth } from '../use-auth';

jest.mock('../use-auth');
jest.mock('@/lib/supabase', () => {
  const { FakeDayStore: Store } = jest.requireActual('../testing/fake-day-store');
  const db = new Store('user-1');
  return { supabase: db.client, checkSupabaseConnection: jest.fn(async () => true), __db: db };
});

const db: FakeDayStore = require('@/lib/supabase').__db;
const mockUseAuth = useAuth as jest.Mock;

const USER = 'user-1';
const LOGIN_PNB = '00000000-0000-4000-8000-00000000a001';
const LOGIN_HDFC = '00000000-0000-4000-8000-00000000a002';
const PNB_SAVINGS = '00000000-0000-4000-8000-00000000b001';
const HDFC_SAVINGS = '00000000-0000-4000-8000-00000000b002';
const HDFC_CURRENT = '00000000-0000-4000-8000-00000000b003';

function reset() {
  db.tables.daily_records = [];
  db.tables.accounts = [];
  db.tables.fixed_deposits = [];
  db.tables.bank_logins = [];
  db.tables.bank_accounts = [];
  db.calls.length = 0;
  db.beforeCall = null;
}

/** Settings: the PNB login is listed first, the HDFC login second. */
function seedLogins(pnbOrder = 0, hdfcOrder = 1) {
  db.tables.bank_logins.push(
    { id: LOGIN_HDFC, user_id: USER, bank: 'HDFC', holder_name: 'Holder A', sort_order: hdfcOrder, created_at: '2026-11-01T00:00:00.000Z' },
    { id: LOGIN_PNB, user_id: USER, bank: 'PNB', holder_name: 'Holder A', sort_order: pnbOrder, created_at: '2026-11-02T00:00:00.000Z' },
  );
  db.tables.bank_accounts.push(
    { id: HDFC_CURRENT, user_id: USER, bank_login_id: LOGIN_HDFC, kind: 'current', account_last4: '3333', has_fds: false, created_at: '2026-11-03T00:00:00.000Z' },
    { id: PNB_SAVINGS, user_id: USER, bank_login_id: LOGIN_PNB, kind: 'savings', account_last4: '1111', has_fds: true, created_at: '2026-11-02T00:00:00.000Z' },
    { id: HDFC_SAVINGS, user_id: USER, bank_login_id: LOGIN_HDFC, kind: 'savings', account_last4: '2222', has_fds: false, created_at: '2026-11-01T00:00:00.000Z' },
  );
}

const ROWS = {
  pnb: { holder_name: 'Holder A', bank_name: 'PNB', account_number: 'XXXX1111', balance_paise: 100, bank_account_id: PNB_SAVINGS },
  hdfcSavings: { holder_name: 'Holder A', bank_name: 'HDFC', account_number: 'XXXX2222', balance_paise: 200, bank_account_id: HDFC_SAVINGS },
  hdfcCurrent: { holder_name: 'Holder A', bank_name: 'HDFC', account_number: 'XXXX3333', balance_paise: 300, bank_account_id: HDFC_CURRENT },
  sbiB: { holder_name: 'holder B', bank_name: 'sbi', account_number: '5555', balance_paise: 400 },
  sbiA: { holder_name: 'Holder A', bank_name: 'SBI', account_number: '4444', balance_paise: 500 },
  axis: { holder_name: 'Holder C', bank_name: 'Axis', account_number: '6666', balance_paise: 600 },
};
type Key = keyof typeof ROWS;

/** Writes one date's rows in the given sequence; the store returns them in that sequence. */
function seedDay(date: string, keys: Key[]) {
  for (const k of keys) db.seedAccount(date, ROWS[k]);
}

const EXPECTED = ['PNB XXXX1111', 'HDFC XXXX2222', 'HDFC XXXX3333', 'Axis 6666', 'SBI 4444', 'sbi 5555'];

async function loaded(dates: string[]) {
  const hook = renderHook(() => useBankData());
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  await waitFor(() => dates.forEach((d) => expect(hook.result.current.data[d]).toBeDefined()));
  return hook;
}

function shown(hook: Awaited<ReturnType<typeof loaded>>, date: string): string[] {
  return hook.result.current.data[date].accounts.map((a) => `${a.bankName} ${a.accountNumber}`);
}

beforeEach(() => {
  reset();
  mockUseAuth.mockReturnValue({ user: { id: USER }, loading: false });
});

describe('useBankData account order', () => {
  it('lists every date in the same order: Settings logins first, then hand-typed accounts by bank, holder, number', async () => {
    seedLogins();
    seedDay('2026-12-01', ['sbiA', 'hdfcCurrent', 'axis', 'pnb', 'sbiB', 'hdfcSavings']);
    seedDay('2026-12-02', ['hdfcSavings', 'sbiB', 'pnb', 'hdfcCurrent', 'axis', 'sbiA']);
    const hook = await loaded(['2026-12-01', '2026-12-02']);
    expect(shown(hook, '2026-12-01')).toEqual(EXPECTED);
    expect(shown(hook, '2026-12-02')).toEqual(EXPECTED);
  });

  it('follows a change to the Settings order the next time the data loads', async () => {
    seedLogins(5, 2); // HDFC now before PNB
    seedDay('2026-12-01', ['pnb', 'hdfcSavings', 'sbiA']);
    const hook = await loaded(['2026-12-01']);
    expect(shown(hook, '2026-12-01')).toEqual(['HDFC XXXX2222', 'PNB XXXX1111', 'SBI 4444']);
  });

  it('orders the entry form prefill (the latest earlier day) the same way', async () => {
    seedLogins();
    seedDay('2026-12-01', ['sbiB', 'hdfcCurrent', 'pnb', 'axis']);
    const hook = await loaded(['2026-12-01']);
    const prefill = await hook.result.current.getLatestRecord(new Date(2026, 11, 2));
    expect(prefill?.accounts.map((a) => `${a.bankName} ${a.accountNumber}`)).toEqual(['PNB XXXX1111', 'HDFC XXXX3333', 'Axis 6666', 'sbi 5555']);
  });

  it('still lists the day, in a stable order, when the logins cannot be read', async () => {
    seedLogins();
    seedDay('2026-12-01', ['sbiA', 'pnb', 'axis']);
    db.failNext('select', 'bank_logins', { message: 'permission denied', code: '42501' });
    const hook = await loaded(['2026-12-01']);
    expect(shown(hook, '2026-12-01')).toEqual(['Axis 6666', 'PNB XXXX1111', 'SBI 4444']);
  });
});
