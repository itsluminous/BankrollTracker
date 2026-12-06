import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FakeClock } from '../clock';
import { secretRef } from '../secrets';
import { PageChangedError, TargetRefusedError } from '../host';
import type { PageSnapshot } from '../types';
import { exampleAdapter, parseAmount, parseDate } from '../adapters/example';
import {
  checkFixture,
  describeAdapterFixtures,
  loadFixtureSet,
  missingFixtures,
  parsePage,
  undeclaredFixtures,
} from '../testing/fixture-harness';
import { blockNetwork, NetworkBlockedError } from '../testing/network-guard';
import { EXAMPLE_FIXTURES, exampleHost, SENTINEL } from '../testing/scenario';

blockNetwork();

const guardFor = (snap: PageSnapshot) => ({ origin: new URL(snap.url).origin, loadId: snap.loadId, navSeq: snap.navSeq, blockers: [] as string[] });

describeAdapterFixtures(exampleAdapter, EXAMPLE_FIXTURES);

describe('adapter registry', () => {
  it('every adapter file has a saved-page set under __fixtures__ with the same name', () => {
    const dir = path.join(__dirname, '..', 'adapters');
    const names = fs.readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => f.replace(/\.ts$/, ''));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      expect(fs.existsSync(path.join(__dirname, '..', '__fixtures__', name, 'expected.json'))).toBe(true);
    }
  });
});

describe('fixture harness', () => {
  it('reports a saved page whose view the adapter does not declare for that layout', () => {
    const set = loadFixtureSet(EXAMPLE_FIXTURES);
    const extra = { ...set, fixtures: [...set.fixtures, { ...set.fixtures[0], file: 'mobile/x.html', view: 'captcha' as const, layout: 'mobile' as const }] };
    expect(undeclaredFixtures(exampleAdapter, extra)).toEqual(['mobile/x.html: captcha/mobile']);
  });

  it('requires every layout to declare the security prompt', () => {
    const set = loadFixtureSet(EXAMPLE_FIXTURES);
    const noPrompt = { ...exampleAdapter, viewsByLayout: { mobile: exampleAdapter.views.filter((v) => v !== 'security_prompt' && v !== 'captcha') } };
    expect(missingFixtures(noPrompt, set)).toEqual(['views for mobile must include "security_prompt"']);
  });

  it('fails when a declared (view, layout) has no saved page', () => {
    const set = loadFixtureSet(EXAMPLE_FIXTURES);
    const trimmed = { ...set, fixtures: set.fixtures.filter((f) => !(f.view === 'otp' && f.layout === 'mobile')) };
    expect(missingFixtures(exampleAdapter, trimmed)).toEqual(['otp/mobile']);
  });

  it('fails an adapter that declares a layout it has no pages for', () => {
    const set = loadFixtureSet(EXAMPLE_FIXTURES);
    const tabletOnly = { ...exampleAdapter, layouts: ['desktop', 'mobile', 'tablet'] as unknown as typeof exampleAdapter.layouts };
    expect(missingFixtures(tabletOnly, set)).toHaveLength(exampleAdapter.views.length);
  });

  it('reports a wrong classification and a wrong extraction', () => {
    const set = loadFixtureSet(EXAMPLE_FIXTURES);
    const accounts = set.fixtures.find((f) => f.view === 'accounts' && f.layout === 'desktop')!;
    expect(checkFixture(exampleAdapter, { ...accounts, view: 'fds' })).toEqual(['view: got accounts, want fds']);
    const wrong = { ...accounts, accounts: [{ last4: '1234', kind: 'savings' as const, balance: 1 }] };
    expect(checkFixture(exampleAdapter, wrong)[0]).toMatch(/^accounts: got/);
  });

  it('refuses a manifest entry that points outside its folder', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refresh-fixtures-'));
    fs.writeFileSync(path.join(dir, 'expected.json'), JSON.stringify({ bank: 'X', fixtures: [{ file: '../escape.html', url: 'https://x.example/', view: 'unknown', layout: 'desktop' }] }));
    expect(() => loadFixtureSet(dir)).toThrow(/outside its folder/);
  });

  it('parses saved pages inertly: scripts in a fixture never run', () => {
    const set = loadFixtureSet(EXAMPLE_FIXTURES);
    const login = set.fixtures.find((f) => f.file === 'desktop/login.html')!;
    expect(login.html).toContain('<script>');
    parsePage(login.url, login.html);
    expect((window as unknown as Record<string, unknown>).__fixtureScriptRan).toBeUndefined();
  });
});

describe('example adapter parsing helpers', () => {
  it('reads Indian-grouped and rupee amounts', () => {
    expect(parseAmount('1,23,456.78')).toBe(123456.78);
    expect(parseAmount('\u20b9 -2,500')).toBe(-2500);
    expect(parseAmount('n/a')).toBeNaN();
  });
  it('reads both date styles', () => {
    expect(parseDate('15/03/2027')).toBe('2027-03-15');
    expect(parseDate('1 Dec 2027')).toBe('2027-12-01');
    expect(parseDate('soon')).toBe('');
  });
});

describe('FakeHost', () => {
  it('serves pages, follows scripted clicks and redirects, and opens new windows', async () => {
    const clock = new FakeClock();
    const host = exampleHost(clock, { layout: 'mobile', newTabAfterLogin: true, otp: false });
    await host.navigate('https://bank.example/login', null);
    expect(host.currentUrl).toBe('https://m.bank.example/login');
    const snap = await host.snapshot();
    expect(snap.html).toContain('m-login');

    const g = guardFor(snap);
    await host.fill('input[name="uid"]', secretRef('login-1', 'username'), g);
    await host.fill('input[name="pwd"]', secretRef('login-1', 'password'), g);
    await host.fill('input[name="cap"]', SENTINEL.captcha, g);
    await host.click('button.m-submit', g);
    const wins = await host.windows();
    expect(wins).toHaveLength(2);
    expect(wins[1]).toMatchObject({ url: 'https://m.bank.example/app/home', focused: false });
    await host.focusWindow(wins[1].id);
    expect((await host.snapshot()).url).toBe('https://m.bank.example/app/home');
  });

  it('resolves secrets only inside fill and never puts a value in its log or errors', async () => {
    const clock = new FakeClock();
    const host = exampleHost(clock);
    await host.navigate('https://bank.example/login', null);
    const g = guardFor(await host.snapshot());
    await host.fill('#user', secretRef('login-1', 'username'), g);
    await host.fill('#pass', secretRef('login-1', 'password'), g);
    await host.fill('#user', 'typed-by-test', g);
    expect(host.fieldValue('#pass')).toBe(SENTINEL.password);
    const log = JSON.stringify(host.log);
    expect(log).not.toContain(SENTINEL.password);
    expect(log).not.toContain(SENTINEL.username);
    expect(log).not.toContain('typed-by-test');
    await expect(host.fill('#missing', secretRef('login-1', 'password'), g)).rejects.toBeInstanceOf(TargetRefusedError);
    const err = await host.fill('#user', secretRef('nobody', 'password'), g).catch((e: Error) => e);
    expect(String((err as Error).message)).not.toContain(SENTINEL.password);
  });

  it('refuses to fill or click on a different document or origin than the guard names', async () => {
    const clock = new FakeClock();
    const host = exampleHost(clock);
    await host.navigate('https://bank.example/login', null);
    const g = guardFor(await host.snapshot());
    host.userNavigate('https://bank.example/login'); // same URL, new document
    await expect(host.fill('#user', secretRef('login-1', 'password'), g)).rejects.toBeInstanceOf(PageChangedError);
    await expect(host.click('#login-btn', g)).rejects.toBeInstanceOf(PageChangedError);
    await expect(host.fill('#user', 'x', { ...guardFor(await host.snapshot()), origin: 'https://evil.example' })).rejects.toBeInstanceOf(
      PageChangedError,
    );
    expect(host.fieldValue('#user')).toBeUndefined();
  });

  it('keeps showing the old page while a submit started on the page is still loading', async () => {
    const clock = new FakeClock();
    const host = exampleHost(clock);
    await host.navigate('https://bank.example/login/otp', null);
    host.userSubmits('https://bank.example/app/home', 3000);
    expect((await host.snapshot()).url).toBe('https://bank.example/login/otp');
    const idle = host.waitFor({ kind: 'idle' }, 10_000);
    clock.advance(3000);
    await expect(idle).resolves.toBe(true);
    expect((await host.snapshot()).url).toBe('https://bank.example/app/home');
  });

  it('waits for a URL on the fake clock and times out', async () => {
    const clock = new FakeClock();
    const host = exampleHost(clock);
    await host.navigate('https://bank.example/login', null);
    const p = host.waitFor({ kind: 'url', pattern: /\/app\/home$/ }, 5000);
    clock.advance(1000);
    host.userNavigate('https://bank.example/app/home');
    clock.advance(1000);
    await expect(p).resolves.toBe(true);
    const q = host.waitFor({ kind: 'selector', selector: '#nope' }, 1000);
    for (let i = 0; i < 5; i++) {
      await Promise.resolve();
      clock.advance(500);
    }
    await expect(q).resolves.toBe(false);
  });
});

describe('network guard', () => {
  it('makes fetch and XMLHttpRequest throw', () => {
    expect(() => fetch('https://bank.example/')).toThrow(NetworkBlockedError);
    expect(() => new XMLHttpRequest()).toThrow(NetworkBlockedError);
  });
});
