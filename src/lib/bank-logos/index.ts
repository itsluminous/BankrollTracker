import { BANK_LOGO_PACK, type BankLogoKey } from './pack.generated';

export { BANK_LOGO_PACK, type BankLogoKey } from './pack.generated';

/**
 * A bank name as the app stores it (an account's free-text bank_name, a bank
 * login's bank id such as "PNB") reduced to a lookup key: upper case, "&" read
 * as "AND", letters and digits only, and a trailing "LTD" or "LIMITED" dropped.
 * "Punjab & Sind Bank Ltd." and "PUNJAB AND SIND BANK" give the same key.
 */
export function normalizeBankName(name: string): string {
  const compact = name
    .toUpperCase()
    .replace(/&/g, 'AND')
    .replace(/[^A-Z0-9]/g, '');
  return compact.replace(/(?:LTD|LIMITED)$/, '');
}

function buildIndex(): ReadonlyMap<string, BankLogoKey> {
  const index = new Map<string, BankLogoKey>();
  for (const key of Object.keys(BANK_LOGO_PACK) as BankLogoKey[]) {
    for (const alias of [BANK_LOGO_PACK[key].name, ...BANK_LOGO_PACK[key].aliases]) {
      const norm = normalizeBankName(alias);
      const taken = index.get(norm);
      if (taken && taken !== key) {
        throw new Error(`bank logo alias "${alias}" names both ${taken} and ${key}`);
      }
      index.set(norm, key);
    }
  }
  return index;
}

const INDEX = buildIndex();

/**
 * The logo key for a stored bank name, or null for a bank the pack has no
 * logo for ("Others", a typo, a bank outside the pack). Only whole names
 * match: "Bank of India" is not "Central Bank of India".
 */
export function bankLogoKey(name: string | null | undefined): BankLogoKey | null {
  if (!name) return null;
  return INDEX.get(normalizeBankName(name)) ?? null;
}

/** The logo file (a path under the site root) for a bank name, or null. */
export function bankLogoSrc(name: string | null | undefined): string | null {
  const key = bankLogoKey(name);
  return key ? BANK_LOGO_PACK[key].file : null;
}
