import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FakeClock } from '../clock';
import { secretRef } from '../secrets';
import { exampleAdapter, parseAmount, parseDate } from '../adapters/example';
import {
  checkFixture,
  describeAdapterFixtures,
  loadFixtureSet,
  missingFixtures,
  parsePage,
} from '../testing/fixture-harness';
import { blockNetwork, NetworkBlockedError } from '../testing/network-guard';
import { EXAMPLE_FIXTURES, exampleHost, SENTINEL } from '../testing/scenario';

blockNetwork();

describeAdapterFixtures(exampleAdapter, EXAMPLE_FIXTURES);

describe('fixture harness', () => {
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
    await host.navigate('https://bank.example/login');
    expect(host.currentUrl).toBe('https://m.bank.example/login');
    const snap = await host.snapshot();
    expect(snap.html).toContain('m-login');

    await host.fill('input[name="uid"]', secretRef('login-1', 'username'));
    await host.fill('input[name="pwd"]', secretRef('login-1', 'password'));
    await host.fill('input[name="cap"]', SENTINEL.captcha);
    await host.click('button.m-submit');
    const wins = await host.windows();
    expect(wins).toHaveLength(2);
    expect(wins[1]).toMatchObject({ url: 'https://m.bank.example/app/home', focused: false });
    await host.focusWindow(wins[1].id);
    expect((await host.snapshot()).url).toBe('https://m.bank.example/app/home');
  });

  it('resolves secrets only inside fill and never puts a value in its log or errors', async () => {
    const clock = new FakeClock();
    const host = exampleHost(clock);
    await host.navigate('https://bank.example/login');
    await host.fill('#user', secretRef('login-1', 'username'));
    await host.fill('#pass', secretRef('login-1', 'password'));
    await host.fill('#user', 'typed-by-test');
    expect(host.fieldValue('#pass')).toBe(SENTINEL.password);
    const log = JSON.stringify(host.log);
    expect(log).not.toContain(SENTINEL.password);
    expect(log).not.toContain(SENTINEL.username);
    expect(log).not.toContain('typed-by-test');
    await expect(host.fill('#missing', secretRef('login-1', 'password'))).rejects.toThrow('element not found');
    const err = await host.fill('#user', secretRef('nobody', 'password')).catch((e: Error) => e);
    expect(String((err as Error).message)).not.toContain(SENTINEL.password);
  });

  it('waits for a URL on the fake clock and times out', async () => {
    const clock = new FakeClock();
    const host = exampleHost(clock);
    await host.navigate('https://bank.example/login');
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
