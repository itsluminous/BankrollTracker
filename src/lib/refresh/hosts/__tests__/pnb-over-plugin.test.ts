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
import { PNB, pnbHost, pnbLogin, SEL, type PnbScenario } from '../../testing/pnb-scenario';
import { stepCodes } from '../../testing/rig';
import { ScriptedPrompter, SENTINEL, settle, type Answer } from '../../testing/scenario';
import type { LoginTarget } from '../../types';
import { CapacitorRefreshHost } from '..';
import { FakeBankWebViewPlugin } from '../testing/fake-plugin';

blockNetwork();

function pnbOverPlugin(o: { scenario?: PnbScenario; answers: Answer[]; login?: LoginTarget }) {
  const clock = new FakeClock();
  const login = o.login ?? pnbLogin();
  const fake = pnbHost(clock, o.scenario, [login.id]);
  const plugin = new FakeBankWebViewPlugin(fake);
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
  return { fake, plugin, sink, store, prompter, run };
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
    // The native scope is exactly PNB's origin, and the new tab was focused over the bridge.
    expect(r.plugin.scope).toEqual([PNB]);
    expect(r.plugin.calls.filter((c) => c.method === 'focusWindow')).toHaveLength(1);
    // Every click crossed the bridge with a guard; both FD detail pages were opened and left.
    const clicks = r.plugin.calls.filter((c) => c.method === 'click').map((c) => JSON.parse(c.json));
    expect(clicks.every((a) => a?.guard?.origin === PNB)).toBe(true);
    expect(clicks.map((a) => a.selector)).toEqual(
      expect.arrayContaining([SEL.fdLink(1), SEL.fdLink(3), SEL.back, SEL.userIdSubmit, SEL.loginSubmit]),
    );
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

  it('stores fd_owner_ambiguous through the store validation and still saves balances', async () => {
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
