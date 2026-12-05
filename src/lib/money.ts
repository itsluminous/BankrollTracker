/**
 * Rupee amounts as people type them, and the integer paise the database
 * stores. Every conversion reads decimal digits; none multiplies a float by
 * 100, so 1234.56 is stored as exactly 123456 paise.
 */

/** Largest amount the app accepts, the same bound as the database layer's MAX_EXACT_RUPEES. */
export const MAX_PAISE = 99_999_999_999_999;

export type AmountProblem = 'empty' | 'negative' | 'format' | 'too_large';

export class AmountError extends Error {
  constructor(readonly reason: AmountProblem, message: string) {
    super(message);
    this.name = 'AmountError';
  }
}

// Digits with optional thousands commas (1,234 or Indian 1,23,456), then up to 2 decimals.
const GROUPED = /^(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3}|\d+)?(?:\.(\d{0,2}))?$/;

export interface AmountOptions {
  /** Accept a leading minus (an overdrawn balance, as a refresh may store). Default false. */
  allowNegative?: boolean;
}

/**
 * Reads a rupee amount typed as text ("1234.56", "1,23,456.7", ".5") into
 * integer paise. Refuses negatives unless allowed, more than two decimals,
 * exponents and amounts above MAX_PAISE.
 */
export function parseRupeesToPaise(input: string, options: AmountOptions = {}): number {
  const text = String(input).trim();
  if (text === '') throw new AmountError('empty', 'Enter an amount');
  if (text.startsWith('-')) {
    if (!options.allowNegative) throw new AmountError('negative', 'The amount cannot be negative');
    const paise = parseRupeesToPaise(text.slice(1));
    return paise === 0 ? 0 : -paise;
  }
  const m = GROUPED.exec(text);
  if (!m || text === '.') throw new AmountError('format', 'Enter rupees with at most two decimals, for example 1234.56');
  const [wholePart, fracPart = ''] = text.split('.');
  const whole = wholePart.replace(/,/g, '').replace(/^0+(?=\d)/, '');
  const frac = (fracPart + '00').slice(0, 2);
  const digits = `${whole === '' ? '0' : whole}${frac}`.replace(/^0+(?=\d)/, '');
  // MAX_PAISE has 14 digits; anything longer is too large before conversion.
  if (digits.length > 14) throw new AmountError('too_large', 'The amount is too large');
  const paise = Number(digits);
  if (!Number.isSafeInteger(paise) || paise > MAX_PAISE) throw new AmountError('too_large', 'The amount is too large');
  return paise;
}

/**
 * A rupee amount already held as a number (from the form or the loaded data)
 * to paise. A number's shortest decimal form is read as text, so 4.35 gives
 * 435, and a value such as 0.1 + 0.2 (0.30000000000000004) is refused rather
 * than rounded.
 */
export function toPaise(rupees: number | string, options: AmountOptions = {}): number {
  if (typeof rupees === 'string') return parseRupeesToPaise(rupees, options);
  if (typeof rupees !== 'number' || !Number.isFinite(rupees)) {
    throw new AmountError('format', 'The amount is not a number');
  }
  if (rupees < 0 && !options.allowNegative) throw new AmountError('negative', 'The amount cannot be negative');
  // Below 1e21 String() never uses an exponent; larger values fail the length check.
  return parseRupeesToPaise(String(rupees), options);
}

/** Integer paise to rupees for display and the form; exact up to MAX_PAISE. */
export function paiseToRupees(paise: number): number {
  if (!Number.isSafeInteger(paise)) throw new AmountError('format', 'paise must be a safe integer');
  return paise === 0 ? 0 : paise / 100;
}

/** Integer paise as plain rupee text: whole rupees without decimals, otherwise two decimals. */
export function formatPaise(paise: number): string {
  if (!Number.isSafeInteger(paise)) throw new AmountError('format', 'paise must be a safe integer');
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return frac === 0 ? `${sign}${whole}` : `${sign}${whole}.${String(frac).padStart(2, '0')}`;
}
