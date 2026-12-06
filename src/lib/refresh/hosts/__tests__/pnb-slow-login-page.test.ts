/**
 * PNB's login page can take a minute or more to arrive: the page waits on a slow script of the
 * bank's (dganalytics.js, 30 s to over 90 s on 2026-12-06) before it draws anything, and native
 * refuses to read a window that is still loading. The login must wait for the page, bounded, with
 * the bar saying so, instead of failing as "The bank page could not be driven" (host_error). A page
 * that never arrives ends the login with its own reason. Engine over the Capacitor host and the
 * fake BankWebView plugin, on the synthetic PNB pages. No browser and no network.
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

function slowPnb(loginPageLoadMs: number) {
  const clock = new FakeClock();
  const login = pnbLogin();
  const fake = pnbHost(clock, { loginPageLoadMs }, [login.id]);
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
  const events: RefreshEvent[] = [];
  const run = () => settle(clock, engine.run({ recordDate: '2026-12-06', mode: 'full', logins: [login], onEvent: (e) => void events.push(e) }));
  const actions = () => events.filter((e): e is Extract<RefreshEvent, { type: 'action' }> => e.type === 'action').map((e) => e.description);
  return { clock, fake, plugin, sink, run, actions };
}

describe('PNB login page that is slow to arrive', () => {
  it('waits for a login page that takes 90 s, says so in the bar, and logs in', async () => {
    const r = slowPnb(90_000);
    const summary = await r.run();
    expect(stepCodes(summary)[0]).toBe('login=done');
    expect(summary.status).toBe('done');
    expect(r.actions()).toContain("Wait for PNB's page to load");
    // Nothing was typed or tapped before the page was there.
    const firstFill = r.plugin.calls.findIndex((c) => c.method === 'fill');
    expect(firstFill).toBeGreaterThan(0);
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
});
