/**
 * Amounts typed as rupees with paise ("1234.56") are turned into integer
 * paise by reading the digits, never by multiplying a float by 100, so every
 * typed amount is stored exactly.
 */
import { parseRupeesToPaise, formatPaise, toPaise, paiseToRupees } from '../money';

describe('parseRupeesToPaise', () => {
  it.each([
    ['0', 0],
    ['1234', 123400],
    ['1234.5', 123450],
    ['1234.56', 123456],
    ['1234.50', 123450],
    ['0.1', 10],
    ['0.2', 20],
    ['0.30', 30],
    ['.5', 50],
    ['7.', 700],
    ['  42.07 ', 4207],
    ['1,234.56', 123456],
    ['1,23,456.78', 12345678],
    ['12,34,56,789', 12345678900],
    ['999999999999.99', 99999999999999],
    ['0001.01', 101],
  ])('reads %p as %p paise', (input, paise) => {
    expect(parseRupeesToPaise(input)).toBe(paise);
  });

  it.each([
    ['', 'empty'],
    ['   ', 'empty'],
    ['-1', 'negative'],
    ['-0.01', 'negative'],
    ['12.345', 'format'],
    ['0.30000000000000004', 'format'],
    ['1e3', 'format'],
    ['12,34,', 'format'],
    ['12,34', 'format'],
    ['1,2345', 'format'],
    [',5', 'format'],
    ['1.2.3', 'format'],
    ['abc', 'format'],
    ['NaN', 'format'],
    ['Infinity', 'format'],
    ['1000000000000', 'too_large'],
    ['9999999999999999999', 'too_large'],
  ])('refuses %p (%s)', (input, reason) => {
    expect(() => parseRupeesToPaise(input)).toThrow(expect.objectContaining({ reason }));
  });
});

describe('toPaise (a number already in the app as rupees)', () => {
  it('is exact for every amount with at most two decimals, where float multiply is not', () => {
    // 1.005 * 100 = 100.49999999999999 and 4.35 * 100 = 434.99999999999994 as floats.
    expect(toPaise(1.01)).toBe(101);
    expect(toPaise(4.35)).toBe(435);
    expect(toPaise(1234.56)).toBe(123456);
    expect(toPaise(0)).toBe(0);
  });

  it('refuses a sum such as 0.1 + 0.2 that is not a whole number of paise', () => {
    expect(() => toPaise(0.1 + 0.2)).toThrow(expect.objectContaining({ reason: 'format' }));
  });

  it('refuses a non-finite or negative number', () => {
    expect(() => toPaise(Number.NaN)).toThrow();
    expect(() => toPaise(Number.POSITIVE_INFINITY)).toThrow();
    expect(() => toPaise(-5)).toThrow(expect.objectContaining({ reason: 'negative' }));
  });
});

describe('formatPaise', () => {
  it.each([
    [0, '0'],
    [123400, '1234'],
    [123450, '1234.50'],
    [123456, '1234.56'],
    [5, '0.05'],
    [99999999999999, '999999999999.99'],
  ])('writes %p paise as %p', (paise, text) => {
    expect(formatPaise(paise)).toBe(text);
    expect(parseRupeesToPaise(text)).toBe(paise);
  });
});

describe('paiseToRupees', () => {
  it('round-trips through toPaise for amounts across the whole range', () => {
    for (const p of [0, 1, 5, 10, 99, 101, 123456, 1000050, 4294967295, 99999999999999]) {
      expect(toPaise(paiseToRupees(p))).toBe(p);
    }
  });
});

describe('negative balances, only when allowed', () => {
  it('reads an overdrawn balance when the caller allows it', () => {
    expect(parseRupeesToPaise('-500.25', { allowNegative: true })).toBe(-50025);
    expect(toPaise(-500.25, { allowNegative: true })).toBe(-50025);
    expect(toPaise(-0, { allowNegative: true })).toBe(0);
  });

  it('still refuses a negative by default and a malformed negative always', () => {
    expect(() => toPaise(-500.25)).toThrow(expect.objectContaining({ reason: 'negative' }));
    expect(() => parseRupeesToPaise('--5', { allowNegative: true })).toThrow();
    expect(() => parseRupeesToPaise('-1.234', { allowNegative: true })).toThrow(expect.objectContaining({ reason: 'format' }));
  });
});
