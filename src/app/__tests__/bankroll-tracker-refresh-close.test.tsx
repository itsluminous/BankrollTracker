/**
 * The dashboard end to end around a refresh: a run started from the 3-dot menu while an older day
 * is open saves its accounts; closing the summary shows the newest day with balances.
 */
import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { SENTINEL } from '@/lib/refresh/testing/scenario';
import type { DailyRecord } from '@/lib/types';
import '@/lib/i18n';

const mockReplace = jest.fn();
const mockPush = jest.fn();
let mockQuery = 'date=2026-12-02';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(mockQuery),
}));
jest.mock('@/lib/supabase', () => ({ supabase: { auth: { signOut: jest.fn() } } }));

const day = (date: string): DailyRecord => ({
  date,
  accounts: [{ id: `acc-${date}`, holderName: 'User1', bankName: 'HDFC Bank', accountNumber: 'XXXX1234', balance: 100, fds: [] }],
});
const mockReload = jest.fn();
jest.mock('@/hooks/use-bank-data', () => ({
  useBankData: () => {
    const [data, setData] = jest.requireActual('react').useState({
      '2026-12-01': day('2026-12-01'),
      '2026-12-02': day('2026-12-02'),
      '2026-12-04': day('2026-12-04'),
    });
    return {
      data,
      loading: false,
      dbUnavailable: false,
      saveData: jest.fn(),
      saveAccount: jest.fn(),
      deleteAccount: jest.fn(),
      getLatestDateWithData: () => undefined,
      // The refresh stored 5 Dec 2026 (the fake clock's day); a reload brings it in.
      reload: async () => {
        mockReload();
        setData((d: Record<string, DailyRecord>) => ({ ...d, '2026-12-05': day('2026-12-05') }));
      },
    };
  },
}));
jest.mock('@/lib/refresh-ui/production-deps', () => {
  const deps = jest.requireActual('@/lib/refresh-ui/testing/test-deps').testDeps({ scenario: { captcha: false } });
  return { productionRefreshDeps: () => deps, mockDeps: deps };
});

import BankrollTrackerClient from '../bankroll-tracker-client';
import { pump } from '@/lib/refresh-ui/testing/test-deps';

const { mockDeps } = jest.requireMock('@/lib/refresh-ui/production-deps') as { mockDeps: import('@/lib/refresh-ui/testing/test-deps').TestDeps };

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

it('closing the summary of a refresh that saved shows the newest day, though an older one was open', async () => {
  render(<BankrollTrackerClient />);
  await flush();
  expect(screen.getByRole('button', { name: '02 December 2026' })).toBeInTheDocument();
  const more = screen.getByRole('button', { name: 'More' });
  more.focus();
  await act(async () => {
    fireEvent.keyDown(more, { key: 'Enter' });
    await new Promise((r) => setTimeout(r, 0));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name: /Refresh/ }));
    await new Promise((r) => setTimeout(r, 50));
  });
  await pump(mockDeps.clock, () => !!screen.queryByRole('button', { name: 'Start' }));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await new Promise((r) => setTimeout(r, 0));
  });
  await pump(mockDeps.clock, () => !!screen.queryByLabelText('Or type the OTP'));
  fireEvent.change(screen.getByLabelText('Or type the OTP'), { target: { value: SENTINEL.otp } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit OTP' }));
  await pump(mockDeps.clock, () => !!screen.queryByTestId('summary'));
  mockReload.mockClear();
  mockReplace.mockClear();
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
    await new Promise((r) => setTimeout(r, 0));
  });
  await flush();
  expect(mockReload).toHaveBeenCalled();
  expect(mockReplace).toHaveBeenCalledWith('/?date=2026-12-05');
  expect(mockPush).not.toHaveBeenCalledWith(expect.stringContaining('2026-12-05'));
});
