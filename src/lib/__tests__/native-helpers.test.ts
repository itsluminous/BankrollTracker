import { Capacitor } from '@capacitor/core';
import { isNativeApp } from '../platform';
import { getPasswordResetRedirect } from '../auth-redirect';
import { registerSW } from '../pwa';

jest.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: jest.fn() },
}));

const isNativePlatform = Capacitor.isNativePlatform as jest.Mock;
const ORIGINAL_APP_URL = process.env.NEXT_PUBLIC_APP_URL;

afterEach(() => {
  jest.clearAllMocks();
  if (ORIGINAL_APP_URL === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
  else process.env.NEXT_PUBLIC_APP_URL = ORIGINAL_APP_URL;
});

describe('isNativeApp', () => {
  it('is false in a browser', () => {
    isNativePlatform.mockReturnValue(false);
    expect(isNativeApp()).toBe(false);
  });

  it('is true inside the Capacitor app', () => {
    isNativePlatform.mockReturnValue(true);
    expect(isNativeApp()).toBe(true);
  });

  it('is false when Capacitor throws', () => {
    isNativePlatform.mockImplementation(() => { throw new Error('no bridge'); });
    expect(isNativeApp()).toBe(false);
  });
});

describe('getPasswordResetRedirect', () => {
  it('uses NEXT_PUBLIC_APP_URL on the web', () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://my-balance-tracker.vercel.app';
    isNativePlatform.mockReturnValue(false);
    expect(getPasswordResetRedirect()).toBe('https://my-balance-tracker.vercel.app');
  });

  it('returns null inside the app even when NEXT_PUBLIC_APP_URL is set (PKCE verifier lives in the app)', () => {
    process.env.NEXT_PUBLIC_APP_URL = 'https://my-balance-tracker.vercel.app';
    isNativePlatform.mockReturnValue(true);
    expect(getPasswordResetRedirect()).toBeNull();
  });

  it('falls back to the page origin on the web when unset', () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    isNativePlatform.mockReturnValue(false);
    expect(getPasswordResetRedirect()).toBe(window.location.origin);
  });

  it('treats a blank NEXT_PUBLIC_APP_URL as unset', () => {
    process.env.NEXT_PUBLIC_APP_URL = '   ';
    isNativePlatform.mockReturnValue(false);
    expect(getPasswordResetRedirect()).toBe(window.location.origin);
  });

  it('returns null inside the app when unset, never https://localhost', () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    isNativePlatform.mockReturnValue(true);
    expect(getPasswordResetRedirect()).toBeNull();
  });
});

describe('registerSW', () => {
  let register: jest.Mock;
  let addEventListener: jest.SpyInstance;

  beforeEach(() => {
    register = jest.fn().mockResolvedValue({});
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { register },
    });
    addEventListener = jest.spyOn(window, 'addEventListener');
  });

  afterEach(() => {
    addEventListener.mockRestore();
    // @ts-expect-error test cleanup of a property jsdom does not define
    delete navigator.serviceWorker;
  });

  it('registers /sw.js on load in a browser', () => {
    isNativePlatform.mockReturnValue(false);
    registerSW();
    const onLoad = addEventListener.mock.calls.find(([type]) => type === 'load')?.[1] as () => void;
    expect(onLoad).toBeDefined();
    onLoad();
    expect(register).toHaveBeenCalledWith('/sw.js');
  });

  it('does nothing inside the app', () => {
    isNativePlatform.mockReturnValue(true);
    registerSW();
    expect(addEventListener.mock.calls.some(([type]) => type === 'load')).toBe(false);
    expect(register).not.toHaveBeenCalled();
  });
});
