/**
 * The login lock over the Capacitor host and the fake BankWebView plugin (which refuses, like
 * native, any fill while the lock is not held, and a submit marked requireLock). The Refresh
 * screen shares the bank page with the person (setInteractive(true)) for the whole run; these
 * tests prove that at every fill and every login submit the person's touches and keys could not
 * reach the page, and that the page is theirs again afterwards. SYNTHETIC pages; no network.
 */
import { exampleAdapter } from '../../adapters/example';
import { pnbAdapter } from '../../adapters/pnb';
import { FakeClock } from '../../clock';
import { RefreshEngine } from '../../engine';
import { PageLockError, type ActGuard } from '../../host';
import { MemoryResultSink } from '../../prompter';
import { secretRef, type SecretResolver } from '../../secrets';
import { MemoryRefreshStore } from '../../storage';
import { fixedSecrets } from '../../testing/fake-host';
import { blockNetwork } from '../../testing/network-guard';
import { pnbHost, pnbLogin, SEL } from '../../testing/pnb-scenario';
import { stepCodes } from '../../testing/rig';
import { exampleHost, ScriptedPrompter, SENTINEL, settle } from '../../testing/scenario';
import { CapacitorRefreshHost } from '..';
import { FakeBankWebViewPlugin } from '../testing/fake-plugin';

blockNetwork();

const D = 'https://bank.example';

function exampleSetup() {
  const clock = new FakeClock();
  const fake = exampleHost(clock);
  const plugin = new FakeBankWebViewPlugin(fake);
  const resolved: string[] = [];
  const base = fixedSecrets({ 'login-1': { username: SENTINEL.username, password: SENTINEL.password } });
  const secrets: SecretResolver = {
    async resolve(ref, signal) {
      resolved.push(ref.field);
      return base.resolve(ref, signal);
    },
  };
  const host = new CapacitorRefreshHost({ plugin, adapters: [exampleAdapter], secrets, clock });
  return { clock, fake, plugin, host, resolved };
}

async function guardFor(host: CapacitorRefreshHost): Promise<ActGuard> {
  const s = await host.snapshot();
  return { origin: new URL(s.url).origin, loadId: s.loadId, navSeq: s.navSeq, blockers: exampleAdapter.blockers };
}

const methods = (p: FakeBankWebViewPlugin) => p.calls.map((c) => (c.method === 'setLoginLock' ? `lock:${JSON.parse(c.json).locked}` : c.method));

describe('PNB on a shared page: the person can use it, except while the app types the login', () => {
  it('every fill and every login submit happen with the page closed to the person; the reads happen on the shared page', async () => {
    const clock = new FakeClock();
    const login = pnbLogin();
    const plugin = new FakeBankWebViewPlugin(pnbHost(clock, {}, [login.id]));
    // The Refresh screen shares the page with the person for the whole run.
    plugin.interactive = true;
    const host = new CapacitorRefreshHost({
      plugin,
      adapters: [pnbAdapter],
      secrets: fixedSecrets({ [login.id]: { username: SENTINEL.username, password: SENTINEL.password } }),
      clock,
    });
    const prompter = new ScriptedPrompter(clock, [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }]);
    let n = 0;
    const engine = new RefreshEngine({ host, adapters: [pnbAdapter], store: new MemoryRefreshStore(), sink: new MemoryResultSink(), prompter, clock, newId: () => `lk-${++n}` });
    const summary = await settle(clock, engine.run({ recordDate: '2026-12-05', mode: 'full', logins: [login] }));
    expect(stepCodes(summary)).toEqual(['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done']);

    const fills = plugin.acts.filter((a) => a.method === 'fill');
    expect(fills.map((a) => a.selector)).toEqual([SEL.userId, SEL.password, SEL.captcha, SEL.otp]);
    expect(fills.every((a) => !a.touchesReachPage)).toBe(true);
    const submits = plugin.acts.filter((a) => a.method === 'click' && a.requireLock);
    expect(submits.map((a) => a.selector)).toEqual([SEL.userIdSubmit, SEL.loginSubmit, SEL.otpSubmit]);
    expect(submits.every((a) => !a.touchesReachPage)).toBe(true);
    // Account Summary and the FD pages are read with the page the person's to use.
    const reads = plugin.acts.filter((a) => a.method === 'click' && !a.requireLock);
    expect(reads.map((a) => a.selector)).toContain(SEL.manageAccounts);
    expect(reads.every((a) => a.touchesReachPage)).toBe(true);
    // Back to shared when the run is over.
    expect(plugin.loginLocked).toBe(false);
    expect(plugin.touchesReachPage()).toBe(true);
    // The CAPTCHA was asked while the page was open: the lock never waits on the person.
    const locks = plugin.calls.filter((c) => c.method === 'setLoginLock').map((c) => JSON.parse(c.json).locked);
    expect(locks).toEqual([true, false, true, false, true, false]);
  });
});

describe('CapacitorRefreshHost.setPageLock and fill', () => {
  it('a fill outside the engine\'s lock takes the lock itself, types, and gives the page back', async () => {
    const { host, plugin } = exampleSetup();
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    plugin.calls.length = 0;
    await host.fill('#user', secretRef('login-1', 'username'), g);
    expect(methods(plugin)).toEqual(['lock:true', 'fill', 'lock:false']);
    expect(plugin.loginLocked).toBe(false);
  });

  it('inside the engine\'s lock, a fill neither takes nor releases it, and the submit is marked so native checks the lock', async () => {
    const { host, plugin } = exampleSetup();
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    plugin.calls.length = 0;
    await host.setPageLock(true);
    await host.fill('#user', secretRef('login-1', 'username'), g);
    await host.fill('#pass', secretRef('login-1', 'password'), g);
    await host.click('#login-btn', g);
    await host.setPageLock(false);
    expect(methods(plugin)).toEqual(['lock:true', 'fill', 'fill', 'click', 'lock:false']);
    expect(JSON.parse(plugin.calls[3].json)).toMatchObject({ selector: '#login-btn', requireLock: true });
  });

  it('a click outside the lock is not marked: a read on the shared page is never refused for the lock', async () => {
    const { host, plugin } = exampleSetup();
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    plugin.calls.length = 0;
    await host.click('#login-btn', g);
    expect(JSON.parse(plugin.calls[0].json)).not.toHaveProperty('requireLock');
  });

  it('a lock native refuses: nothing is resolved or typed, and the fill rejects', async () => {
    const { host, plugin, resolved } = exampleSetup();
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    plugin.calls.length = 0;
    plugin.failNext.setLoginLock = 'CLOSED';
    await expect(host.fill('#pass', secretRef('login-1', 'password'), g)).rejects.toEqual(new PageLockError('CLOSED'));
    expect(resolved).toEqual([]);
    expect(plugin.calls.map((c) => c.method)).toEqual(['setLoginLock']);
    // No hold was left behind: the next take asks native again.
    await host.setPageLock(true);
    expect(plugin.loginLocked).toBe(true);
  });

  it('native refusing a fill for the lock (NOT_LOCKED) is a plain failure, never retried, and the value went nowhere', async () => {
    const { host, plugin } = exampleSetup();
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    // The lock is lost between the take and the fill (as a session closing natively would).
    const real = plugin.fill.bind(plugin);
    plugin.fill = async (o) => {
      plugin.loginLocked = false;
      return real(o);
    };
    await expect(host.fill('#pass', secretRef('login-1', 'password'), g)).rejects.toBeInstanceOf(PageLockError);
    expect(plugin.calls.filter((c) => c.method === 'fill')).toHaveLength(1);
    expect(plugin.acts).toEqual([]);
  });

  it('a submit marked requireLock is refused natively once the lock is gone', async () => {
    const { host, plugin } = exampleSetup();
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    await host.setPageLock(true);
    plugin.loginLocked = false; // lost natively
    await expect(host.click('#login-btn', g)).rejects.toBeInstanceOf(PageLockError);
    expect(plugin.acts).toEqual([]);
  });

  it('a new login session drops any hold left over: the next take asks native again', async () => {
    const { host, plugin } = exampleSetup();
    await host.navigate(`${D}/login`, null);
    await host.setPageLock(true);
    await host.navigate(`${D}/login`, null);
    plugin.calls.length = 0;
    await host.setPageLock(true);
    expect(methods(plugin)).toEqual(['lock:true']);
    expect(plugin.loginLocked).toBe(true);
  });

  it('close ends every hold: a release after it asks nothing, and the next take asks native again', async () => {
    const { host, plugin } = exampleSetup();
    await host.navigate(`${D}/login`, null);
    await host.setPageLock(true);
    await host.close();
    expect(plugin.loginLocked).toBe(false);
    plugin.calls.length = 0;
    await host.setPageLock(false);
    expect(plugin.calls).toEqual([]);
    await host.setPageLock(true);
    expect(methods(plugin)).toEqual(['lock:true']);
  });

  it('the lock carries no value across the bridge', async () => {
    const { host, plugin } = exampleSetup();
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    await host.fill('#pass', secretRef('login-1', 'password'), g);
    const lockJson = plugin.calls.filter((c) => c.method === 'setLoginLock').map((c) => c.json);
    expect(lockJson).toEqual(['{"locked":true}', '{"locked":false}']);
    expect(plugin.nonFillJson()).not.toContain(SENTINEL.password);
  });
});
