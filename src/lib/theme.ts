/**
 * Light and dark theme.
 *
 * The app follows the system theme (`prefers-color-scheme`, which the
 * Android WebView reports from the phone's dark theme). A manual choice can
 * override it: it is stored per device in localStorage under
 * THEME_STORAGE_KEY as 'light' or 'dark'. No entry, or any other value, means
 * "follow the system". Storage that cannot be read (blocked, sandboxed,
 * private mode) also means "follow the system".
 *
 * The theme is applied twice:
 * - before the first paint, by THEME_INIT_SCRIPT, an inline script in the
 *   root layout's <head>, so the page never flashes light in dark mode;
 * - after hydration, by startThemeSync, which keeps it current when the
 *   system theme or the stored choice changes.
 * Both must agree; src/lib/__tests__/theme.test.ts checks them against each
 * other.
 */

export type Theme = 'light' | 'dark';
export type ThemePreference = Theme | 'system';

/** localStorage key of the manual choice ('light' | 'dark'); absent = follow the system. */
export const THEME_STORAGE_KEY = 'bankroll.theme';
/** Fired on window when this page changes the stored choice (localStorage `storage` events only reach other pages). */
export const THEME_CHANGE_EVENT = 'bankroll:themechange';
export const DARK_QUERY = '(prefers-color-scheme: dark)';

/**
 * The browser bar colour (`<meta name="theme-color">`) per theme: the app's
 * --background token (globals.css), light `210 29% 96%`, dark `210 10% 10%`.
 */
export const THEME_COLORS: Readonly<Record<Theme, string>> = { light: '#f2f5f8', dark: '#171a1c' };

/** The stored manual choice, or 'system' when there is none, it is not 'light'/'dark', or storage cannot be read. */
export function readThemePreference(storage: () => Storage | null | undefined): ThemePreference {
  try {
    const v = storage()?.getItem(THEME_STORAGE_KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function resolveTheme(preference: ThemePreference, systemDark: boolean): Theme {
  if (preference === 'light' || preference === 'dark') return preference;
  return systemDark ? 'dark' : 'light';
}

/** Sets the `dark` class, `color-scheme` and the theme-color meta on the document. */
export function applyTheme(doc: Document, theme: Theme): void {
  const root = doc.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  root.style.colorScheme = theme;
  doc.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', THEME_COLORS[theme]));
}

/**
 * This page's own choice, kept in memory next to storage: it wins even when
 * storage refused to keep it, and every sync in the page reads the same one.
 * A choice made in another tab (a `storage` event) clears it.
 */
const pageChoice = new WeakMap<Window, ThemePreference>();

/** Forgets this page's in-memory choice (tests start each case from storage alone). */
export function clearPageThemeChoice(win: Window): void {
  pageChoice.delete(win);
}

/** The current choice: this page's own, else the stored one, else 'system'. */
export function currentThemePreference(win: Window): ThemePreference {
  return pageChoice.get(win) ?? readThemePreference(() => win.localStorage);
}

/**
 * Stores a manual choice ('system' removes it) and tells this page's
 * startThemeSync. Returns false when storage refused the write; the theme
 * still changes for this page.
 */
export function setThemePreference(win: Window, preference: ThemePreference): boolean {
  pageChoice.set(win, preference);
  let stored = true;
  try {
    if (preference === 'system') win.localStorage.removeItem(THEME_STORAGE_KEY);
    else win.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    stored = false;
  }
  win.dispatchEvent(new CustomEvent<ThemePreference>(THEME_CHANGE_EVENT, { detail: preference }));
  return stored;
}

export type ThemeState = { theme: Theme; preference: ThemePreference };

/**
 * Applies the theme now and whenever the system theme or the stored choice
 * changes (in this page or another tab). Calls onChange with each applied
 * state, the first time synchronously. Returns the unsubscribe function.
 */
export function startThemeSync(win: Window, onChange?: (s: ThemeState) => void): () => void {
  const mql = typeof win.matchMedia === 'function' ? win.matchMedia(DARK_QUERY) : null;
  let last: ThemeState | null = null;

  const update = () => {
    const preference = currentThemePreference(win);
    const theme = resolveTheme(preference, mql?.matches === true);
    applyTheme(win.document, theme);
    if (!last || last.theme !== theme || last.preference !== preference) {
      last = { theme, preference };
      onChange?.(last);
    }
  };
  const onSystem = () => update();
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === THEME_STORAGE_KEY) {
      pageChoice.delete(win);
      update();
    }
  };
  const onLocal = (e: Event) => {
    const p = (e as CustomEvent<unknown>).detail;
    if (p !== 'light' && p !== 'dark' && p !== 'system') return;
    // The page's own choice wins even when storage refused to keep it.
    pageChoice.set(win, p);
    update();
  };

  update();
  if (mql) {
    if (typeof mql.addEventListener === 'function') mql.addEventListener('change', onSystem);
    else mql.addListener?.(onSystem);
  }
  win.addEventListener('storage', onStorage);
  win.addEventListener(THEME_CHANGE_EVENT, onLocal);
  return () => {
    if (mql) {
      if (typeof mql.removeEventListener === 'function') mql.removeEventListener('change', onSystem);
      else mql.removeListener?.(onSystem);
    }
    win.removeEventListener('storage', onStorage);
    win.removeEventListener(THEME_CHANGE_EVENT, onLocal);
  };
}

/**
 * The inline <head> script: the same decision as readThemePreference +
 * resolveTheme + applyTheme, before the first paint. A constant: nothing is
 * interpolated into it. It must stay ES5 and must never throw (a failure
 * leaves the light theme, which CSS also gives).
 */
export const THEME_INIT_SCRIPT = [
  '(function(){try{',
  'var p=null;',
  `try{p=window.localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)})}catch(e){}`,
  "if(p!=='light'&&p!=='dark'){",
  `p=window.matchMedia&&window.matchMedia(${JSON.stringify(DARK_QUERY)}).matches?'dark':'light'}`,
  'var d=document.documentElement;',
  "if(p==='dark')d.classList.add('dark');else d.classList.remove('dark');",
  'd.style.colorScheme=p;',
  `var c=p==='dark'?${JSON.stringify(THEME_COLORS.dark)}:${JSON.stringify(THEME_COLORS.light)};`,
  "var m=document.querySelectorAll('meta[name=\"theme-color\"]');",
  "for(var i=0;i<m.length;i++)m[i].setAttribute('content',c);",
  '}catch(e){}})();',
].join('');
