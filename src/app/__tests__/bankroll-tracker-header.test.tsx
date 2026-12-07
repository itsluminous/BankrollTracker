import { act, fireEvent, render, screen, within } from '@testing-library/react';
import '@/lib/i18n';

const mockPush = jest.fn();
const mockSignOut = jest.fn().mockResolvedValue({ error: null });

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams('date=2026-12-07'),
}));
jest.mock('@/lib/supabase', () => ({ supabase: { auth: { signOut: () => mockSignOut() } } }));
jest.mock('@/hooks/use-bank-data', () => ({
  useBankData: () => ({
    data: {},
    loading: false,
    dbUnavailable: false,
    saveData: jest.fn(),
    saveAccount: jest.fn(),
    deleteAccount: jest.fn(),
    getLatestDateWithData: () => undefined,
    reload: jest.fn(),
  }),
}));
jest.mock('@/lib/refresh-ui/production-deps', () => ({
  productionRefreshDeps: () => jest.requireActual('@/lib/refresh-ui/testing/test-deps').testDeps({ web: true }),
}));

import BankrollTrackerClient from '../bankroll-tracker-client';

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

describe('dashboard header', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockSignOut.mockClear();
  });

  it('keeps Trend in the header and puts Refresh, Settings and Logout behind the 3-dot menu', async () => {
    render(<BankrollTrackerClient />);
    await flush();
    const header = screen.getByRole('banner');
    const buttons = within(header).getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Trend', 'More']);
    expect(within(header).queryByRole('button', { name: /Refresh/ })).not.toBeInTheDocument();
    expect(within(header).queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument();
    expect(within(header).queryByRole('button', { name: 'Logout' })).not.toBeInTheDocument();
  });

  it('logs out from the menu', async () => {
    render(<BankrollTrackerClient />);
    await flush();
    const more = screen.getByRole('button', { name: 'More' });
    more.focus();
    await act(async () => {
      fireEvent.keyDown(more, { key: 'Enter' });
      await new Promise((r) => setTimeout(r, 0));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Logout' }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/auth/login');
  });
});
