import type { Bank } from '@/lib/db/bank-refresh-types';
import { LOGIN_MODES_BY_BANK, lowerMode, modeForBank, offeredMode, offeredModes } from '../login-mode';

describe('login modes per bank', () => {
  it('HDFC and PNB both offer all three modes', () => {
    expect(LOGIN_MODES_BY_BANK.HDFC).toEqual(['user_types', 'autofill', 'auto']);
    expect(LOGIN_MODES_BY_BANK.PNB).toEqual(['user_types', 'autofill', 'auto']);
  });

  it('clamps a stored mode to what the bank offers', () => {
    expect(offeredMode('HDFC', 'auto')).toBe('auto');
    expect(offeredMode('HDFC', 'user_types')).toBe('user_types');
    expect(offeredMode('PNB', 'auto')).toBe('auto');
  });

  it('a cap lowers the mode and null means no cap', () => {
    expect(lowerMode('auto', 'user_types')).toBe('user_types');
    expect(lowerMode('user_types', 'auto')).toBe('user_types');
    expect(lowerMode('autofill', null)).toBe('autofill');
  });
});

describe('bank changes and unknown banks', () => {
  it('modeForBank leaves a mode the new bank allows alone, and clamps one it does not', () => {
    expect(modeForBank('XYZ' as Bank, 'auto')).toBe('user_types');
    expect(modeForBank('PNB', 'auto')).toBeUndefined();
    expect(modeForBank('PNB', 'autofill')).toBeUndefined();
  });

  it('modeForBank starts a login moved to HDFC at typing', () => {
    expect(modeForBank('HDFC', 'auto')).toBe('user_types');
    expect(modeForBank('HDFC', 'autofill')).toBe('user_types');
    expect(modeForBank('HDFC', 'user_types')).toBeUndefined();
  });

  it('an unknown bank gets typing only', () => {
    expect(offeredModes('XYZ' as Bank)).toEqual(['user_types']);
    expect(offeredMode('XYZ' as Bank, 'auto')).toBe('user_types');
  });
});
