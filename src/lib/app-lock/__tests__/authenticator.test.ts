/**
 * The plugin contract: the page's wrapper and the Android plugin (AppLockPlugin.java,
 * AppLockCodes.java) agree on the plugin name, its three methods and its rejection codes, and the
 * wrapper fails closed: only a resolved `{ ok: true }` unlocks.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { failureOf, nativeAuthenticator, type AppLockNativePlugin } from '../authenticator';

const TEXT = { title: 'Unlock Balance Tracker', subtitle: 'Confirm it is you' };

function plugin(over: Partial<AppLockNativePlugin> = {}): AppLockNativePlugin {
  return {
    isAvailable: jest.fn(async () => ({ available: true })),
    authenticate: jest.fn(async () => ({ ok: true })),
    setSecureWindow: jest.fn(async () => undefined),
    ...over,
  };
}

const reject = (code?: unknown) => async () => {
  throw Object.assign(new Error(String(code)), code === undefined ? {} : { code });
};

describe('native authenticator wrapper', () => {
  it('unlocks only on a resolved { ok: true }, and passes the prompt text', async () => {
    const p = plugin();
    await expect(nativeAuthenticator(p).authenticate(TEXT)).resolves.toEqual({ ok: true });
    expect(p.authenticate).toHaveBeenCalledWith(TEXT);
  });

  it.each([undefined, null, {}, { ok: false }, { ok: 'true' }, { ok: 1 }, 'ok', true])(
    'treats a resolved %p as an error (fails closed)',
    async (resolved) => {
      const p = plugin({ authenticate: jest.fn(async () => resolved as { ok?: unknown }) });
      await expect(nativeAuthenticator(p).authenticate(TEXT)).resolves.toEqual({ ok: false, reason: 'ERROR' });
    },
  );

  it.each(['CANCELLED', 'LOCKOUT', 'NO_SCREEN_LOCK', 'ERROR'])('keeps the plugin rejection %s', async (code) => {
    const p = plugin({ authenticate: jest.fn(reject(code)) });
    await expect(nativeAuthenticator(p).authenticate(TEXT)).resolves.toEqual({ ok: false, reason: code });
  });

  it.each([undefined, 'BAD_ARGUMENT', 'UNIMPLEMENTED', 'cancelled', 42])('maps any other rejection (%p) to ERROR', async (code) => {
    const p = plugin({ authenticate: jest.fn(reject(code)) });
    await expect(nativeAuthenticator(p).authenticate(TEXT)).resolves.toEqual({ ok: false, reason: 'ERROR' });
  });

  it('maps a thrown non-object to ERROR', () => {
    expect(failureOf('LOCKOUT')).toBe('ERROR');
    expect(failureOf(null)).toBe('ERROR');
  });

  it('reads availability, defaulting to unsupported', async () => {
    await expect(nativeAuthenticator(plugin()).isAvailable()).resolves.toEqual({ available: true });
    await expect(
      nativeAuthenticator(plugin({ isAvailable: jest.fn(async () => ({ available: false, reason: 'NO_SCREEN_LOCK' })) })).isAvailable(),
    ).resolves.toEqual({ available: false, reason: 'NO_SCREEN_LOCK' });
    await expect(
      nativeAuthenticator(plugin({ isAvailable: jest.fn(async () => ({ available: 'yes' })) })).isAvailable(),
    ).resolves.toEqual({ available: false, reason: 'UNSUPPORTED' });
    await expect(nativeAuthenticator(plugin({ isAvailable: jest.fn(reject('ERROR')) })).isAvailable()).resolves.toEqual({
      available: false,
      reason: 'UNSUPPORTED',
    });
  });

  it('sets the secure window flag and reports a failure', async () => {
    const p = plugin();
    await expect(nativeAuthenticator(p).setSecureWindow(true)).resolves.toBe(true);
    expect(p.setSecureWindow).toHaveBeenCalledWith({ enabled: true });
    await expect(nativeAuthenticator(plugin({ setSecureWindow: jest.fn(reject('ERROR')) })).setSecureWindow(false)).resolves.toBe(false);
  });
});

describe('Android plugin source', () => {
  const dir = path.join(__dirname, '../../../../android/app/src/main/java/com/itsluminous/bankroll/applock');
  const pluginSrc = fs.readFileSync(path.join(dir, 'AppLockPlugin.java'), 'utf8');
  const codesSrc = fs.readFileSync(path.join(dir, 'AppLockCodes.java'), 'utf8');

  it('is registered as "AppLock" with the three methods the page calls', () => {
    expect(pluginSrc).toMatch(/@CapacitorPlugin\(name = "AppLock"\)/);
    for (const m of ['isAvailable', 'authenticate', 'setSecureWindow']) {
      expect(pluginSrc).toMatch(new RegExp(`@PluginMethod\\s+public void ${m}\\(PluginCall call\\)`));
    }
  });

  it('rejects only with codes the page knows', () => {
    for (const code of ['CANCELLED', 'LOCKOUT', 'NO_SCREEN_LOCK', 'ERROR', 'UNSUPPORTED']) {
      expect(codesSrc).toContain(`static final String ${code} = "${code}";`);
    }
  });

  it('resolves { ok: true } only from onAuthenticationSucceeded', () => {
    const resolves = pluginSrc.split('\n').filter((l) => l.includes('out.put("ok", true)'));
    expect(resolves).toHaveLength(1);
    const succeeded = pluginSrc.indexOf('public void onAuthenticationSucceeded');
    expect(succeeded).toBeGreaterThan(0);
    const okAt = pluginSrc.indexOf('out.put("ok", true)');
    const nextMethod = pluginSrc.indexOf('@Override', succeeded);
    expect(okAt).toBeGreaterThan(succeeded);
    expect(okAt).toBeLessThan(nextMethod);
  });
});
