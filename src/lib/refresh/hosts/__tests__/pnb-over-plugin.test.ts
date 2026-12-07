/**
 * PNB through the engine over the Capacitor host and the fake BankWebView
 * plugin, on the SYNTHETIC PNB pages. This checks that the PNB engine
 * extensions (multi-page login, new tab, FD detail pages, the adapter's
 * CAPTCHA limit, fd_owner_ambiguous) work over the bridge the app uses, not
 * only over the engine's FakeHost. No browser and no network.
 */
import { pnbAdapter } from '../../adapters/pnb';
import { FakeClock } from '../../clock';
import { RefreshEngine } from '../../engine';
import { MemoryResultSink } from '../../prompter';
import { MemoryRefreshStore } from '../../storage';
import { fixedSecrets } from '../../testing/fake-host';
import { blockNetwork } from '../../testing/network-guard';
import { PNB, PNB_LANDING, pnbHost, pnbLogin, SEL, type PnbScenario } from '../../testing/pnb-scenario';
import { stepCodes } from '../../testing/rig';
import { ScriptedPrompter, SENTINEL, settle, type Answer } from '../../testing/scenario';
import type { LoginTarget } from '../../types';
import { PageChangedError } from '../../host';
import { CapacitorRefreshHost } from '..';
import { FakeBankWebViewPlugin } from '../testing/fake-plugin';

blockNetwork();

function pnbOverPlugin(o: { scenario?: PnbScenario; answers: Answer[]; login?: LoginTarget; nativeIdle?: boolean }) {
  const clock = new FakeClock();
  const login = o.login ?? pnbLogin();
  const fake = pnbHost(clock, o.scenario, [login.id]);
  const plugin = new FakeBankWebViewPlugin(fake);
  plugin.nativeIdleOnBlank = o.nativeIdle ?? false;
  const host = new CapacitorRefreshHost({
    plugin,
    adapters: [pnbAdapter],
    secrets: fixedSecrets({ [login.id]: { username: SENTINEL.username, password: SENTINEL.password } }),
    clock,
  });
  const sink = new MemoryResultSink();
  const store = new MemoryRefreshStore();
  const prompter = new ScriptedPrompter(clock, [...o.answers]);
  let n = 0;
  const engine = new RefreshEngine({ host, adapters: [pnbAdapter], store, sink, prompter, clock, newId: () => `pp-${++n}` });
  const run = () => settle(clock, engine.run({ recordDate: '2026-12-05', mode: 'full', logins: [login] }));
  return { clock, fake, plugin, host, sink, store, prompter, run };
}

describe('PNB over the Capacitor host', () => {
  it('runs the full desktop flow: new tab, two login pages, OTP, summary and both FD detail pages', async () => {
    const r = pnbOverPlugin({ scenario: { newTabDelayMs: 1500 }, answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }] });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done']);
    expect(r.sink.saves.map((s) => [s.accountId, s.balance, s.fds])).toEqual([
      [
        'pnb-1-acc-1234',
        123456.78,
        [
          { principal: 50000, maturityDate: '2027-03-15' },
          { principal: 100000, maturityDate: '2027-12-01' },
        ],
      ],
      ['pnb-1-acc-5678', -2500, undefined],
    ]);
    // The native scope is exactly PNB's two origins, and the new tab was focused over the bridge.
    expect(r.plugin.scope).toEqual([PNB, PNB_LANDING]);
    expect(r.plugin.calls.filter((c) => c.method === 'focusWindow')).toHaveLength(1);
    // Every click crossed the bridge with a guard; both FD detail pages were opened and left.
    const clicks = r.plugin.calls.filter((c) => c.method === 'click').map((c) => JSON.parse(c.json));
    expect(clicks.every((a) => a?.guard?.origin === PNB)).toBe(true);
    expect(clicks.map((a) => a.selector)).toEqual([
      SEL.userIdSubmit,
      SEL.loginSubmit,
      SEL.otpSubmit,
      SEL.popupOk,
      SEL.manageAccounts,
      SEL.summaryItem,
      SEL.fdLink(1),
      SEL.back,
      SEL.fdLink(3),
      SEL.back,
      SEL.logout,
    ]);
    // Credentials crossed the bridge only inside fill calls.
    const other = r.plugin.nonFillJson();
    for (const v of [SENTINEL.username, SENTINEL.password, SENTINEL.otp, SENTINEL.captcha]) expect(other).not.toContain(v);
  });

  it("keeps PNB's own CAPTCHA limit of two tries over the bridge", async () => {
    const r = pnbOverPlugin({ answers: [{ value: 'AAAA' }, { value: 'BBBB' }, { value: 'CCCC' }] });
    const summary = await r.run();
    expect(summary.steps[0]).toMatchObject({ status: 'failed', errorCode: 'captcha_wrong' });
    expect(r.prompter.requests.map((q) => [q.attempt, q.maxAttempts])).toEqual([
      [1, 2],
      [2, 2],
    ]);
    const submits = r.plugin.calls.filter((c) => c.method === 'click' && JSON.parse(c.json).selector === SEL.loginSubmit);
    expect(submits).toHaveLength(2);
  });

  it('fails FD steps as fd_owner_ambiguous (accepted by the run store) and still saves balances', async () => {
    const login = pnbLogin('pnb-1', {
      accounts: [
        { id: 'a-1234', kind: 'savings', last4: '1234', hasFds: true },
        { id: 'a-4321', kind: 'savings', last4: '4321', hasFds: true },
      ],
    });
    const r = pnbOverPlugin({ login, scenario: { otp: false }, answers: [{ value: SENTINEL.captcha }] });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([
      'login=done',
      'balance:1234=done',
      'fds:1234=failed(fd_owner_ambiguous)',
      'balance:4321=done',
      'fds:4321=failed(fd_owner_ambiguous)',
    ]);
    expect(r.sink.saves.map((s) => s.accountId)).toEqual(['a-1234', 'a-4321']);
  });
});

describe('PNB new tab over a native-like plugin', () => {
  it('waits for a new tab that sits on about:blank even when native reports it idle at once', async () => {
    const r = pnbOverPlugin({
      scenario: { newTabDelayMs: 1500 },
      answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }],
      nativeIdle: true,
    });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done']);
  });
});

describe('PNB new tab that never loads', () => {
  it('fails as unexpected_origin within the blank-tab budget instead of waiting out every idle wait', async () => {
    const r = pnbOverPlugin({ scenario: { newTabDelayMs: 600_000 }, answers: [], nativeIdle: true });
    const start = r.clock.now();
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(unexpected_origin)');
    // The tab opens from Continue, whose 30 s submit-response wait comes first. Then the default
    // newTabBlankMs, 60 s, the engine's own about:blank tolerance (four settle waits); after it,
    // later idle waits on that tab return at once instead of each running 15 s again.
    expect(r.clock.now() - start).toBeLessThanOrEqual(30_000 + 61_000);
  });

  it('a slow but legitimate tab (blank for 50 s) still logs in', async () => {
    const r = pnbOverPlugin({
      scenario: { newTabDelayMs: 50_000 },
      answers: [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }],
      nativeIdle: true,
    });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done']);
  });
});

describe('CapacitorRefreshHost snapshot during a navigation', () => {
  it('waits for the page to settle and reads again when native refuses a snapshot mid-load', async () => {
    const r = pnbOverPlugin({ answers: [] });
    await r.host.navigate(`${PNB}/`, null);
    r.plugin.failNext.snapshot = 'PAGE_CHANGED';
    const s = await r.host.snapshot();
    expect(s.url.startsWith(PNB)).toBe(true);
    const methods = r.plugin.calls.map((c) => c.method);
    expect(methods.slice(-4)).toEqual(['snapshot', 'waitIdle', 'windows', 'snapshot']);
  });

  it('still reports the page change when the page keeps loading, after exactly one wait', async () => {
    const r = pnbOverPlugin({ answers: [] });
    await r.host.navigate(`${PNB}/`, null);
    const real = r.plugin.snapshot.bind(r.plugin);
    let n = 0;
    r.plugin.snapshot = async () => {
      n++;
      r.plugin.failNext.snapshot = 'PAGE_CHANGED';
      return real();
    };
    const before = r.plugin.calls.length;
    await expect(r.host.snapshot()).rejects.toBeInstanceOf(PageChangedError);
    expect(n).toBe(2);
    expect(r.plugin.calls.slice(before).map((c) => c.method)).toEqual(['snapshot', 'waitIdle', 'windows', 'snapshot']);
  });

  it('an abort while waiting to read again ends the native wait and rejects as an abort', async () => {
    const r = pnbOverPlugin({ answers: [] });
    await r.host.navigate(`${PNB}/`, null);
    const ac = new AbortController();
    r.plugin.failNext.snapshot = 'PAGE_CHANGED';
    let waiting = false;
    // A native wait that only ends when cancelled, like a page that keeps loading.
    r.plugin.waitIdle = () => {
      waiting = true;
      return new Promise<{ ok: boolean }>(() => undefined);
    };
    const p = r.host.snapshot(ac.signal).catch((e: unknown) => e);
    for (let i = 0; i < 20 && !waiting; i++) await Promise.resolve();
    expect(waiting).toBe(true);
    ac.abort();
    const err = await p;
    expect((err as Error).name).toBe('AbortError');
    expect(r.plugin.cancelled).toBe(1);
  });

  it('after a blank tab loads, the idle wait asks native for idle once more', async () => {
    const r = pnbOverPlugin({ answers: [] });
    await r.host.navigate(`${PNB}/`, null);
    const seq: string[] = [];
    const realWindows = r.plugin.windows.bind(r.plugin);
    let blank = 2;
    r.plugin.windows = async () => {
      const w = await realWindows();
      seq.push(blank > 0 ? 'windows:blank' : 'windows:page');
      return blank-- > 0 ? { windows: w.windows.map((x) => (x.focused ? { ...x, url: 'about:blank' } : x)) } : w;
    };
    r.plugin.waitIdle = async () => {
      seq.push('waitIdle');
      return { ok: true };
    };
    expect(await settle(r.clock, r.host.waitFor({ kind: 'idle' }, 15_000))).toBe(true);
    expect(seq).toEqual(['waitIdle', 'windows:blank', 'waitIdle', 'windows:blank', 'waitIdle', 'windows:page', 'waitIdle']);
  });
});
