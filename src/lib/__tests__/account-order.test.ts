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

  it('does not change the array it is given', () => {
    const day = [acc('r2', 'Zeta', 'H', '1'), acc('r1', 'Axis', 'H', '1')];
    const copy = [...day];
    sortDayAccounts(day, new Map());
    expect(day).toEqual(copy);
  });
});
