/**
 * Every login opens its own native bank session (setScope): the plugin closes
 * the previous login's windows and gives the new login empty cookies and web
 * storage before its first page loads. These tests pin the host's half of
 * that contract; the native half is proved on a device by
 * BankWebViewInstrumentedTest#aSecondLoginOfTheSameBankSeesNoneOfTheFirstLoginsSession.
 *
 * Failing first on master: the two refused-session tests (the host kept the
 * previous login's scope when the new session was refused) and the
 * new-window test (the engine took each login's own new window for a tab the
 * bank opened). The others pin the ordering the native fix relies on (a
 * setScope right before every login's first page, and close at the end);
 * they already held on master.
 */
import { exampleAdapter } from '../../adapters/example';
import { FakeClock } from '../../clock';
import { RefreshEngine } from '../../engine';
import { type ActGuard } from '../../host';
import { MemoryResultSink } from '../../prompter';
import { MemoryRefreshStore } from '../../storage';
import { fixedSecrets } from '../../testing/fake-host';
import { blockNetwork } from '../../testing/network-guard';
import { exampleHost, exampleLogin, ScriptedPrompter, SENTINEL, settle } from '../../testing/scenario';
import { BankWebViewError, CapacitorRefreshHost, OutOfScopeError } from '..';
import { FakeBankWebViewPlugin } from '../testing/fake-plugin';

blockNetwork();

const D = 'https://bank.example';
const LOGIN_URL = exampleAdapter.loginUrl;

function setup(loginIds: string[] = ['login-1']) {
  const clock = new FakeClock();
  const fake = exampleHost(clock, {}, loginIds);
  const plugin = new FakeBankWebViewPlugin(fake);
  const creds = Object.fromEntries(loginIds.map((id) => [id, { username: SENTINEL.username, password: SENTINEL.password }]));
  const host = new CapacitorRefreshHost({ plugin, adapters: [exampleAdapter], secrets: fixedSecrets(creds), clock });
  return { clock, fake, plugin, host };
}

async function guardFor(host: CapacitorRefreshHost): Promise<ActGuard> {
  const s = await host.snapshot();
  return { origin: new URL(s.url).origin, loadId: s.loadId, navSeq: s.navSeq, blockers: exampleAdapter.blockers };
}

/** Indices of the unguarded navigations (a login opening its bank). */
function loginOpens(plugin: FakeBankWebViewPlugin): number[] {
  return plugin.calls.flatMap((c, i) => (c.method === 'navigate' && !('guard' in JSON.parse(c.json)) ? [i] : []));
}

describe('a login opens its own bank session', () => {
  it('a second login of the same bank asks native for a new session before its first navigation', async () => {
    const { host, plugin } = setup();
    await host.navigate(`${D}/login`, null);
    await host.navigate(`${D}/login`, null);
    expect(plugin.calls.map((c) => c.method)).toEqual(['setScope', 'navigate', 'setScope', 'navigate']);
    expect(plugin.sessions).toBe(2);
  });

  it('a refused session navigates nowhere, reports the code and leaves no bank in scope', async () => {
    const { host, plugin } = setup();
    await host.navigate(`${D}/login`, null);
    const loginOne = await guardFor(host);
    plugin.failNext.setScope = 'ISOLATION_UNAVAILABLE';
    const before = plugin.calls.length;
    const err = await host.navigate(`${D}/login`, null).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BankWebViewError);
    expect((err as BankWebViewError).code).toBe('ISOLATION_UNAVAILABLE');
    expect(plugin.calls.slice(before).map((c) => c.method)).toEqual(['setScope']);
    // Nothing of login one stays reachable: the next action is refused before it reaches native.
    await expect(host.fill('#user', 'v', loginOne)).rejects.toBeInstanceOf(OutOfScopeError);
    await expect(host.click('#submit', loginOne)).rejects.toBeInstanceOf(OutOfScopeError);
    expect(plugin.calls.slice(before).map((c) => c.method)).toEqual(['setScope']);
  });

  it("a login window native cannot open leaves nothing in scope", async () => {
    const { host, plugin } = setup();
    plugin.failNext.navigate = 'SESSION_FAILED';
    const err = await host.navigate(`${D}/login`, null).catch((e: unknown) => e);
    expect((err as BankWebViewError).code).toBe('SESSION_FAILED');
    const before = plugin.calls.length;
    const g = { origin: D, loadId: 'l', navSeq: 0, blockers: exampleAdapter.blockers };
    await expect(host.fill('#user', 'v', g)).rejects.toBeInstanceOf(OutOfScopeError);
    await expect(host.navigate(`${D}/app/home`, g)).rejects.toBeInstanceOf(OutOfScopeError);
    expect(plugin.calls.length).toBe(before);
  });

  it('any other failed login navigate also leaves nothing in scope', async () => {
    const { host, plugin } = setup();
    plugin.failNext.navigate = 'CLOSED';
    await expect(host.navigate(`${D}/login`, null)).rejects.toBeInstanceOf(BankWebViewError);
    const before = plugin.calls.length;
    const g = { origin: D, loadId: 'l', navSeq: 0, blockers: exampleAdapter.blockers };
    await expect(host.click('#submit', g)).rejects.toBeInstanceOf(OutOfScopeError);
    expect(plugin.calls.length).toBe(before);
  });

  it('an aborted login navigate keeps the session that setScope opened', async () => {
    const { host, plugin } = setup();
    const ac = new AbortController();
    const realNavigate = plugin.navigate.bind(plugin);
    plugin.navigate = async (o) => {
      ac.abort();
      return realNavigate(o);
    };
    await expect(host.navigate(`${D}/login`, null, ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(plugin.scope).toEqual([...exampleAdapter.origins]);
    const before = plugin.calls.length;
    const g = { origin: D, loadId: 'l', navSeq: 0, blockers: exampleAdapter.blockers };
    await host.click('#submit', g).catch(() => undefined);
    expect(plugin.calls.slice(before).map((c) => c.method)).toContain('click');
  });

  it('closing the bank page ends the session natively', async () => {
    const { host, plugin } = setup();
    await host.navigate(`${D}/login`, null);
    await host.close();
    expect(plugin.calls.map((c) => c.method)).toEqual(['setScope', 'navigate', 'close']);
    expect(plugin.scope).toEqual([]);
  });
});

describe('engine run with two logins of the same bank over the plugin', () => {
  function engineFor(host: CapacitorRefreshHost, clock: FakeClock, sink: MemoryResultSink) {
    return new RefreshEngine({
      host,
      adapters: [exampleAdapter],
      store: new MemoryRefreshStore(),
      sink,
      prompter: new ScriptedPrompter(clock, [
        { value: SENTINEL.captcha },
        { value: SENTINEL.otp },
        { value: SENTINEL.captcha },
        { value: SENTINEL.otp },
      ]),
      clock,
      newId: (() => {
        let n = 0;
        return () => `id-${++n}`;
      })(),
    });
  }

  it('opens a new session right before each login page loads', async () => {
    const { clock, plugin, host } = setup(['login-1', 'login-2']);
    const sink = new MemoryResultSink();
    const logins = [exampleLogin('login-1'), exampleLogin('login-2')];
    const summary = await settle(clock, engineFor(host, clock, sink).run({ recordDate: '2026-12-05', mode: 'full', logins }));
    expect(summary.status).toBe('done');
    const opens = loginOpens(plugin);
    expect(opens).toHaveLength(2);
    for (const i of opens) {
      expect(plugin.calls[i - 1].method).toBe('setScope');
      expect(JSON.parse(plugin.calls[i].json)).toEqual({ url: LOGIN_URL });
    }
    expect(plugin.sessions).toBe(2);
    // Login two's first action comes after its own session opened, never in login one's.
    const secondOpen = opens[1];
    const fillsBefore = plugin.calls.slice(0, secondOpen).filter((c) => c.method === 'fill').length;
    const fillsAfter = plugin.calls.slice(secondOpen).filter((c) => c.method === 'fill').length;
    expect(fillsBefore).toBe(fillsAfter);
    expect(fillsAfter).toBeGreaterThan(0);
  });

  it("does not take a login's own new window for a tab the bank opened", async () => {
    const { clock, plugin, host } = setup(['login-1', 'login-2']);
    plugin.newWindowIdsPerSession = true;
    const sink = new MemoryResultSink();
    const events: { type: string; description?: string; stepId?: string }[] = [];
    const engine = new RefreshEngine({
      host,
      adapters: [exampleAdapter],
      store: new MemoryRefreshStore(),
      sink,
      prompter: new ScriptedPrompter(clock, [
        { value: SENTINEL.captcha },
        { value: SENTINEL.otp },
        { value: SENTINEL.captcha },
        { value: SENTINEL.otp },
      ]),
      clock,
    });
    const logins = [exampleLogin('login-1'), exampleLogin('login-2')];
    const summary = await settle(clock, engine.run({ recordDate: '2026-12-05', mode: 'full', logins, onEvent: (e) => events.push(e as never) }));
    expect(summary.status).toBe('done');
    expect(events.filter((e) => e.type === 'action').map((e) => e.description)).not.toContain('Switch to the new bank tab');
    expect(plugin.calls.filter((c) => c.method === 'focusWindow')).toEqual([]);
  });

  it('a second login whose session is refused fails alone and types nothing', async () => {
    const { clock, plugin, host } = setup(['login-1', 'login-2']);
    const sink = new MemoryResultSink();
    const logins = [exampleLogin('login-1'), exampleLogin('login-2')];
    let opened = 0;
    const realSetScope = plugin.setScope.bind(plugin);
    plugin.setScope = async (o) => {
      opened++;
      if (opened === 2) plugin.failNext.setScope = 'ISOLATION_UNAVAILABLE';
      return realSetScope(o);
    };
    const summary = await settle(clock, engineFor(host, clock, sink).run({ recordDate: '2026-12-05', mode: 'full', logins }));
    expect(summary.status).toBe('partial');
    const second = summary.steps.filter((s) => s.bankLoginId === 'login-2');
    expect(second.find((s) => s.kind === 'login')?.errorCode).toBe('host_error');
    expect(second.filter((s) => s.kind !== 'login').every((s) => s.status === 'skipped')).toBe(true);
    const refusedAt = plugin.calls.map((c) => c.method).lastIndexOf('setScope');
    expect(plugin.calls.slice(refusedAt + 1).filter((c) => c.method === 'fill' || c.method === 'click' || c.method === 'navigate')).toEqual([]);
  });
});
