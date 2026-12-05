/**
 * Runs a bank adapter against its saved pages.
 *
 * Layout: src/lib/refresh/__fixtures__/<bank>/expected.json plus one HTML
 * file per page. Each entry names the URL the page was saved from, the view
 * and layout the adapter must classify, and (for accounts / fds pages) what it
 * must extract. Real bank pages are captured and redacted by the user before
 * they are committed; no test ever loads a live bank page.
 *
 * Use from a test file:
 *   describeAdapterFixtures(pnbAdapter, path.join(__dirname, '../__fixtures__/pnb'));
 */
import * as fs from 'fs';
import * as path from 'path';
import type { BankAdapter, ParsedPage } from '../adapter';
import type { AccountRead, AccountTarget, FdRead, Layout, PageNotice, View } from '../types';
import type { FakePage } from './fake-host';

export interface FixtureEntry {
  file: string;
  url: string;
  view: View;
  layout: Layout;
  notice?: PageNotice;
  title?: string;
  accounts?: AccountRead[];
  /** last4 to the FDs extractFds must return for that account. */
  fds?: Record<string, FdRead[]>;
}

export interface LoadedFixture extends FixtureEntry {
  html: string;
}

export interface FixtureSet {
  bank: string;
  dir: string;
  fixtures: LoadedFixture[];
}

export function loadFixtureSet(dir: string): FixtureSet {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8')) as {
    bank: string;
    fixtures: FixtureEntry[];
  };
  const root = path.resolve(dir);
  const fixtures = manifest.fixtures.map((f) => {
    const file = path.resolve(root, f.file);
    if (!file.startsWith(root + path.sep)) throw new Error(`fixture outside its folder: ${f.file}`);
    return { ...f, html: fs.readFileSync(file, 'utf8') };
  });
  return { bank: manifest.bank, dir: root, fixtures };
}

export function parsePage(url: string, html: string, title = ''): ParsedPage {
  return { url, title, doc: new DOMParser().parseFromString(html, 'text/html') };
}

/** The views an adapter declares for one layout. */
export function viewsFor(adapter: BankAdapter, layout: Layout): readonly View[] {
  return adapter.viewsByLayout?.[layout] ?? adapter.views;
}

/**
 * Every (view, layout) the adapter declares must have at least one saved page,
 * and every adapter must declare 'unknown' and 'security_prompt' in each layout.
 */
export function missingFixtures(adapter: BankAdapter, set: FixtureSet): string[] {
  const missing: string[] = [];
  for (const layout of adapter.layouts) {
    const views = viewsFor(adapter, layout);
    for (const must of ['unknown', 'security_prompt'] as const) {
      if (!views.includes(must)) missing.push(`views for ${layout} must include "${must}"`);
    }
    for (const view of views) {
      if (!set.fixtures.some((f) => f.view === view && f.layout === layout)) missing.push(`${view}/${layout}`);
    }
  }
  return missing;
}

/** Saved pages whose expected (view, layout) the adapter does not declare. */
export function undeclaredFixtures(adapter: BankAdapter, set: FixtureSet): string[] {
  return set.fixtures
    .filter((f) => !adapter.layouts.includes(f.layout) || !viewsFor(adapter, f.layout).includes(f.view))
    .map((f) => `${f.file}: ${f.view}/${f.layout}`);
}

/** Mismatches between what the adapter reads from a page and what the manifest says. Empty means pass. */
export function checkFixture(adapter: BankAdapter, f: LoadedFixture): string[] {
  const problems: string[] = [];
  const page = parsePage(f.url, f.html, f.title);
  const c = adapter.classify(page);
  if (c.view !== f.view) problems.push(`view: got ${c.view}, want ${f.view}`);
  if (c.layout !== f.layout) problems.push(`layout: got ${c.layout}, want ${f.layout}`);
  if ((c.notice ?? null) !== (f.notice ?? null)) problems.push(`notice: got ${c.notice ?? 'none'}, want ${f.notice ?? 'none'}`);
  if (!adapter.origins.includes(new URL(f.url).origin)) problems.push(`origin ${new URL(f.url).origin} not in adapter.origins`);
  if (f.accounts) {
    const got = adapter.extractAccounts(page);
    if (JSON.stringify(got) !== JSON.stringify(f.accounts)) {
      problems.push(`accounts: got ${JSON.stringify(got)}, want ${JSON.stringify(f.accounts)}`);
    }
  }
  if (f.fds) {
    for (const [last4, want] of Object.entries(f.fds)) {
      const target: AccountTarget = { id: `fixture-${last4}`, kind: 'savings', last4, hasFds: true };
      const got = adapter.extractFds(page, target);
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        problems.push(`fds for ${last4}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
      }
    }
  }
  return problems;
}

/** Pages keyed by URL, for FakeHost. */
export function fixturePages(set: FixtureSet): Record<string, FakePage> {
  const pages: Record<string, FakePage> = {};
  for (const f of set.fixtures) pages[f.url] = { html: f.html, title: f.title };
  return pages;
}

/** Defines the standard Jest suite for an adapter: coverage plus one test per saved page. */
export function describeAdapterFixtures(adapter: BankAdapter, dir: string): void {
  const set = loadFixtureSet(dir);
  describe(`${adapter.bank} adapter on saved pages`, () => {
    it('manifest is for this bank', () => {
      expect(set.bank).toBe(adapter.bank);
    });
    it('has a saved page for every declared (view, layout)', () => {
      expect(missingFixtures(adapter, set)).toEqual([]);
    });
    it('declares every (view, layout) its saved pages show', () => {
      expect(undeclaredFixtures(adapter, set)).toEqual([]);
    });
    for (const f of set.fixtures) {
      it(`${f.file} reads as ${f.view}/${f.layout}${f.notice ? ` (${f.notice})` : ''}`, () => {
        expect(checkFixture(adapter, f)).toEqual([]);
      });
    }
  });
}
