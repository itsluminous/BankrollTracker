import { LOGIN_MODES_BY_BANK, lowerMode, offeredMode } from '../login-mode';

describe('login modes per bank', () => {
  it('HDFC never offers fully automatic; PNB offers all three', () => {
    expect(LOGIN_MODES_BY_BANK.HDFC).toEqual(['user_types', 'autofill']);
    expect(LOGIN_MODES_BY_BANK.PNB).toEqual(['user_types', 'autofill', 'auto']);
  });

  it('clamps a stored mode to what the bank offers', () => {
    expect(offeredMode('HDFC', 'auto')).toBe('autofill');
    expect(offeredMode('HDFC', 'user_types')).toBe('user_types');
    expect(offeredMode('PNB', 'auto')).toBe('auto');
  });

  it('a cap lowers the mode and null means no cap', () => {
    expect(lowerMode('auto', 'user_types')).toBe('user_types');
    expect(lowerMode('user_types', 'auto')).toBe('user_types');
    expect(lowerMode('autofill', null)).toBe('autofill');
  });
});
