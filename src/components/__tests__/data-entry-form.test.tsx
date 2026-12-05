import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import DataEntryForm from '../data-entry-form';
import { useToast } from '@/hooks/use-toast';

jest.mock('@/hooks/use-toast', () => ({
  useToast: () => ({
    toast: jest.fn(),
  }),
}));
jest.mock('@/lib/supabase', () => ({
  __esModule: true,
  default: {
    from: jest.fn(() => ({
      select: jest.fn(() => ({
        eq: jest.fn(() => ({
          lte: jest.fn(() => ({
            order: jest.fn(() => ({
              limit: jest.fn(() => ({
                single: jest.fn(() => Promise.resolve({ data: null, error: null })),
              })),
            })),
          })),
        })),
      })),
    })),
  },
}));


import { useBankData } from '@/hooks/use-bank-data';

jest.mock('@/hooks/use-bank-data');

describe('DataEntryForm', () => {
  const onSave = jest.fn();
  const onCancel = jest.fn();
  const selectedDate = new Date('2024-07-28T00:00:00.000Z');

  const initialData = {
    date: '2024-07-28',
    accounts: [
      {
        id: '1',
        holderName: 'John Doe',
        bankName: 'HDFC',
        accountNumber: '123456789',
        balance: 1000,
        fds: [],
      },
    ],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (useBankData as jest.Mock).mockReturnValue({
      getLatestRecord: jest.fn().mockResolvedValue(null),
    });
  });

  it('renders with initial data', async () => {
    render(
      <DataEntryForm
        initialData={initialData}
        onSave={onSave}
        selectedDate={selectedDate}
        onCancel={onCancel}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('dataEntry.addAccount')).toBeInTheDocument();
    });

    expect(screen.getByDisplayValue('John Doe')).toBeInTheDocument();
    expect(screen.getByDisplayValue('1000')).toBeInTheDocument();
  });

  it('adds a new account when "Add Account" is clicked', async () => {
    render(
      <DataEntryForm
        initialData={null}
        onSave={onSave}
        selectedDate={selectedDate}
        onCancel={onCancel}
      />
    );

    await waitFor(() => {
        expect(screen.getByText('dataEntry.addAccount')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('dataEntry.addAccount'));

    await waitFor(() => {
        expect(screen.getAllByPlaceholderText('dataEntry.accountHolder').length).toBe(1);
    })
  });

  it('removes an account when trash icon is clicked', async () => {
    render(
      <DataEntryForm
        initialData={initialData}
        onSave={onSave}
        selectedDate={selectedDate}
        onCancel={onCancel}
      />
    );

    await waitFor(() => {
        expect(screen.getByText('dataEntry.addAccount')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('delete-account-0'));

    await waitFor(() => {
        expect(screen.queryByDisplayValue('John Doe')).not.toBeInTheDocument();
    })
  });

  it('calls onSave with the correct data when form is submitted', async () => {
    render(
      <DataEntryForm
        initialData={initialData}
        onSave={onSave}
        selectedDate={selectedDate}
        onCancel={onCancel}
      />
    );

    await waitFor(() => {
        expect(screen.getByText('dataEntry.addAccount')).toBeInTheDocument();
    });

    fireEvent.change(screen.getByDisplayValue('John Doe'), {
      target: { value: 'Jane Doe' },
    });
    fireEvent.click(screen.getByText('dataEntry.saveData'));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith({
        accounts: [
          {
            ...initialData.accounts[0],
            holderName: 'Jane Doe',
          },
        ],
      });
    });
  });

  it('adds a new FD when "Add FD" is clicked', async () => {
    render(
      <DataEntryForm
        initialData={initialData}
        onSave={onSave}
        selectedDate={selectedDate}
        onCancel={onCancel}
      />
    );

    await waitFor(() => {
        expect(screen.getByText('dataEntry.addAccount')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('dataEntry.addFd'));

    await waitFor(() => {
        expect(screen.getAllByLabelText('dataEntry.principal').length).toBe(1);
        expect(screen.getAllByLabelText('dataEntry.maturityDate').length).toBe(1);
    })
  });

  describe('amounts with paise and refused saves', () => {
    const renderForm = (save = onSave) =>
      render(<DataEntryForm initialData={initialData} onSave={save} selectedDate={selectedDate} onCancel={onCancel} />);

    it('passes a balance typed with paise on exactly', async () => {
      renderForm();
      await waitFor(() => expect(screen.getByText('dataEntry.addAccount')).toBeInTheDocument());
      fireEvent.change(screen.getByLabelText('dataEntry.accountBalance'), { target: { value: '1234.56' } });
      fireEvent.click(screen.getByText('dataEntry.saveData'));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      expect(onSave.mock.calls[0][0].accounts[0].balance).toBe(1234.56);
    });

    it.each([['12.345'], ['-5'], ['']])('refuses %p with a message and does not save', async (typed) => {
      renderForm();
      await waitFor(() => expect(screen.getByText('dataEntry.addAccount')).toBeInTheDocument());
      fireEvent.change(screen.getByLabelText('dataEntry.accountBalance'), { target: { value: typed } });
      fireEvent.click(screen.getByText('dataEntry.saveData'));
      await waitFor(() =>
        expect(screen.getByText(typed === '-5' ? 'dataEntry.balanceMin' : typed === '' ? 'dataEntry.amountRequired' : 'dataEntry.amountFormat')).toBeInTheDocument(),
      );
      expect(onSave).not.toHaveBeenCalled();
    });

    it('lets an overdrawn balance that was already stored be saved untouched', async () => {
      const overdrawn = { ...initialData, accounts: [{ ...initialData.accounts[0], balance: -500.25 }] };
      render(<DataEntryForm initialData={overdrawn} onSave={onSave} selectedDate={selectedDate} onCancel={onCancel} />);
      await waitFor(() => expect(screen.getByText('dataEntry.addAccount')).toBeInTheDocument());
      fireEvent.click(screen.getByText('dataEntry.saveData'));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      expect(onSave.mock.calls[0][0].accounts[0].balance).toBe(-500.25);
    });

    it('lets a new day filled from the previous day keep that day\u2019s overdraft', async () => {
      const previous = { ...initialData, date: '2024-07-27', accounts: [{ ...initialData.accounts[0], balance: -500.25 }] };
      render(<DataEntryForm initialData={null} onSave={onSave} selectedDate={selectedDate} getLatestRecord={async () => previous} />);
      await waitFor(() => expect(screen.getByDisplayValue('-500.25')).toBeInTheDocument());
      fireEvent.click(screen.getByText('dataEntry.saveData'));
      await waitFor(() => expect(onSave).toHaveBeenCalled());
      expect(onSave.mock.calls[0][0].accounts[0].balance).toBe(-500.25);
    });

    it('refuses a negative typed into an account that had no stored overdraft', async () => {
      const day = { ...initialData, accounts: [
        { ...initialData.accounts[0], balance: -500.25 },
        { ...initialData.accounts[0], id: '2', accountNumber: '987', balance: 10 },
      ] };
      render(<DataEntryForm initialData={day} onSave={onSave} selectedDate={selectedDate} onCancel={onCancel} />);
      await waitFor(() => expect(screen.getByText('dataEntry.addAccount')).toBeInTheDocument());
      fireEvent.change(screen.getAllByLabelText('dataEntry.accountBalance')[1], { target: { value: '-500.25' } });
      fireEvent.click(screen.getByText('dataEntry.saveData'));
      await waitFor(() => expect(screen.getByText('dataEntry.balanceMin')).toBeInTheDocument());
      expect(onSave).not.toHaveBeenCalled();
    });

    it('keeps the form and what was typed when the save is refused, and says why', async () => {
      const refused = jest.fn().mockResolvedValue({
        ok: false,
        reason: 'ambiguous_match',
        message: 'More than one row on this day matches the same account (bank and number).',
      });
      renderForm(refused);
      await waitFor(() => expect(screen.getByText('dataEntry.addAccount')).toBeInTheDocument());
      fireEvent.change(screen.getByLabelText('dataEntry.accountBalance'), { target: { value: '99.99' } });
      fireEvent.click(screen.getByText('dataEntry.saveData'));
      const alert = await screen.findByTestId('save-error');
      expect(alert).toHaveTextContent('More than one row on this day matches the same account');
      expect(screen.getByDisplayValue('99.99')).toBeInTheDocument();
      expect(screen.getByText('dataEntry.saveData').closest('button')).not.toBeDisabled();
    });

    it('shows the reloaded day and keeps the message after a lost answer', async () => {
      const lost = jest.fn().mockResolvedValue({ ok: false, reason: 'answer_lost', message: "The save's answer did not arrive, so the day was reloaded as it is stored." });
      const { rerender } = render(<DataEntryForm initialData={initialData} onSave={lost} selectedDate={selectedDate} onCancel={onCancel} />);
      await waitFor(() => expect(screen.getByText('dataEntry.addAccount')).toBeInTheDocument());
      fireEvent.change(screen.getByLabelText('dataEntry.accountBalance'), { target: { value: '99.99' } });
      fireEvent.click(screen.getByText('dataEntry.saveData'));
      await screen.findByTestId('save-error');
      const reloaded = { ...initialData, accounts: [{ ...initialData.accounts[0], balance: 1234.56 }] };
      rerender(<DataEntryForm initialData={reloaded} onSave={lost} selectedDate={selectedDate} onCancel={onCancel} />);
      await waitFor(() => expect(screen.getByDisplayValue('1234.56')).toBeInTheDocument());
      expect(screen.getByTestId('save-error')).toHaveTextContent('reloaded as it is stored');
    });

    it('shows the saving state while the save runs', async () => {
      let finish: (v: unknown) => void = () => undefined;
      const slow = jest.fn(() => new Promise((r) => { finish = r; }));
      renderForm(slow as never);
      await waitFor(() => expect(screen.getByText('dataEntry.addAccount')).toBeInTheDocument());
      fireEvent.click(screen.getByText('dataEntry.saveData'));
      await waitFor(() => expect(screen.getByText('dataEntry.saving').closest('button')).toBeDisabled());
      finish({ ok: true });
      await waitFor(() => expect(screen.getByText('dataEntry.saveData')).toBeInTheDocument());
      expect(screen.queryByTestId('save-error')).not.toBeInTheDocument();
    });
  });
});
