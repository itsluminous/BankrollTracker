import * as fs from 'fs';
import * as path from 'path';
import { exampleAdapter } from '../../adapters/example';
import { FakeClock } from '../../clock';
import { RefreshEngine } from '../../engine';
import { NotOnScreenError, PageChangedError, TargetRefusedError, type ActGuard } from '../../host';
import { MemoryResultSink } from '../../prompter';
import { secretRef, type SecretResolver } from '../../secrets';
import { MemoryRefreshStore } from '../../storage';
import { fixedSecrets } from '../../testing/fake-host';
import { blockNetwork } from '../../testing/network-guard';
import { exampleHost, exampleLogin, ScriptedPrompter, SENTINEL, settle } from '../../testing/scenario';
import {
  BankWebViewError,
  CapacitorRefreshHost,
  createRefreshHost,
  isRefreshAvailable,
  isRefreshNeedsAndroidAppError,
  NEEDS_ANDROID_APP_MESSAGE,
  OutOfScopeError,
  RefreshNeedsAndroidAppError,
  UnsupportedRefreshHost,
} from '..';
import { FakeBankWebViewPlugin } from '../testing/fake-plugin';

blockNetwork();

const D = 'https://bank.example';

function setup(opts: { secrets?: SecretResolver } = {}) {
  const clock = new FakeClock();
  const fake = exampleHost(clock);
  const plugin = new FakeBankWebViewPlugin(fake);
  const resolved: string[] = [];
  const base = fixedSecrets({ 'login-1': { username: SENTINEL.username, password: SENTINEL.password } });
  const secrets: SecretResolver = opts.secrets ?? {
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

describe('CapacitorRefreshHost: allowed origins come from the adapter', () => {
  it('locks the native scope to the adapter that declares the login URL, then navigates', async () => {
    const { host, plugin } = setup();
    await host.navigate(`${D}/login`, null);
    expect(plugin.calls.map((c) => c.method)).toEqual(['setScope', 'navigate']);
    expect(plugin.scope).toEqual([...exampleAdapter.origins]);
    expect(JSON.parse(plugin.calls[1].json)).toEqual({ url: `${D}/login` });
  });

  it('refuses a URL that no adapter declares without calling the plugin', async () => {
    const { host, plugin } = setup();
    for (const url of ['https://evil.test/login', 'http://bank.example/login', 'https://user@bank.example/', 'javascript:alert(1)', 'not a url']) {
      await expect(host.navigate(url, null)).rejects.toBeInstanceOf(OutOfScopeError);
    }
    expect(plugin.calls).toEqual([]);
  });

  it('refuses a guarded navigate or an action whose origin is outside the open bank', async () => {
    const { host, plugin } = setup();
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    const before = plugin.calls.length;
    await expect(host.navigate('https://evil.test/', g)).rejects.toBeInstanceOf(OutOfScopeError);
    const evil = { ...g, origin: 'https://evil.test' };
    await expect(host.click('#x', evil)).rejects.toBeInstanceOf(OutOfScopeError);
    await expect(host.fill('#x', 'v', evil)).rejects.toBeInstanceOf(OutOfScopeError);
    expect(plugin.calls.length).toBe(before);
  });

  it('refuses actions before any bank was opened', async () => {
    const { host } = setup();
    const g: ActGuard = { origin: D, loadId: 'l', navSeq: 0, blockers: [] };
    await expect(host.fill('#x', 'v', g)).rejects.toBeInstanceOf(OutOfScopeError);
    await expect(host.click('#x', g)).rejects.toBeInstanceOf(OutOfScopeError);
  });

  it('passes the guard through and maps a native PAGE_CHANGED to PageChangedError', async () => {
    const { host, plugin, fake } = setup();
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    await host.click('#login-form button[type="submit"], #login-form [type=submit], #login-form button', g).catch(() => undefined);
    const click = plugin.calls.find((c) => c.method === 'click');
    expect(JSON.parse(click!.json).guard).toEqual({ origin: g.origin, loadId: g.loadId, navSeq: g.navSeq, blockers: [...g.blockers] });
    fake.userNavigate(`${D}/login?e=1`);
    await expect(host.click('#x', g)).rejects.toBeInstanceOf(PageChangedError);
  });

  it('maps any other native code to a BankWebViewError that names only the code', async () => {
    const { host, plugin } = setup();
    await host.navigate(`${D}/login`, null);
    plugin.failNext.snapshot = 'TOO_LARGE';
    const err = await host.snapshot().catch((e) => e);
    expect(err).toBeInstanceOf(BankWebViewError);
    expect(err.message).toBe('Bank page operation failed (TOO_LARGE)');
    plugin.failNext.snapshot = 'some <html> text the page said' as never;
    const err2 = await host.snapshot().catch((e) => e);
    expect(err2.message).toBe('Bank page operation failed (UNKNOWN)');
  });

  it('a second bank resets the scope to that bank only', async () => {
    const { host, plugin } = setup();
    const other = { ...exampleAdapter, bank: 'OTHER', origins: ['https://other.example'], loginUrl: 'https://other.example/login' };
    const h2 = new CapacitorRefreshHost({ plugin, adapters: [exampleAdapter, other], secrets: fixedSecrets({}), clock: new FakeClock() });
    await h2.navigate(`${D}/login`, null);
    await h2.navigate('https://other.example/login', null).catch(() => undefined);
    expect(plugin.scope).toEqual(['https://other.example']);
    const g: ActGuard = { origin: D, loadId: 'x', navSeq: 0, blockers: [] };
    await expect(h2.click('#a', g)).rejects.toBeInstanceOf(OutOfScopeError);
    void host;
  });
});

describe('CapacitorRefreshHost: credentials', () => {
  it('resolves a SecretRef once, right before the one native fill, and the value crosses the bridge only there', async () => {
    const logs: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) =>
      jest.spyOn(console, k).mockImplementation((...a: unknown[]) => {
        logs.push(a.map(String).join(' '));
      }),
    );
    try {
      const { host, plugin, resolved } = setup();
      await host.navigate(`${D}/login`, null);
      const g = await guardFor(host);
      await host.fill('#login-form input[name="user"], input[name="username"], #user', secretRef('login-1', 'password'), g).catch(() => undefined);
      expect(resolved).toEqual(['password']);
      const fills = plugin.calls.filter((c) => c.method === 'fill');
      expect(fills).toHaveLength(1);
      expect(JSON.parse(fills[0].json).value).toBe(SENTINEL.password);
      expect(plugin.nonFillJson()).not.toContain(SENTINEL.password);
      expect(logs.join('\n')).not.toContain(SENTINEL.password);
      // A SecretRef that reaches any serializer anyway is redacted.
      expect(JSON.stringify({ v: secretRef('login-1', 'password') })).toBe('{"v":"[redacted]"}');
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
  });

  it('never sends the value when the run aborts while the vault is answering', async () => {
    const ac = new AbortController();
    const { host, plugin } = setup({
      secrets: {
        async resolve() {
          ac.abort();
          return SENTINEL.password;
        },
      },
    });
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    await expect(host.fill('#x', secretRef('login-1', 'password'), g, ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(plugin.calls.some((c) => c.method === 'fill')).toBe(false);
    expect(plugin.calls.map((c) => c.json).join('\n')).not.toContain(SENTINEL.password);
  });

  it('a failed fill error carries no value', async () => {
    const { host, plugin } = setup();
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    plugin.failNext.fill = 'NOT_ACTIONABLE';
    const e = await host.fill('#x', SENTINEL.password, g).catch((x) => x);
    expect(e).toBeInstanceOf(TargetRefusedError);
    expect(String(e.message) + String(e.stack)).not.toContain(SENTINEL.password);
  });

  it('a native refusal of the target itself (NOT_FOUND, NOT_ACTIONABLE) on fill, click or capture is a TargetRefusedError with its code', async () => {
    const { host, plugin } = setup();
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    for (const code of ['NOT_FOUND', 'NOT_ACTIONABLE'] as const) {
      plugin.failNext.fill = code;
      await expect(host.fill('#x', 'v', g)).rejects.toEqual(expect.objectContaining({ name: 'TargetRefusedError', code }));
      plugin.failNext.click = code;
      const c = await host.click('#login-btn', g).catch((x) => x);
      expect(c).toBeInstanceOf(TargetRefusedError);
      expect(c.code).toBe(code);
      plugin.failNext.captureRect = code;
      await expect(host.captureRect('#c')).rejects.toBeInstanceOf(TargetRefusedError);
    }
    // Other native failures stay host failures.
    plugin.failNext.fill = 'SCRIPT_ERROR';
    await expect(host.fill('#x', 'v', g)).rejects.toBeInstanceOf(BankWebViewError);
    plugin.failNext.fill = 'BAD_SELECTOR';
    await expect(host.fill('#x', 'v', g)).rejects.toBeInstanceOf(BankWebViewError);
  });
});

describe('CapacitorRefreshHost: a bank page not on screen pauses actions', () => {
  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };

  const sleeping = async (clock: FakeClock) => {
    for (let i = 0; i < 200 && clock.pendingTimers === 0; i++) await Promise.resolve();
    expect(clock.pendingTimers).toBe(1);
  };

  it('waits for the page to be on screen before resolving a secret, then fills once', async () => {
    const { host, plugin, clock, resolved } = setup();
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    plugin.onScreenNow = false;
    let done = false;
    const p = host.fill('#user', secretRef('login-1', 'username'), g).then(() => (done = true));
    await sleeping(clock);
    clock.advance(500);
    await sleeping(clock);
    expect(done).toBe(false);
    // Nothing resolved and nothing crossed the bridge while the page was off screen.
    expect(resolved).toEqual([]);
    expect(plugin.calls.filter((c) => c.method === 'fill')).toHaveLength(0);
    expect(plugin.onScreenChecks).toBe(2);
    plugin.onScreenNow = true;
    clock.advance(500);
    await p;
    expect(resolved).toEqual(['username']);
    expect(plugin.calls.filter((c) => c.method === 'fill')).toHaveLength(1);
  });

  it('waits again when native refuses NOT_VISIBLE between the check and the fill', async () => {
    const { host, plugin, clock, resolved } = setup();
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    plugin.failNext.fill = 'NOT_VISIBLE';
    let done = false;
    const p = host.fill('#user', secretRef('login-1', 'username'), g).then(() => (done = true));
    await sleeping(clock);
    expect(done).toBe(false);
    expect(resolved).toEqual(['username']);
    clock.advance(500);
    await p;
    expect(resolved).toEqual(['username', 'username']);
    expect(plugin.calls.filter((c) => c.method === 'fill')).toHaveLength(2);
  });

  it('gives up with NotOnScreenError after visibleWaitMs, sending nothing; an abort ends the wait as an AbortError', async () => {
    const clock = new FakeClock();
    const plugin = new FakeBankWebViewPlugin(exampleHost(clock));
    const host = new CapacitorRefreshHost({ plugin, adapters: [exampleAdapter], secrets: fixedSecrets({}), clock, visibleWaitMs: 1000, visiblePollMs: 400 });
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    plugin.onScreenNow = false;
    const p = host.click('#login-btn', g).catch((e) => e);
    for (let i = 0; i < 4; i++) {
      await flush();
      clock.advance(400);
    }
    const e = await p;
    expect(e).toBeInstanceOf(NotOnScreenError);
    expect(plugin.calls.filter((c) => c.method === 'click')).toHaveLength(0);

    const ac = new AbortController();
    const q = host.click('#login-btn', g, ac.signal).catch((x) => x);
    await flush();
    ac.abort();
    const a = await q;
    expect(a).toBeInstanceOf(NotOnScreenError);
    expect(a).toMatchObject({ name: 'AbortError' });
    expect(plugin.calls.filter((c) => c.method === 'click')).toHaveLength(0);
  });

  it('does not wait on other refusals', async () => {
    const { host, plugin } = setup();
    await host.navigate(`${D}/login`, null);
    const g = await guardFor(host);
    plugin.failNext.click = 'NOT_ACTIONABLE';
    await expect(host.click('#login-btn', g)).rejects.toMatchObject({ code: 'NOT_ACTIONABLE' });
  });
});

describe('CapacitorRefreshHost: waits, windows, capture', () => {
  it('idle and selector waits map to the native waits', async () => {
    const { host, plugin } = setup();
    await host.navigate(`${D}/login`, null);
    expect(await host.waitFor({ kind: 'idle' }, 1000)).toBe(true);
    expect(await host.waitFor({ kind: 'selector', selector: 'body' }, 1000)).toBe(true);
    expect(plugin.calls.filter((c) => c.method === 'waitIdle' || c.method === 'waitSelector').map((c) => JSON.parse(c.json))).toEqual([
      { timeoutMs: 1000 },
      { selector: 'body', timeoutMs: 1000 },
    ]);
  });

  it('a filled-field wait goes to the native waitFilled with only selector, length and timeout, and never carries a value', async () => {
    const { host, plugin, fake } = setup();
    await host.navigate(`${D}/login`, null);
    const sel = 'input[name="user"]';
    expect(await host.waitFor({ kind: 'filled', selector: sel, minLength: 6 }, 0)).toBe(false);
    fake.userType(sel, 'SECRET-TYPED');
    expect(await host.waitFor({ kind: 'filled', selector: sel, minLength: 6 }, 1000)).toBe(true);
    const waits = plugin.calls.filter((c) => c.method === 'waitFilled');
    expect(waits.map((c) => JSON.parse(c.json))).toEqual([
      { selector: sel, minLength: 6, timeoutMs: 0 },
      { selector: sel, minLength: 6, timeoutMs: 1000 },
    ]);
    expect(plugin.calls.map((c) => c.json).join('\n')).not.toContain('SECRET-TYPED');
  });

  it.each([0, 65, 2.5, NaN])('a filled-field wait with a bad length (%p) is refused before reaching native', async (n) => {
    const { host, plugin } = setup();
    await host.navigate(`${D}/login`, null);
    await expect(host.waitFor({ kind: 'filled', selector: '#x', minLength: n }, 10)).rejects.toMatchObject({ code: 'BAD_ARGUMENT' });
    expect(plugin.calls.some((c) => c.method === 'waitFilled')).toBe(false);
  });

  it('a URL wait reads only the native window list (no script) and times out on the clock', async () => {
    const { host, plugin, clock, fake } = setup();
    await host.navigate(`${D}/login`, null);
    const start = plugin.calls.length;
    expect(await settle(clock, host.waitFor({ kind: 'url', pattern: /\/app\/home/g }, 2000))).toBe(false);
    const during = plugin.calls.slice(start).map((c) => c.method);
    expect(new Set(during)).toEqual(new Set(['windows']));
    fake.userNavigate(`${D}/app/home`);
    const re = /\/app\/home/g;
    re.lastIndex = 99;
    expect(await settle(clock, host.waitFor({ kind: 'url', pattern: re }, 2000))).toBe(true);
  });

  it('honours an abort during a wait', async () => {
    const { host, clock } = setup();
    await host.navigate(`${D}/login`, null);
    const ac = new AbortController();
    const p = host.waitFor({ kind: 'url', pattern: /never/ }, 60_000, ac.signal);
    ac.abort();
    await expect(settle(clock, p)).rejects.toMatchObject({ name: 'AbortError' });
    await expect(host.snapshot(ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('an aborted native wait is also ended natively, so it stops polling the page', async () => {
    const { host, plugin } = setup();
    await host.navigate(`${D}/login`, null);
    let release: (v: { ok: boolean }) => void = () => undefined;
    jest.spyOn(plugin, 'waitSelector').mockImplementationOnce(() => new Promise((r) => (release = r)));
    const ac = new AbortController();
    const p = host.waitFor({ kind: 'selector', selector: '#never' }, 300_000, ac.signal);
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(plugin.cancelled).toBe(1);
    release({ ok: false });
    // A wait that ends normally cancels nothing.
    await host.waitFor({ kind: 'idle' }, 10, new AbortController().signal);
    expect(plugin.cancelled).toBe(1);
  });

  it('maps windows, focus, capture, visibility, bounds and view info', async () => {
    const { host, plugin, fake } = setup();
    await host.navigate(`${D}/login`, null);
    fake.pageOpensWindow(`${D}/app/home`);
    const wins = await host.windows();
    expect(wins.map((w) => w.focused)).toEqual([true, false]);
    await host.focusWindow(wins[1].id);
    expect((await host.windows()).map((w) => w.focused)).toEqual([false, true]);
    await expect(host.focusWindow('nope')).rejects.toBeInstanceOf(BankWebViewError);
    const img = await host.captureRect('body');
    expect(img).toMatchObject({ mime: 'image/png' });
    expect(img.base64.length).toBeGreaterThan(0);
    await host.setVisible(true);
    expect(plugin.visible).toBe(true);
    await host.setBounds({ x: 0, y: 0, width: 400, height: 500 });
    expect(plugin.bounds).toEqual({ x: 0, y: 0, width: 400, height: 500 });
    await host.setBounds(null);
    expect(plugin.bounds).toEqual({ reset: true });
    expect((await host.viewInfo()).layout).toBe('mobile');
    await host.close();
    await expect(host.click('#a', { origin: D, loadId: 'l', navSeq: 0, blockers: [] })).rejects.toBeInstanceOf(OutOfScopeError);
  });

  it('refuses a capture result that is not a PNG', async () => {
    const { host, plugin } = setup();
    jest.spyOn(plugin, 'captureRect').mockResolvedValueOnce({ mime: 'text/html', base64: 'PGI+', width: 1, height: 1 });
    await expect(host.captureRect('#c')).rejects.toBeInstanceOf(BankWebViewError);
  });
});

describe('CapacitorRefreshHost: SMS User Consent', () => {
  it('returns the code the person allowed', async () => {
    const { host, plugin } = setup();
    plugin.sms = { code: '482915' };
    expect(await host.smsCode()).toBe('482915');
  });

  it.each(['SMS_UNAVAILABLE', 'SMS_DECLINED', 'SMS_TIMEOUT', 'SMS_NO_CODE', 'BUSY', 'SOMETHING_ELSE'])(
    'returns null (type the code instead) on %s',
    async (code) => {
      const { host, plugin } = setup();
      plugin.sms = { error: code };
      expect(await host.smsCode()).toBeNull();
    },
  );

  it('ignores a result that is not a code', async () => {
    const { host, plugin } = setup();
    plugin.sms = { code: 'Your OTP is 482915' };
    expect(await host.smsCode()).toBeNull();
  });

  it('cancels the native listen when the prompt is aborted', async () => {
    const { host, plugin } = setup();
    plugin.sms = 'hang';
    const ac = new AbortController();
    const p = host.smsCode(ac.signal);
    ac.abort();
    expect(await p).toBeNull();
    expect(plugin.smsCancelled).toBe(1);
    expect(await host.smsCode(ac.signal)).toBeNull();
  });
});

describe('CapacitorRefreshHost under the engine', () => {
  it('runs a full refresh of the example bank end to end over the plugin', async () => {
    const clock = new FakeClock();
    const fake = exampleHost(clock);
    const plugin = new FakeBankWebViewPlugin(fake);
    const host = new CapacitorRefreshHost({
      plugin,
      adapters: [exampleAdapter],
      secrets: fixedSecrets({ 'login-1': { username: SENTINEL.username, password: SENTINEL.password } }),
      clock,
    });
    const sink = new MemoryResultSink();
    const engine = new RefreshEngine({
      host,
      adapters: [exampleAdapter],
      store: new MemoryRefreshStore(),
      sink,
      prompter: new ScriptedPrompter(clock, [{ value: SENTINEL.captcha }, { value: SENTINEL.otp }]),
      clock,
      newId: (() => {
        let n = 0;
        return () => `id-${++n}`;
      })(),
    });
    const summary = await settle(clock, engine.run({ recordDate: '2026-12-05', mode: 'full', logins: [exampleLogin()] }));
    expect(summary.status).toBe('done');
    expect(sink.saves.map((s) => s.balance)).toEqual([123456.78, -2500]);
    expect(plugin.scope).toEqual([...exampleAdapter.origins]);
    expect(plugin.visible).toBe(true);
    // Credentials crossed the bridge only inside fill calls.
    const other = plugin.nonFillJson();
    for (const v of [SENTINEL.username, SENTINEL.password, SENTINEL.otp, SENTINEL.captcha]) expect(other).not.toContain(v);
    expect(plugin.calls.filter((c) => c.method === 'fill')).toHaveLength(4);
  });
});

describe('web fallback', () => {
  it('every call says the refresh needs the Android app', async () => {
    const host = new UnsupportedRefreshHost();
    const g: ActGuard = { origin: D, loadId: 'l', navSeq: 0, blockers: [] };
    const calls: Array<() => Promise<unknown>> = [
      () => host.snapshot(),
      () => host.fill(),
      () => host.click(),
      () => host.navigate(),
      () => host.waitFor(),
      () => host.captureRect(),
      () => host.windows(),
      () => host.focusWindow(),
      () => host.setVisible(),
      () => host.viewInfo(),
      () => host.setBounds(),
      () => host.smsCode(),
      () => host.close(),
    ];
    for (const c of calls) {
      const e = (await c().catch((x: unknown) => x)) as Error;
      expect(e).toBeInstanceOf(RefreshNeedsAndroidAppError);
      expect(e.message).toBe(NEEDS_ANDROID_APP_MESSAGE);
      expect(isRefreshNeedsAndroidAppError(e)).toBe(true);
    }
    expect(NEEDS_ANDROID_APP_MESSAGE).toBe('Refresh needs the Android app');
    void g;
  });

  it('the factory gives the web host outside the app and the native host inside it', () => {
    const secrets = fixedSecrets({});
    expect(isRefreshAvailable()).toBe(false);
    expect(createRefreshHost({ adapters: [exampleAdapter], secrets })).toBeInstanceOf(UnsupportedRefreshHost);
    const plugin = new FakeBankWebViewPlugin(exampleHost(new FakeClock()));
    expect(createRefreshHost({ adapters: [exampleAdapter], secrets, plugin, native: true })).toBeInstanceOf(CapacitorRefreshHost);
  });

  it('the engine skips every step with host_error on the web host instead of hanging', async () => {
    const clock = new FakeClock();
    const engine = new RefreshEngine({
      host: new UnsupportedRefreshHost(),
      adapters: [exampleAdapter],
      store: new MemoryRefreshStore(),
      sink: new MemoryResultSink(),
      prompter: new ScriptedPrompter(clock, []),
      clock,
    });
    const s = await settle(clock, engine.run({ recordDate: '2026-12-05', mode: 'full', logins: [exampleLogin()] }));
    expect(s.steps.every((x) => x.errorCode === 'host_error')).toBe(true);
  });
});

describe('Capacitor bridge logging', () => {
  it('is off, so plugin arguments (passwords) and results (page HTML) never reach logcat', () => {
    const cfg = fs.readFileSync(path.join(__dirname, '..', '..', '..', '..', '..', 'capacitor.config.ts'), 'utf8');
    expect(cfg).toMatch(/android:\s*\{[^}]*loggingBehavior:\s*'none'/);
    expect(cfg).not.toMatch(/webContentsDebuggingEnabled:\s*true/);
    expect(cfg).not.toMatch(/server\s*:/);
  });
});
