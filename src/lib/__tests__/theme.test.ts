/**
 * @jest-environment jsdom
 */
import {
  DARK_QUERY,
  THEME_CHANGE_EVENT,
  THEME_COLORS,
  THEME_INIT_SCRIPT,
  THEME_STORAGE_KEY,
  applyTheme,
  clearPageThemeChoice,
  currentThemePreference,
  readThemePreference,
  resolveTheme,
  setThemePreference,
  startThemeSync,
  type ThemeState,
} from '../theme';

/** A MediaQueryList for DARK_QUERY whose `matches` the test flips, firing `change`. */
class FakeMql {
  matches: boolean;
  media = DARK_QUERY;
  private listeners = new Set<(e: { matches: boolean }) => void>();
  constructor(matches: boolean, private legacyOnly = false) {
    this.matches = matches;
    if (legacyOnly) {
      // An old WebView: only addListener/removeListener.
      (this as unknown as { addEventListener?: unknown }).addEventListener = undefined;
      (this as unknown as { removeEventListener?: unknown }).removeEventListener = undefined;
    }
  }
  addEventListener(_: 'change', l: (e: { matches: boolean }) => void) { this.listeners.add(l); }
  removeEventListener(_: 'change', l: (e: { matches: boolean }) => void) { this.listeners.delete(l); }
  addListener(l: (e: { matches: boolean }) => void) { this.listeners.add(l); }
  removeListener(l: (e: { matches: boolean }) => void) { this.listeners.delete(l); }
  set(matches: boolean) {
    this.matches = matches;
    this.listeners.forEach((l) => l({ matches }));
  }
  get listenerCount() { return this.listeners.size; }
}

let mql: FakeMql;
const root = () => document.documentElement;
const isDark = () => root().classList.contains('dark');
const meta = () => document.querySelector('meta[name="theme-color"]')!.getAttribute('content');

function setSystem(dark: boolean, legacyOnly = false) {
  mql = new FakeMql(dark, legacyOnly);
  window.matchMedia = jest.fn((q: string) => {
    if (q !== DARK_QUERY) throw new Error(`unexpected query ${q}`);
    return mql as unknown as MediaQueryList;
  });
}

function blockStorage() {
  const err = () => { throw new DOMException('blocked', 'SecurityError'); };
  jest.spyOn(Storage.prototype, 'getItem').mockImplementation(err);
  jest.spyOn(Storage.prototype, 'setItem').mockImplementation(err);
  jest.spyOn(Storage.prototype, 'removeItem').mockImplementation(err);
}

beforeEach(() => {
  jest.restoreAllMocks();
  localStorage.clear();
  clearPageThemeChoice(window);
  root().className = '';
  root().removeAttribute('style');
  document.head.innerHTML = '<meta name="theme-color" content="#ffffff">';
  setSystem(false);
});

const runInitScript = () => new Function(THEME_INIT_SCRIPT)();

describe('readThemePreference', () => {
  it.each([
    ['light', 'light'],
    ['dark', 'dark'],
    [null, 'system'],
    ['system', 'system'],
    ['DARK', 'system'],
    ['', 'system'],
    ['{"theme":"dark"}', 'system'],
  ])('stored %p reads as %p', (stored, expected) => {
    if (stored !== null) localStorage.setItem(THEME_STORAGE_KEY, stored);
    expect(readThemePreference(() => localStorage)).toBe(expected);
  });

  it('reads blocked storage as following the system', () => {
    blockStorage();
    expect(readThemePreference(() => localStorage)).toBe('system');
    expect(readThemePreference(() => { throw new Error('no storage'); })).toBe('system');
    expect(readThemePreference(() => null)).toBe('system');
  });
});

describe('resolveTheme', () => {
  it('follows the system unless a manual choice is stored', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });
});

describe('the inline head script', () => {
  it('sets dark when the system is dark', () => {
    setSystem(true);
    runInitScript();
    expect(isDark()).toBe(true);
    expect(root().style.colorScheme).toBe('dark');
    expect(meta()).toBe(THEME_COLORS.dark);
  });

  it('sets light when the system is light', () => {
    root().classList.add('dark');
    runInitScript();
    expect(isDark()).toBe(false);
    expect(root().style.colorScheme).toBe('light');
    expect(meta()).toBe(THEME_COLORS.light);
  });

  it('lets a stored choice override the system', () => {
    setSystem(true);
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    runInitScript();
    expect(isDark()).toBe(false);
    setSystem(false);
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    runInitScript();
    expect(isDark()).toBe(true);
  });

  it('falls back to the system for an invalid stored value or blocked storage', () => {
    setSystem(true);
    localStorage.setItem(THEME_STORAGE_KEY, 'purple');
    runInitScript();
    expect(isDark()).toBe(true);
    root().className = '';
    blockStorage();
    expect(() => runInitScript()).not.toThrow();
    expect(isDark()).toBe(true);
  });

  it('never throws, and leaves light, without matchMedia', () => {
    (window as unknown as { matchMedia?: unknown }).matchMedia = undefined;
    expect(() => runInitScript()).not.toThrow();
    expect(isDark()).toBe(false);
  });

  it('decides exactly as readThemePreference + resolveTheme', () => {
    const stored = [null, 'light', 'dark', 'system', 'bogus', 'blocked'] as const;
    for (const s of stored) {
      for (const dark of [false, true]) {
        jest.restoreAllMocks();
        localStorage.clear();
        root().className = '';
        setSystem(dark);
        if (s === 'blocked') blockStorage();
        else if (s !== null) localStorage.setItem(THEME_STORAGE_KEY, s);
        runInitScript();
        const expected = resolveTheme(readThemePreference(() => localStorage), dark);
        expect([s, dark, isDark() ? 'dark' : 'light']).toEqual([s, dark, expected]);
      }
    }
  });

  it('is a self-contained ES5 script that cannot close its own <script> tag', () => {
    expect(THEME_INIT_SCRIPT).not.toMatch(/<\//);
    expect(THEME_INIT_SCRIPT).not.toMatch(/=>|`|\blet\b|\bconst\b/);
    expect(THEME_INIT_SCRIPT).toContain(JSON.stringify(THEME_STORAGE_KEY));
  });
});

describe('applyTheme', () => {
  it('sets the class, color-scheme and every theme-color meta', () => {
    document.head.innerHTML += '<meta name="theme-color" content="#000">';
    applyTheme(document, 'dark');
    expect(isDark()).toBe(true);
    expect(root().style.colorScheme).toBe('dark');
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => expect(m.getAttribute('content')).toBe(THEME_COLORS.dark));
    applyTheme(document, 'light');
    expect(isDark()).toBe(false);
  });
});

describe('startThemeSync', () => {
  it('applies the system theme at once and flips live when it changes', () => {
    setSystem(true);
    const seen: ThemeState[] = [];
    const stop = startThemeSync(window, (s) => seen.push(s));
    expect(isDark()).toBe(true);
    mql.set(false);
    expect(isDark()).toBe(false);
    expect(meta()).toBe(THEME_COLORS.light);
    mql.set(true);
    expect(isDark()).toBe(true);
    expect(seen).toEqual([
      { theme: 'dark', preference: 'system' },
      { theme: 'light', preference: 'system' },
      { theme: 'dark', preference: 'system' },
    ]);
    stop();
    expect(mql.listenerCount).toBe(0);
    mql.set(false);
    expect(isDark()).toBe(true);
  });

  it('follows a stored choice over system changes, and the system again once it is cleared', () => {
    const seen: ThemeState[] = [];
    const stop = startThemeSync(window, (s) => seen.push(s));
    expect(setThemePreference(window, 'dark')).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(isDark()).toBe(true);
    mql.set(false);
    expect(isDark()).toBe(true);
    expect(setThemePreference(window, 'system')).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(isDark()).toBe(false);
    expect(seen.at(-1)).toEqual({ theme: 'light', preference: 'system' });
    stop();
  });

  it('follows a choice made in another tab (storage event)', () => {
    const stop = startThemeSync(window);
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'dark' }));
    expect(isDark()).toBe(true);
    localStorage.setItem('unrelated', 'x');
    localStorage.removeItem(THEME_STORAGE_KEY);
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated', newValue: 'x' }));
    expect(isDark()).toBe(true);
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(isDark()).toBe(false);
    stop();
  });

  it('changes this page even when storage refuses the choice', () => {
    blockStorage();
    const stop = startThemeSync(window);
    expect(setThemePreference(window, 'dark')).toBe(false);
    expect(isDark()).toBe(true);
    mql.set(true);
    mql.set(false);
    expect(isDark()).toBe(true);
    stop();
  });

  it('ignores a malformed change event and keeps the choice it had', () => {
    blockStorage();
    const stop = startThemeSync(window);
    setThemePreference(window, 'dark');
    window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: '<b>light</b>' }));
    window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { theme: 'light' } }));
    expect(isDark()).toBe(true);
    expect(root().className).toBe('dark');
    stop();
  });

  it('shares the page choice with a sync started later, so it is not reverted', () => {
    blockStorage();
    const first = startThemeSync(window);
    setThemePreference(window, 'dark');
    expect(currentThemePreference(window)).toBe('dark');
    // The menu's hook mounts after the choice: storage cannot tell it, the shared page choice does.
    const seen: ThemeState[] = [];
    const second = startThemeSync(window, (s) => seen.push(s));
    expect(seen).toEqual([{ theme: 'dark', preference: 'dark' }]);
    expect(isDark()).toBe(true);
    first();
    second();
  });

  it('works with a WebView that only has addListener', () => {
    setSystem(false, true);
    const stop = startThemeSync(window);
    mql.set(true);
    expect(isDark()).toBe(true);
    stop();
    expect(mql.listenerCount).toBe(0);
  });
});
