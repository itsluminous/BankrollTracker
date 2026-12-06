import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AccountEditDialog } from '../account-edit-dialog';

const mockToast = jest.fn();
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: mockToast }) }));

const account = {
  id: '00000000-0000-4000-8000-000000000001',
  holderName: 'User1',
  bankName: 'PNB',
  accountNumber: '1111',
  balance: 1234.56,
  bankAccountId: '11111111-1111-4111-8111-111111111111',
  fds: [{ id: 'fd1', principal: 10000.5, maturityDate: '2027-06-01' }],
};

function renderDialog(props: Partial<React.ComponentProps<typeof AccountEditDialog>> = {}) {
  const onOpenChange = jest.fn();
  const onSave = jest.fn().mockResolvedValue({ ok: true });
  const onDelete = jest.fn().mockResolvedValue({ ok: true });
  render(
    <AccountEditDialog
      account={account}
      selectedDate={new Date(2026, 11, 5)}
      open
      onOpenChange={onOpenChange}
      onSave={onSave}
      onDelete={onDelete}
      {...props}
    />,
  );
  return { onOpenChange, onSave: (props.onSave ?? onSave) as jest.Mock, onDelete: (props.onDelete ?? onDelete) as jest.Mock };
}

beforeEach(() => mockToast.mockClear());

describe('AccountEditDialog saving', () => {
  it('shows the stored paise and saves an edited amount exactly', async () => {
    const { onSave, onOpenChange } = renderDialog();
    expect(screen.getByDisplayValue('1234.56')).toBeInTheDocument();
    expect(screen.getByDisplayValue('10000.5')).toBeInTheDocument();
    fireEvent.change(screen.getByDisplayValue('1234.56'), { target: { value: '1234.57' } });
    fireEvent.click(screen.getByText('dataEntry.saveData'));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onSave.mock.calls[0][0]).toEqual(expect.objectContaining({ id: account.id, balance: 1234.57 }));
    expect(onSave.mock.calls[0][0].fds[0].principal).toBe(10000.5);
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'dataEntry.dataSaved' }));
  });

  it('stays open with the reason when the save is refused', async () => {
    const onSave = jest.fn().mockResolvedValue({
      ok: false,
      reason: 'linked_elsewhere',
      message: "This day's row for that bank and number belongs to a different linked bank account. Nothing was saved.",
    });
    const { onOpenChange } = renderDialog({ onSave });
    fireEvent.click(screen.getByText('dataEntry.saveData'));
    expect(await screen.findByTestId('save-error')).toHaveTextContent('belongs to a different linked bank account');
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('stays open with the reason when removing the account fails', async () => {
    const onDelete = jest.fn().mockResolvedValue({
      ok: false,
      reason: 'removal_failed',
      message: 'The balances were saved, but an old row could not be removed, so an account may show twice. Remove the extra row.',
    });
    const { onOpenChange } = renderDialog({ onDelete });
    const deleteButton = screen.getByTestId('delete-account');
    fireEvent.click(deleteButton);
    expect(await screen.findByTestId('save-error')).toHaveTextContent('could not be removed');
    expect(onDelete).toHaveBeenCalledWith(account.id);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it('closes after a removal that worked', async () => {
    const { onDelete, onOpenChange } = renderDialog();
    const deleteButton = screen.getByTestId('delete-account');
    fireEvent.click(deleteButton);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(onDelete).toHaveBeenCalledWith(account.id);
    expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'dataEntry.accountDeleted' }));
  });

  it('shows the reloaded account and keeps the message when the account changes while open', async () => {
    const onSave = jest.fn().mockResolvedValue({ ok: false, reason: 'answer_lost', message: "The save's answer did not arrive, so the day was reloaded as it is stored." });
    const props = { selectedDate: new Date(2026, 11, 5), open: true, onOpenChange: jest.fn(), onSave, onDelete: jest.fn() };
    const { rerender } = render(<AccountEditDialog account={account} {...props} />);
    fireEvent.change(screen.getByDisplayValue('1234.56'), { target: { value: '5' } });
    fireEvent.click(screen.getByText('dataEntry.saveData'));
    await screen.findByTestId('save-error');
    rerender(<AccountEditDialog account={{ ...account, accountNumber: '1112' }} {...props} />);
    await waitFor(() => expect(screen.getByDisplayValue('1112')).toBeInTheDocument());
    expect(screen.getByDisplayValue('1234.56')).toBeInTheDocument();
    expect(screen.getByTestId('save-error')).toHaveTextContent('reloaded as it is stored');
  });

  it('keeps what was typed when the account is replaced by an equal copy', async () => {
    const props = { selectedDate: new Date(2026, 11, 5), open: true, onOpenChange: jest.fn(), onSave: jest.fn(), onDelete: jest.fn() };
    const { rerender } = render(<AccountEditDialog account={account} {...props} />);
    fireEvent.change(screen.getByDisplayValue('1234.56'), { target: { value: '77' } });
    rerender(<AccountEditDialog account={JSON.parse(JSON.stringify(account))} {...props} />);
    expect(screen.getByDisplayValue('77')).toBeInTheDocument();
  });

  it('shows the stored row after a lost answer even when the reload found it unchanged', async () => {
    const onSave = jest.fn().mockResolvedValue({ ok: false, reason: 'answer_lost', message: 'The answer to this change did not arrive, so the day was reloaded as it is stored.' });
    const props = { selectedDate: new Date(2026, 11, 5), open: true, onOpenChange: jest.fn(), onSave, onDelete: jest.fn() };
    const { rerender } = render(<AccountEditDialog account={account} {...props} />);
    fireEvent.change(screen.getByDisplayValue('1234.56'), { target: { value: '5' } });
    fireEvent.click(screen.getByText('dataEntry.saveData'));
    await screen.findByTestId('save-error');
    rerender(<AccountEditDialog account={JSON.parse(JSON.stringify(account))} {...props} />);
    await waitFor(() => expect(screen.getByDisplayValue('1234.56')).toBeInTheDocument());
    expect(screen.getByTestId('save-error')).toBeInTheDocument();
  });
});

describe('AccountEditDialog bank picker', () => {
  it('shows the selected bank with its logo', () => {
    renderDialog();
    const trigger = screen.getByRole('combobox');
    expect(trigger).toHaveTextContent('PNB');
    expect(trigger.querySelector('img')).toHaveAttribute('src', '/bank-logos/pnb.svg');
  });
});
