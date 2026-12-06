/** @jest-environment node */
import * as fs from 'fs';
import * as path from 'path';
import { BANK_LOGO_PACK, bankLogoKey, bankLogoSrc, normalizeBankName, type BankLogoKey } from '../index';

const PUBLIC_DIR = path.join(process.cwd(), 'public', 'bank-logos');

describe('normalizeBankName', () => {
  it('ignores case, spaces, punctuation and a trailing Ltd', () => {
    expect(normalizeBankName('Punjab & Sind Bank Ltd.')).toBe('PUNJABANDSINDBANK');
    expect(normalizeBankName('  punjab and sind bank  ')).toBe('PUNJABANDSINDBANK');
    expect(normalizeBankName('HDFC Bank Limited')).toBe('HDFCBANK');
  });
});

describe('bankLogoKey', () => {
  it('maps the ids the app stores today: the refresh banks and the bank picker values', () => {
    expect(bankLogoKey('PNB')).toBe('pnb');
    expect(bankLogoKey('HDFC')).toBe('hdfc');
    expect(bankLogoKey('SBI')).toBe('sbi');
    expect(bankLogoKey('ICICI')).toBe('icici');
  });

  it('maps full and free-text names of the same bank', () => {
    expect(bankLogoKey('Punjab National Bank')).toBe('pnb');
    expect(bankLogoKey('hdfc bank ltd')).toBe('hdfc');
    expect(bankLogoKey('State Bank of India')).toBe('sbi');
    expect(bankLogoKey('Kotak Mahindra Bank Limited')).toBe('kotak');
    expect(bankLogoKey('IDFC FIRST Bank')).toBe('idfc');
  });

  it('keeps look-alike names apart', () => {
    expect(bankLogoKey('Bank of India')).toBe('boi');
    expect(bankLogoKey('Central Bank of India')).toBe('central');
    expect(bankLogoKey('Indian Bank')).toBe('indian');
    expect(bankLogoKey('Indian Overseas Bank')).toBe('iob');
    expect(bankLogoKey('Union Bank of India')).toBe('union');
  });

  it('returns null for "Others", unknown banks, partial names and empty input', () => {
    for (const name of ['Others', 'Some Co-op Bank', 'Bank', 'India', 'Yes', 'Union', 'HDFCX', '', '   ', null, undefined]) {
      expect(bankLogoKey(name)).toBeNull();
    }
  });

  it('matches names and aliases, not internal keys', () => {
    // "central" and "bom" are keys only; nobody writes them as a bank name.
    expect(bankLogoKey('central')).toBeNull();
    expect(bankLogoKey('bom')).toBeNull();
  });

  it('gives the file under the site root, or null', () => {
    expect(bankLogoSrc('PNB')).toBe('/bank-logos/pnb.svg');
    expect(bankLogoSrc('Others')).toBeNull();
  });
});

describe('the committed logo pack', () => {
  const keys = Object.keys(BANK_LOGO_PACK) as BankLogoKey[];

  it('has a file in public/ for every entry and no file without one', () => {
    const svgs = fs.readdirSync(PUBLIC_DIR).filter((f) => f.endsWith('.svg')).sort();
    expect(svgs).toEqual(keys.map((k) => `${k}.svg`).sort());
    for (const k of keys) expect(BANK_LOGO_PACK[k].file).toBe(`/bank-logos/${k}.svg`);
  });

  it('ships only plain vector SVGs: no script, handler, foreign content or outside reference', () => {
    for (const k of keys) {
      const svg = fs.readFileSync(path.join(PUBLIC_DIR, `${k}.svg`), 'utf8');
      expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
      expect(svg).toMatch(/viewBox="/);
      expect(svg).not.toMatch(/<script|<foreignObject|<image|<iframe|<!DOCTYPE|<!ENTITY|@import|javascript:/i);
      expect(svg).not.toMatch(/\son[a-z]+\s*=/i);
      // The only URL allowed is the SVG namespace; references are same-file #ids.
      const withoutNamespaces = svg.replace(/xmlns(?::[a-z]+)?="http:\/\/www\.w3\.org\/[^"]*"/g, '');
      expect(withoutNamespaces).not.toMatch(/https?:|\/\//);
      for (const m of svg.matchAll(/(?:href="|url\()([^")]*)/g)) expect(m[1]).toMatch(/^#[A-Za-z0-9_-]+$/);
      expect(Buffer.byteLength(svg)).toBeLessThanOrEqual(80 * 1024);
    }
  });

  it('carries the upstream MIT licence and the provenance manifest', () => {
    const licence = fs.readFileSync(path.join(PUBLIC_DIR, 'LICENSE.txt'), 'utf8');
    expect(licence).toMatch(/^MIT License/);
    expect(licence).toMatch(/Copyright \(c\) 2026 Bank Logos Collection/);
    const manifest = fs.readFileSync(path.join(PUBLIC_DIR, 'MANIFEST.md'), 'utf8');
    expect(manifest).toMatch(/[0-9a-f]{40}/);
    for (const k of keys) expect(manifest).toContain(`\`${k}.svg\``);
  });
});
