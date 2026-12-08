import { buildAccountOrder, compareAccounts, sortDayAccounts } from '../account-order';
import type { Account } from '../types';

const acc = (id: string, bankName: string, holderName: string, accountNumber: string, bankAccountId: string | null = null): Account => ({
  id, bankName, holderName, accountNumber, balance: 0, bankAccountId, fds: [],
});

describe('account order', () => {
  it('breaks equal sort_order values by created_at, then id, whatever order the logins arrive in', () => {
    const logins = [
      { id: 'login-b', sort_order: 1, created_at: '2026-11-01T00:00:00Z' },
      { id: 'login-a', sort_order: 1, created_at: '2026-11-01T00:00:00Z' },
      { id: 'login-c', sort_order: 1, created_at: '2026-10-01T00:00:00Z' },
      { id: 'login-z', sort_order: 0, created_at: '2026-12-01T00:00:00Z' },
    ];
    const bankAccounts = logins.map((l) => ({ id: `ba-${l.id}`, bank_login_id: l.id }));
    const day = logins.map((l) => acc(`row-${l.id}`, 'Bank', 'Holder', '1', `ba-${l.id}`));
    const expected = ['row-login-z', 'row-login-c', 'row-login-a', 'row-login-b'];
    expect(sortDayAccounts(day, buildAccountOrder(logins, bankAccounts)).map((a) => a.id)).toEqual(expected);
    expect(sortDayAccounts([...day].reverse(), buildAccountOrder([...logins].reverse(), bankAccounts)).map((a) => a.id)).toEqual(expected);
  });

  it('treats a link to an unknown bank account as typed by hand', () => {
    const order = buildAccountOrder([{ id: 'l1', sort_order: 0 }], [{ id: 'ba1', bank_login_id: 'l1' }, { id: 'orphan', bank_login_id: 'gone' }]);
    const day = [acc('r3', 'Axis', 'H', '3', 'orphan'), acc('r2', 'Zeta', 'H', '2'), acc('r1', 'Zeta', 'H', '1', 'ba1')];
    expect(sortDayAccounts(day, order).map((a) => a.id)).toEqual(['r1', 'r3', 'r2']);
  });

  it('compares hand-typed names case-insensitively and ignores surrounding spaces, then falls back to exact text and id', () => {
    const order = buildAccountOrder([], []);
    const day = [acc('r4', 'sbi', 'h', '1'), acc('r3', ' SBI ', 'H', '1'), acc('r2', 'Axis', 'b', '9'), acc('r1', 'axis', 'A', '9')];
    expect(sortDayAccounts(day, order).map((a) => a.id)).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(compareAccounts(order, day[0], day[0])).toBe(0);
  });

  it('gives one order for every arrangement of a mixed day (comparator is a consistent total order)', () => {
    const logins = [
      { id: 'l2', sort_order: 1, created_at: '2026-01-02T00:00:00Z' },
      { id: 'l1', sort_order: 0, created_at: '2026-01-01T00:00:00Z' },
      { id: 'l3', sort_order: 1, created_at: '2026-01-02T00:00:00Z' },
    ];
    const bankAccounts = [
      { id: 'ba1', bank_login_id: 'l1', created_at: '2026-02-01T00:00:00Z' },
      { id: 'ba2', bank_login_id: 'l1', created_at: '2026-02-01T00:00:00Z' },
      { id: 'ba3', bank_login_id: 'l2', created_at: null },
      { id: 'ba4', bank_login_id: 'l3' },
    ];
    const order = buildAccountOrder(logins, bankAccounts);
    const day = [
      acc('r1', 'PNB', 'User1', '1111', 'ba1'), acc('r2', 'HDFC', 'User1', '2222', 'ba2'),
      acc('r3', 'Kotak', 'User1', '5555', 'ba3'), acc('r4', 'ICICI', 'User1', '6666', 'ba4'),
      acc('r5', 'SBI', 'User2', '3333'), acc('r6', 'axis', 'User2', '4444'),
      acc('r7', 'Axis', 'User2', '4444'), acc('r8', 'Yes', 'User3', '7777', 'gone'),
    ];
    const expected = sortDayAccounts(day, order).map((a) => a.id);
    // Linked first (l1, then l2, then l3), then hand-typed by name.
    expect(expected).toEqual(['r2', 'r1', 'r3', 'r4', 'r7', 'r6', 'r5', 'r8']);
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let i = 0; i < 200; i++) {
      const shuffled = [...day].sort(() => rand() - 0.5);
      expect(sortDayAccounts(shuffled, order).map((a) => a.id)).toEqual(expected);
    }
    for (const a of day) {
      for (const b of day) {
        expect(Math.sign(compareAccounts(order, a, b))).toBe(-Math.sign(compareAccounts(order, b, a)) || 0);
        for (const c of day) {
          if (compareAccounts(order, a, b) < 0 && compareAccounts(order, b, c) < 0) {
            expect(compareAccounts(order, a, c)).toBeLessThan(0);
          }
        }
      }
    }
  });

  it('does not change the array it is given', () => {
    const day = [acc('r2', 'Zeta', 'H', '1'), acc('r1', 'Axis', 'H', '1')];
    const copy = [...day];
    sortDayAccounts(day, new Map());
    expect(day).toEqual(copy);
  });
});
