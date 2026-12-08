import * as fs from 'fs';
import * as path from 'path';
import { render, act, renderHook } from '@testing-library/react';
import { DARK_QUERY, THEME_STORAGE_KEY, clearPageThemeChoice, setThemePreference } from '@/lib/theme';

const mockSetMode = jest.fn((_options: unknown) => Promise.resolve());
let mockNative = false;

jest.mock('@/lib/app-theme-plugin', () => ({ getAppThemePlugin: () => ({ setMode: (o: unknown) => mockSetMode(o) }) }));
jest.mock('@/lib/platform', () => ({ isNativeApp: () => mockNative }));

// Imported after the mocks.
import { ThemeSync, useThemeState } from '../theme-sync';

let dark = false;
const listeners = new Set<() => void>();

beforeEach(() => {
  mockSetMode.mockClear();
  mockNative = false;
  dark = false;
  listeners.clear();
  localStorage.clear();
  clearPageThemeChoice(window);
  document.documentElement.className = '';
  window.matchMedia = jest.fn((q: string) => ({
    media: q,
    get matches() { return q === DARK_QUERY && dark; },
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
  })) as unknown as typeof window.matchMedia;
});

const flipSystem = (d: boolean) => act(() => {
  dark = d;
  listeners.forEach((l) => l());
});

describe('ThemeSync', () => {
  it('keeps the class on <html> in step with the system theme', () => {
    const { unmount } = render(<ThemeSync />);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    flipSystem(true);
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    flipSystem(false);
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    unmount();
    expect(listeners.size).toBe(0);
  });

  it('never calls the native plugin in a browser', () => {
    render(<ThemeSync />);
    flipSystem(true);
    act(() => { setThemePreference(window, 'dark'); });
    expect(mockSetMode).not.toHaveBeenCalled();
  });

  it('in the app, tells the activity each choice, and "system" while following the phone', () => {
    mockNative = true;
    render(<ThemeSync />);
    expect(mockSetMode).toHaveBeenLastCalledWith({ mode: 'system' });
    act(() => { setThemePreference(window, 'dark'); });
    expect(mockSetMode).toHaveBeenLastCalledWith({ mode: 'dark' });
    act(() => { setThemePreference(window, 'light'); });
    expect(mockSetMode).toHaveBeenLastCalledWith({ mode: 'light' });
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    act(() => { setThemePreference(window, 'system'); });
    expect(mockSetMode).toHaveBeenLastCalledWith({ mode: 'system' });
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it('does not call the activity again when only the phone theme changes under a manual choice', () => {
    mockNative = true;
    render(<ThemeSync />);
    act(() => { setThemePreference(window, 'dark'); });
    mockSetMode.mockClear();
    // The activity's own night mode makes the WebView report dark; nothing changes for the page.
    flipSystem(true);
    flipSystem(false);
    expect(mockSetMode).not.toHaveBeenCalled();
  });
});

describe('useThemeState', () => {
  it('reports the choice and the theme, and follows changes', () => {
    const { result } = renderHook(() => useThemeState());
    expect(result.current).toEqual({ theme: 'light', preference: 'system' });
    flipSystem(true);
    expect(result.current).toEqual({ theme: 'dark', preference: 'system' });
    act(() => { setThemePreference(window, 'light'); });
    expect(result.current).toEqual({ theme: 'light', preference: 'light' });
  });
});

describe('root layout', () => {
  const layout = fs.readFileSync(path.join(__dirname, '../../app/layout.tsx'), 'utf8');

  it('runs the theme script in <head>, before the body paints', () => {
    const head = layout.slice(layout.indexOf('<head>'), layout.indexOf('</head>'));
    expect(head).toContain('<script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />');
    expect(head).toContain('<meta name="color-scheme" content="light dark" />');
  });

  it('keeps React from undoing the class the script set on <html>, and syncs after hydration', () => {
    expect(layout).toMatch(/<html lang="en" suppressHydrationWarning>/);
    expect(layout).toContain('<ThemeSync />');
  });
});
