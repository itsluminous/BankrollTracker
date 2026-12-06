/**
 * PNB's login page can take a minute or more to arrive (one of its scripts, dganalytics.js, took
 * 30 s to over 90 s on 2026-12-06), and native refuses to read a window that is still loading. The
 * login must wait for the page, bounded, with the bar saying so, instead of failing as "The bank
 * page could not be driven" (host_error). A page that never arrives ends the login with its own
 * reason. Engine over the Capacitor host and the fake BankWebView plugin, on the synthetic PNB
 * pages. No browser and no network.
 */
import { pnbAdapter } from '../../adapters/pnb';
import { FakeClock } from '../../clock';
import { RefreshEngine } from '../../engine';
import type { RefreshEvent } from '../../events';
import { MemoryResultSink } from '../../prompter';
import { MemoryRefreshStore } from '../../storage';
import { fixedSecrets } from '../../testing/fake-host';
import { blockNetwork } from '../../testing/network-guard';
import { pnbHost, pnbLogin } from '../../testing/pnb-scenario';
import { stepCodes } from '../../testing/rig';
import { ScriptedPrompter, SENTINEL, settle } from '../../testing/scenario';
import { CapacitorRefreshHost } from '..';
import { FakeBankWebViewPlugin } from '../testing/fake-plugin';

blockNetwork();

function slowPnb(loginPageLoadMs: number, passwordPageLoadMs?: number, otpPageLoadMs?: number) {
  const clock = new FakeClock();
  const login = pnbLogin();
  const fake = pnbHost(clock, { loginPageLoadMs, passwordPageLoadMs, otpPageLoadMs }, [login.id]);
  const plugin = new FakeBankWebViewPlugin(fake);
  plugin.refuseSnapshotWhileLoading = true;
  const host = new CapacitorRefreshHost({
    plugin,
    adapters: [pnbAdapter],
    secrets: fixedSecrets({ [login.id]: { username: SENTINEL.username, password: SENTINEL.password } }),
    clock,
  });
  const sink = new MemoryResultSink();
  const store = new MemoryRefreshStore();
  const prompter = new ScriptedPrompter(clock, [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }]);
  let n = 0;
  const engine = new RefreshEngine({ host, adapters: [pnbAdapter], store, sink, prompter, clock, newId: () => `sl-${++n}` });
  // When each fill and click reached the page (fake-clock ms), to prove nothing was done before it loaded.
  const acted: number[] = [];
  for (const m of ['fill', 'click'] as const) {
    const orig = plugin[m].bind(plugin) as (o: never) => Promise<void>;
    (plugin as unknown as Record<string, (o: never) => Promise<void>>)[m] = (o: never) => {
      acted.push(clock.now());
      return orig(o);
    };
  }
  const events: RefreshEvent[] = [];
  const run = () => settle(clock, engine.run({ recordDate: '2026-12-06', mode: 'full', logins: [login], onEvent: (e) => void events.push(e) }));
  const actions = () => events.filter((e): e is Extract<RefreshEvent, { type: 'action' }> => e.type === 'action').map((e) => e.description);
  return { clock, fake, plugin, sink, run, actions, acted };
}

describe('PNB login page that is slow to arrive', () => {
  it('waits for a login page that takes 90 s, says so in the bar, and logs in', async () => {
    const r = slowPnb(90_000);
    const started = r.clock.now();
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=done');
    expect(summary.status).toBe('done');
    expect(r.actions()).toContain("Wait for PNB's page to load");
    // Nothing was typed or tapped before the page was there (90 s after the run started).
    expect(r.acted.length).toBeGreaterThan(0);
    expect(Math.min(...r.acted) - started).toBeGreaterThanOrEqual(90_000);
  });

  it('ends the login as page_not_loaded when the page never arrives, without typing anything', async () => {
    const r = slowPnb(30 * 60_000);
    const started = r.clock.now();
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=failed(page_not_loaded)', 'balance:1234=skipped(login_failed)', 'fds:1234=skipped(login_failed)', 'balance:5678=skipped(login_failed)']);
    expect(r.plugin.calls.some((c) => c.method === 'fill' || c.method === 'click')).toBe(false);
    // Bounded: the wait ends after about the 3-minute bound, not the 5-minute login window or later.
    expect(r.clock.now() - started).toBeLessThan(4 * 60_000);
    expect(r.sink.saves).toHaveLength(0);
  });

  it('waits for each slow page in turn: two pages slow for 2 3/4 minutes each still log in', async () => {
    const r = slowPnb(165_000, 165_000);
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=done');
  });

  it('does not start the wait over for a page that never arrives after a submit', async () => {
    // The password page never arrives after the User ID page's Continue. The submit's own wait for
    // the bank's answer takes the failed read for "the page moved on"; the read after it must not
    // wait another 3 minutes.
    const r = slowPnb(0, 30 * 60_000);
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=failed(page_not_loaded)');
    expect(r.plugin.calls.filter((c) => c.method === 'fill')).toHaveLength(1);
    const continueAt = Math.max(...r.acted);
    // 3 minutes of waiting plus the settle and the host's own retry around it (4 minutes here); a second
    // wait would make it 7.
    expect(r.clock.now() - continueAt).toBeLessThanOrEqual(4 * 60_000 + 15_000);
  });

  it('gives a later slow page its own wait once the timed-out page arrived', async () => {
    // The password page comes 3 2/3 minutes after Continue: just past the 3-minute wait, which fails
    // that read; the submit's wait takes the failure as "moved on", and the next read (after a
    // settle) finds the page. The OTP page after it is slow too and must get a wait of its own.
    const r = slowPnb(0, 220_000, 120_000);
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=done');
  });
});
