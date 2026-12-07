/**
 * v0.1.7 on kupraki's phone: every PNB step was done and the app had logged out of PNB, then the
 * run sat for minutes on "Wait for PNB's page to load" over PNB's logged-out page before it ended.
 * The logout is best effort: a page the bank is still loading after a logout click is not one to
 * wait three minutes for (pageLoadMs is for login pages). Engine over the Capacitor host and the
 * fake BankWebView plugin, which refuses to read a window that is still loading, as native does.
 * Synthetic and scrubbed pages only; nothing contacts a bank.
 */
import type { BankAdapter } from '../../adapter';
import { hdfcAdapter } from '../../adapters/hdfc';
import { pnbAdapter } from '../../adapters/pnb';
import { FakeClock } from '../../clock';
import { RefreshEngine } from '../../engine';
import type { RefreshEvent } from '../../events';
import { MemoryResultSink } from '../../prompter';
import { MemoryRefreshStore } from '../../storage';
import type { FakeHost } from '../../testing/fake-host';
import { fixedSecrets } from '../../testing/fake-host';
import { hdfcHost, hdfcLogin, hdfcPerson, SEL as HDFC_SEL, type HdfcScenario } from '../../testing/hdfc-scenario';
import { blockNetwork } from '../../testing/network-guard';
import { PNB_LOGGED_OUT, pnbHost, pnbLogin, SEL as PNB_SEL } from '../../testing/pnb-scenario';
import { stepCodes } from '../../testing/rig';
import { ScriptedPrompter, SENTINEL, settle } from '../../testing/scenario';
import type { LoginTarget } from '../../types';
import { CapacitorRefreshHost } from '..';
import { FakeBankWebViewPlugin, NativeError } from '../testing/fake-plugin';

blockNetwork();

const NEVER = 30 * 60_000;
/** The engine's settle after a click (settleMs, 15 s), and a second to spare. */
const AFTER_CLICK_SETTLE_MS = 16_000;
/** That settle, plus the phone host's one retry of a refused read (15 s). */
const SETTLE_AND_HOST_RETRY_MS = 31_000;

function rig(adapter: BankAdapter, fake: (clock: FakeClock) => FakeHost, login: LoginTarget, logoutSelectors: string[], person?: (c: FakeClock, f: FakeHost) => void) {
  const clock = new FakeClock();
  const host0 = fake(clock);
  person?.(clock, host0);
  const plugin = new FakeBankWebViewPlugin(host0);
  plugin.refuseSnapshotWhileLoading = true;
  const host = new CapacitorRefreshHost({
    plugin,
    adapters: [adapter],
    secrets: fixedSecrets({ [login.id]: { username: SENTINEL.username, password: SENTINEL.password } }),
    clock,
  });
  const sink = new MemoryResultSink();
  const prompter = new ScriptedPrompter(clock, [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }]);
  let n = 0;
  const engine = new RefreshEngine({ host, adapters: [adapter], store: new MemoryRefreshStore(), sink, prompter, clock, newId: () => `lo-${++n}` });
  // When the first logout click reached the page (fake-clock ms).
  let logoutAt: number | null = null;
  const click = plugin.click.bind(plugin);
  plugin.click = (o) => {
    if (logoutAt === null && logoutSelectors.includes(o.selector)) logoutAt = clock.now();
    return click(o);
  };
  const events: RefreshEvent[] = [];
  const run = () => settle(clock, engine.run({ recordDate: '2026-12-07', mode: 'full', logins: [login], onEvent: (e) => void events.push(e) }));
  const actions = () => events.filter((e): e is Extract<RefreshEvent, { type: 'action' }> => e.type === 'action').map((e) => e.description);
  return { clock, fake: host0, plugin, sink, run, actions, logoutAt: () => logoutAt };
}

function pnbRig(loggedOutPageLoadMs?: number) {
  const login = pnbLogin('pnb-1', { accounts: [{ id: 'pnb-1-sav', kind: 'savings', last4: '0000', hasFds: true }] });
  return rig(pnbAdapter, (c) => pnbHost(c, { realLoggedIn: true, otp: false, popup: false, loggedOutPageLoadMs }, [login.id]), login, [PNB_SEL.logout]);
}

function hdfcRig(sc: HdfcScenario) {
  const login = hdfcLogin('hdfc-1', { loginMode: 'user_types' });
  return rig(hdfcAdapter, (c) => hdfcHost(c, sc, [login.id]), login, [HDFC_SEL.logout], (c, f) =>
    hdfcPerson(c, f, { typesCredentials: true, tapsSignIn: true, typesOtp: true }),
  );
}

describe('a slow page after the logout click', () => {
  it("PNB: the run ends soon after Logout when PNB's logged-out page keeps loading (it waited 3+ minutes on v0.1.7)", async () => {
    const r = pnbRig(NEVER);
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:0000=done', 'fds:0000=done']);
    expect(summary.status).toBe('done');
    expect(r.sink.saves.find((s) => s.accountId === 'pnb-1-sav')?.balance).toBe(123456.78);
    const logoutAt = r.logoutAt();
    expect(logoutAt).not.toBeNull();
    expect(r.clock.now() - (logoutAt as number)).toBeLessThanOrEqual(AFTER_CLICK_SETTLE_MS);
    // No wait for the logged-out page is announced, and nothing is clicked after Logout.
    const at = r.actions().indexOf('Click "Logout"');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(r.actions().slice(at)).not.toContain("Wait for PNB's page to load");
    expect(r.fake.clicks().at(-1)).toBe(PNB_SEL.logout);
  });

  it('PNB: a logged-out page reported idle whose read the host still refuses (a navigation began in between) ends the logout at once', async () => {
    const r = pnbRig();
    const snapshot = r.plugin.snapshot.bind(r.plugin);
    // Native's own short retries take time before it refuses.
    r.plugin.snapshot = () => (r.logoutAt() === null ? snapshot() : r.clock.sleep(3_000).then(() => Promise.reject(new NativeError('PAGE_CHANGED'))));
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.clock.now() - (r.logoutAt() as number)).toBeLessThanOrEqual(SETTLE_AND_HOST_RETRY_MS);
    const at = r.actions().indexOf('Click "Logout"');
    expect(at).toBeGreaterThanOrEqual(0);
    expect(r.actions().slice(at)).not.toContain("Wait for PNB's page to load");
  });

  it('PNB: a logged-out page that loads at once still ends the run at once', async () => {
    const r = pnbRig();
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.fake.currentUrl).toBe(PNB_LOGGED_OUT);
    expect(r.clock.now() - (r.logoutAt() as number)).toBeLessThanOrEqual(1_000);
  });

  it("HDFC: a logged-out page that keeps loading after the confirmation never holds the run (the logout's last click is the confirmation)", async () => {
    const r = hdfcRig({ loggedOutLoadMs: NEVER });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.fake.clicks().slice(-2)).toEqual([HDFC_SEL.logout, HDFC_SEL.logoutConfirm]);
    expect(r.clock.now() - (r.logoutAt() as number)).toBeLessThanOrEqual(AFTER_CLICK_SETTLE_MS);
  });

  it('HDFC: a confirmation page that keeps loading ends the logout soon, nothing clicked on it', async () => {
    const r = hdfcRig({ logoutConfirmLoadMs: NEVER });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.fake.clicks().at(-1)).toBe(HDFC_SEL.logout);
    expect(r.clock.now() - (r.logoutAt() as number)).toBeLessThanOrEqual(AFTER_CLICK_SETTLE_MS);
  });

  it('HDFC: a confirmation page that is slow but arrives within the settle is still confirmed', async () => {
    const r = hdfcRig({ logoutConfirmLoadMs: 5_000 });
    const summary = await r.run();
    expect(summary.status).toBe('done');
    expect(r.fake.clicks().slice(-2)).toEqual([HDFC_SEL.logout, HDFC_SEL.logoutConfirm]);
  });
});
