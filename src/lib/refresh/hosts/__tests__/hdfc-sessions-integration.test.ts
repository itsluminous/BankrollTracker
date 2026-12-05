/**
 * Integration (merge of plugin-clear-cookies and hdfc-adapter, over the
 * stores of paise-schema-followup): HDFC through the engine over the
 * Capacitor host and the fake BankWebView plugin, on the SYNTHETIC HDFC
 * pages. Nothing contacts HDFC or Supabase: blockNetwork() fails any attempt.
 *
 * - Two HDFC logins in user_types. The first one's logout is refused, so its
 *   bank session stays open. Each login opens its own native session (a new
 *   WebView profile, modelled here by a session cookie that setScope drops),
 *   so the second login signs in for itself and is not mistaken for an open
 *   session. With a shared cookie jar instead, the session_open guard still
 *   stops the second login before anything is read.
 * - A security prompt in HDFC autofill caps the login in the DB-backed
 *   policy store (the bank_logins row), and the next run types nothing.
 */
import { hdfcAdapter } from '../../adapters/hdfc';
import { FakeClock } from '../../clock';
import { RefreshEngine, type RunInput } from '../../engine';
import { MemoryResultSink } from '../../prompter';
import { MemoryRefreshStore, type RefreshStore } from '../../storage';
import { fixedSecrets, type FakeHost } from '../../testing/fake-host';
import { loadFixtureSet } from '../../testing/fixture-harness';
import { HDFC_FIXTURES, hdfcHost, hdfcLogin, hdfcPerson, SEL, type HdfcScenario } from '../../testing/hdfc-scenario';
import { blockNetwork } from '../../testing/network-guard';
import { stepCodes } from '../../testing/rig';
import { ScriptedPrompter, SENTINEL, settle } from '../../testing/scenario';
import type { LoginTarget } from '../../types';
import { CapacitorRefreshHost } from '..';
import type { NativeGuard } from '../bank-webview-plugin';
import { FakeBankWebViewPlugin, NativeError } from '../testing/fake-plugin';
import { DbPolicyStore } from '@/lib/refresh-ui/db-policy-store';
import { LocalPolicyStore, type KeyValueStorage } from '@/lib/refresh-ui/local-policy-store';
import { SupabaseRefreshStore } from '@/lib/refresh-ui/supabase-store';
import { fakeSupabase } from '@/lib/refresh-ui/testing/fake-supabase';

blockNetwork();

const fixtureUrl = (file: string) => {
  const f = loadFixtureSet(HDFC_FIXTURES).fixtures.find((x) => x.file === file);
  if (!f) throw new Error(`no fixture ${file}`);
  return f.url;
};
const DASHBOARD = fixtureUrl('desktop/dashboard.html');
const LOGGED_IN = /\/retail-app\/(dashboard|accounts|deposits)(\/|$)/;
const ALL_DONE = ['login=done', 'balance:1234=done', 'fds:1234=done', 'balance:5678=done', 'balance:9012=done'];

/**
 * The plugin with HDFC's session cookie. While it is set, opening the login URL lands on the
 * dashboard (HDFC's app sends a signed-in browser there). A new login session (setScope) starts
 * with an empty jar when `isolated`, as the native profile per login does; otherwise the jar is
 * shared, as before plugin-clear-cookies. Logout clicks are refused, so a session stays open.
 */
class HdfcSessionPlugin extends FakeBankWebViewPlugin {
  cookie = false;
  logoutsRefused = 0;
  constructor(
    private readonly page: FakeHost,
    private readonly isolated: boolean,
  ) {
    super(page);
  }
  private track(): void {
    let path = '';
    try {
      path = new URL(this.page.currentUrl).pathname;
    } catch {
      return;
    }
    if (LOGGED_IN.test(path)) this.cookie = true;
  }
  async setScope(o: { origins: string[] }): Promise<void> {
    await super.setScope(o);
    if (this.isolated) this.cookie = false;
  }
  async navigate(o: { url: string; guard?: NativeGuard }): Promise<void> {
    const open = !o.guard && o.url === hdfcAdapter.loginUrl && this.cookie;
    await super.navigate(open ? { url: DASHBOARD } : o);
    this.track();
  }
  async click(o: { selector: string; guard: NativeGuard }): Promise<void> {
    if (o.selector === SEL.logout) {
      this.logoutsRefused++;
      throw new NativeError('PAGE_CHANGED');
    }
    await super.click(o);
    this.track();
  }
  async snapshot() {
    const s = await super.snapshot();
    this.track();
    return s;
  }
}

function hdfcOverPlugin(o: { logins: LoginTarget[]; isolated: boolean; scenario?: HdfcScenario; store?: RefreshStore; clock?: FakeClock }) {
  const clock = o.clock ?? new FakeClock(Date.UTC(2026, 11, 5, 4, 0, 0));
  const page = hdfcHost(clock, o.scenario, o.logins.map((l) => l.id));
  const plugin = new HdfcSessionPlugin(page, o.isolated);
  // Like native: each session's windows are new WebViews with new ids (the engine marks the login's own as known).
  plugin.newWindowIdsPerSession = true;
  const secrets = Object.fromEntries(o.logins.map((l) => [l.id, { username: SENTINEL.username, password: SENTINEL.password }]));
  const host = new CapacitorRefreshHost({ plugin, adapters: [hdfcAdapter], secrets: fixedSecrets(secrets), clock });
  const sink = new MemoryResultSink();
  const store = o.store ?? new MemoryRefreshStore();
  let n = 0;
  const engine = new RefreshEngine({ host, adapters: [hdfcAdapter], store, sink, prompter: new ScriptedPrompter(clock, []), clock, newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` });
  const run = (input: Partial<RunInput> = {}) => settle(clock, engine.run({ recordDate: '2026-12-05', mode: 'full', logins: o.logins, ...input }));
  return { clock, page, plugin, sink, store, run };
}

const fillsOn = (plugin: FakeBankWebViewPlugin) => plugin.calls.filter((c) => c.method === 'fill').length;

describe('two HDFC logins in user_types, each in its own bank session', () => {
  const a = hdfcLogin('hdfc-1');
  const b = hdfcLogin('hdfc-2');

  it('with a new session per login, the second login signs in for itself and saves under its own login', async () => {
    const r = hdfcOverPlugin({ logins: [a, b], isolated: true });
    hdfcPerson(r.clock, r.page, { typesCredentials: true, tapsSignIn: true, typesOtp: true });
    const summary = await r.run();
    expect(stepCodes(summary)).toEqual([...ALL_DONE, ...ALL_DONE]);
    // Login one's logout was refused: its bank session stayed open, yet login two was not session_open.
    expect(r.plugin.logoutsRefused).toBeGreaterThanOrEqual(1);
    expect(r.plugin.sessions).toBe(2);
    // The synthetic pages are the same for both logins, so this checks where each login's reads are
    // saved (its own login and accounts), not that the bank showed different data.
    expect(r.sink.saves.map((s) => s.bankLoginId)).toEqual(['hdfc-1', 'hdfc-1', 'hdfc-1', 'hdfc-2', 'hdfc-2', 'hdfc-2']);
    for (const s of r.sink.saves) expect(s.accountId.startsWith(`${s.bankLoginId}-acc-`)).toBe(true);
    // user_types: the app typed nothing on either sign-in.
    expect(fillsOn(r.plugin)).toBe(0);
    // No "switch to the new bank tab" for either login's own new window.
    expect(r.plugin.calls.filter((c) => c.method === 'focusWindow')).toHaveLength(0);
  });

  it('with a shared cookie jar, the session_open guard stops the second login before anything is read', async () => {
    const r = hdfcOverPlugin({ logins: [a, b], isolated: false });
    hdfcPerson(r.clock, r.page, { typesCredentials: true, tapsSignIn: true, typesOtp: true });
    const summary = await r.run();
    expect(stepCodes(summary).slice(0, 5)).toEqual(ALL_DONE);
    const second = summary.steps.filter((s) => s.bankLoginId === 'hdfc-2');
    expect(second[0]).toMatchObject({ kind: 'login', status: 'failed', errorCode: 'session_open' });
    expect(second.slice(1).every((s) => s.status === 'skipped')).toBe(true);
    expect(r.sink.saves.filter((s) => s.bankLoginId === 'hdfc-2')).toEqual([]);
  });
});

function memoryStorage(): KeyValueStorage {
  const data: Record<string, string> = {};
  return { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => void (data[k] = v) };
}

describe('a security prompt in HDFC autofill caps the login in the DB-backed policy store', () => {
  it('the cap lands on the bank_logins row and the next run types nothing', async () => {
    const LOGIN = 'dddddddd-0000-4000-8000-0000000000d1';
    const clock = new FakeClock(Date.UTC(2026, 11, 5, 4, 0, 0));
    const sb = fakeSupabase(() => clock.now());
    sb.tables.bank_logins.push({ id: LOGIN, bank: 'HDFC', login_mode: 'autofill' });
    const policies = new DbPolicyStore(sb.client, new LocalPolicyStore(memoryStorage(), clock), clock);
    const store = new SupabaseRefreshStore({ client: sb.client, device: 'Test device', policies });
    const login = hdfcLogin(LOGIN, {
      loginMode: 'autofill',
      accounts: [{ id: 'eeeeeeee-0000-4000-8000-0000000000e1', kind: 'savings', last4: '1234', hasFds: true }],
    });

    const r = hdfcOverPlugin({ logins: [login], isolated: true, scenario: { landing: 'security-alert' }, store, clock });
    // Autofill: the app fills the credentials; the person taps Login and does the OTP.
    hdfcPerson(r.clock, r.page, { typesCredentials: false, tapsSignIn: true, typesOtp: true });
    const first = await r.run();
    expect(first.steps[0]).toMatchObject({ kind: 'login', status: 'failed', errorCode: 'security_prompt' });
    expect(fillsOn(r.plugin)).toBe(2);

    const row = sb.tables.bank_logins.find((x) => x.id === LOGIN)!;
    expect(row).toMatchObject({ login_mode_cap: 'user_types', login_cap_reason: 'security_prompt' });
    expect(Date.parse(row.login_cap_blocked_until as string)).toBeGreaterThan(clock.now());
    // A new device reads the cap from the row alone.
    const fresh = new DbPolicyStore(sb.client, new LocalPolicyStore(memoryStorage(), clock), clock);
    expect(await fresh.getLoginPolicy(LOGIN)).toMatchObject({ modeCap: 'user_types' });

    // The next run on this device is clamped to user_types: the app fills nothing.
    const again = hdfcOverPlugin({ logins: [login], isolated: true, store, clock });
    hdfcPerson(again.clock, again.page, { typesCredentials: true, tapsSignIn: true, typesOtp: true });
    const modes: string[] = [];
    await again.run({ onEvent: (e) => void (e.type === 'login_mode' && modes.push(e.used)) });
    expect(modes).toEqual(['user_types']);
    expect(fillsOn(again.plugin)).toBe(0);
  });
});
