/**
 * Amounts reach the database in paise, exactly. PNB (and the engine) read
 * balances in rupees with paise (123456.78); the first schema took whole
 * rupees only, so a refreshed balance lost its paise or was refused.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { paiseToRupees, rupeesToPaise, upsertDailySnapshot } from '../bank-refresh-repo';

function rpcClient() {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const client = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return { data: { daily_record_id: 'd1', accounts: [{ account_id: 'a1', bank_account_id: null, source: 'refresh' }] }, error: null };
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

describe('rupeesToPaise', () => {
  it.each([
    [123456.78, 12345678],
    [0.1, 10],
    [0.29, 29],
    [-2500, -250000],
    [-0.01, -1],
    [0, 0],
    [999999999999.99, 99999999999999],
    [-999999999999.99, -99999999999999],
  ])('converts %p rupees to %p paise exactly', (rupees, paise) => {
    expect(rupeesToPaise(rupees)).toBe(paise);
    expect(paiseToRupees(paise)).toBe(rupees === 0 ? 0 : rupees);
  });

  it.each([[0.005], [12.345], [Number.NaN], [Number.POSITIVE_INFINITY], [1000000000000.01], [9.1e16], ['12' as unknown as number]])(
    'refuses %p: not whole paise, or beyond the exact range',
    (rupees) => {
      expect(() => rupeesToPaise(rupees)).toThrow('paise');
    },
  );
});

describe('upsertDailySnapshot sends paise', () => {
  it('stores a PNB balance and FD principal to the paisa', async () => {
    const { client, calls } = rpcClient();
    await upsertDailySnapshot(client, '2026-12-05', [
      {
        holderName: 'Synthetic',
        bankName: 'PNB',
        accountNumber: '0000111122223333',
        balancePaise: rupeesToPaise(123456.78),
        fds: [{ principalPaise: rupeesToPaise(50000.5), maturityDate: '2027-06-01' }],
      },
    ]);
    expect(calls).toHaveLength(1);
    const [item] = calls[0].args.p_accounts as Array<Record<string, unknown>>;
    expect(item.balance_paise).toBe(12345678);
    expect(item).not.toHaveProperty('balance');
    expect(item.fds).toEqual([{ principal_paise: 5000050, maturity_date: '2027-06-01' }]);
  });

  it('keeps a negative (overdrawn) balance', async () => {
    const { client, calls } = rpcClient();
    await upsertDailySnapshot(client, '2026-12-05', [
      { holderName: 'Synthetic', bankName: 'PNB', accountNumber: '1', balancePaise: rupeesToPaise(-2500.05) },
    ]);
    expect((calls[0].args.p_accounts as Array<Record<string, unknown>>)[0].balance_paise).toBe(-250005);
  });

  it('refuses an amount that is not whole paise before any network call', async () => {
    const { client, calls } = rpcClient();
    await expect(
      upsertDailySnapshot(client, '2026-12-05', [
        { holderName: 'Synthetic', bankName: 'PNB', accountNumber: '1', balancePaise: 12.5 },
      ]),
    ).rejects.toThrow('balancePaise');
    expect(calls).toHaveLength(0);
  });
});
