import { saveErrorReason } from '../manual-save';
import { AmountError } from '../money';

describe('saveErrorReason', () => {
  it.each([
    [{ code: '21000', message: 'upsert_daily_snapshot: more than one row matches an account for this day; fix them by hand first' }, 'ambiguous_match'],
    [{ code: '21000', message: 'upsert_daily_snapshot: the matching row for this day is linked to a different bank account' }, 'linked_elsewhere'],
    [{ code: '21000', message: 'upsert_daily_snapshot: another row for this day already has this bank name and number' }, 'name_taken'],
    [{ code: '22023', message: 'upsert_daily_snapshot: an account appears more than once in p_accounts' }, 'duplicate_account'],
    [new Error('account 1: appears more than once'), 'duplicate_account'],
    [{ code: '40001', message: 'upsert_daily_snapshot: the day changed during the save; retry' }, 'day_changed'],
    [{ code: '28000', message: 'upsert_daily_snapshot: not authenticated' }, 'signed_out'],
    [new AmountError('negative', 'x'), 'invalid_amount'],
    [new Error('account 0: holderName, bankName and accountNumber need 1 to 200 characters'), 'invalid_input'],
    [new Error('accounts payload is larger than 204800 bytes'), 'invalid_input'],
    [{ code: '', message: 'TypeError: Failed to fetch' }, 'unknown'],
    [new Error('upsert_daily_snapshot returned no result'), 'unknown'],
    [{ message: '<html>502 Bad Gateway</html>' }, 'unknown'],
  ])('maps %p to %p', (error, reason) => {
    expect(saveErrorReason(error)).toBe(reason);
  });
});
