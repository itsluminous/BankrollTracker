import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import DailyView from '../daily-view';
import { useToast } from '@/hooks/use-toast';

const mockToast = jest.fn();
// Mock the useToast hook
jest.mock('@/hooks/use-toast', () => ({
  useToast: () => ({
    toast: mockToast,
  }),
}));

let mockNative = false;
jest.mock('@/lib/platform', () => ({ isNativeApp: () => mockNative }));


describe('DailyView', () => {
  const onEdit = jest.fn();
  const mockRecord = {
    date: '2024-07-28T00:00:00.000Z',
    accounts: [
      {
        id: '1',
        holderName: 'John Doe',
        bankName: 'HDFC',
        accountNumber: '123456789',
        balance: 1000,
        fds: [
          {
            id: 'fd1',
            principal: 500,
            maturityDate: '2025-01-01T00:00:00.000Z',
          },
        ],
      },
      {
        id: '2',
        holderName: 'Jane Doe',
        bankName: 'SBI',
        accountNumber: '987654321',
        balance: 2000,
        fds: [],
      },
    ],
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('shows each account\'s bank logo next to its name', () => {
    render(<DailyView record={mockRecord} onEdit={onEdit} />);
    expect(screen.getByRole('img', { name: 'HDFC' })).toHaveAttribute('src', '/bank-logos/hdfc.svg');
    expect(screen.getByRole('img', { name: 'SBI' })).toHaveAttribute('src', '/bank-logos/sbi.svg');
  });

  it('renders the total combined balance', () => {
    render(<DailyView record={mockRecord} onEdit={onEdit} />);
    expect(screen.getByText('dailyView.totalBalance')).toBeInTheDocument();
    expect(screen.getByText('₹3,500')).toBeInTheDocument();
  });

  it('renders details for each account', () => {
    render(<DailyView record={mockRecord} onEdit={onEdit} />);
    expect(screen.getByText('John Doe - HDFC')).toBeInTheDocument();
    expect(screen.getByText('123456789')).toBeInTheDocument();
    expect(screen.getByText('Jane Doe - SBI')).toBeInTheDocument();
    expect(screen.getByText('987654321')).toBeInTheDocument();
  });

  it('calls onEdit when the edit button is clicked', () => {
    render(<DailyView record={mockRecord} onEdit={onEdit} />);
    fireEvent.click(screen.getByText('dailyView.edit'));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  describe('copy', () => {
    const copied = () => {
      const writeText = jest.fn();
      Object.assign(navigator, { clipboard: { writeText } });
      render(<DailyView record={mockRecord} onEdit={onEdit} />);
      fireEvent.click(screen.getByText('dailyView.copy'));
      expect(writeText).toHaveBeenCalledTimes(1);
      return writeText.mock.calls[0][0] as string;
    };

    afterEach(() => {
      mockNative = false;
      window.history.replaceState(null, '', '/');
    });

    it('starts with the public link to the day inside the Android app, never the WebView origin', () => {
      mockNative = true;
      // The app's WebView is served from https://localhost; jsdom's own origin stands in for it.
      window.history.replaceState(null, '', '/?date=2024-07-28&view=dashboard');
      expect(copied().split('\n')[0]).toBe('https://my-balance-tracker.vercel.app/?date=2024-07-28');
    });

    it('starts with this site\'s own link to the day in a browser', () => {
      window.history.replaceState(null, '', '/?date=2024-07-28&view=dashboard&editing=true');
      expect(copied().split('\n')[0]).toBe(`${window.location.origin}/?date=2024-07-28`);
    });

    it('still copies the balances after the link', () => {
      const text = copied();
      expect(text).toContain('---- Balance : 28-07-2024 ---');
      expect(text).toContain('*John Doe - HDFC - 123456789*');
    });
  });

  describe('edit dialog and reloads', () => {
    const openDialog = () => {
      const pencils = document.querySelectorAll('div[role="button"].shrink-0');
      fireEvent.click(pencils[0]);
    };

    it('shows the reloaded account in the open dialog', async () => {
      const { rerender } = render(<DailyView record={mockRecord} onEdit={onEdit} onAccountUpdate={jest.fn()} onAccountDelete={jest.fn()} />);
      openDialog();
      expect(await screen.findByDisplayValue('1000')).toBeInTheDocument();
      const reloaded = { ...mockRecord, accounts: [{ ...mockRecord.accounts[0], balance: 1234.56 }, mockRecord.accounts[1]] };
      rerender(<DailyView record={reloaded} onEdit={onEdit} onAccountUpdate={jest.fn()} onAccountDelete={jest.fn()} />);
      expect(await screen.findByDisplayValue('1234.56')).toBeInTheDocument();
    });

    it('closes the dialog when its account is no longer on the day', async () => {
      const { rerender } = render(<DailyView record={mockRecord} onEdit={onEdit} onAccountUpdate={jest.fn()} onAccountDelete={jest.fn()} />);
      openDialog();
      expect(await screen.findByDisplayValue('1000')).toBeInTheDocument();
      const without = { ...mockRecord, accounts: [mockRecord.accounts[1]] };
      rerender(<DailyView record={without} onEdit={onEdit} onAccountUpdate={jest.fn()} onAccountDelete={jest.fn()} />);
      await waitFor(() => expect(screen.queryByDisplayValue('1000')).not.toBeInTheDocument());
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      // The dialog was closed, not just hidden: the row coming back does not reopen it.
      rerender(<DailyView record={mockRecord} onEdit={onEdit} onAccountUpdate={jest.fn()} onAccountDelete={jest.fn()} />);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });
});
