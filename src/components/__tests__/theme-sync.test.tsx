import * as fs from 'fs';
import * as path from 'path';
import { render, act } from '@testing-library/react';
import { SystemBarsStyle } from '@capacitor/core';
import { DARK_QUERY, THEME_STORAGE_KEY, setThemePreference } from '@/lib/theme';

const mockSetStyle = jest.fn((_options: unknown) => Promise.resolve());
let mockNative = false;

jest.mock('@capacitor/core', () => {
  const actual = jest.requireActual('@capacitor/core');
  return { ...actual, SystemBars: { setStyle: (o: unknown) => mockSetStyle(o) } };
});
jest.mock('@/lib/platform', () => ({ isNativeApp: () => mockNative }));

// Imported after the mocks.
import { ThemeSync, systemBarsStyleFor } from '../theme-sync';

let dark = false;
const listeners = new Set<() => void>();

beforeEach(() => {
  mockSetStyle.mockClear();
  mockNative = false;
  dark = false;
  listeners.clear();
  localStorage.clear();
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

  it('never calls the native bars in a browser', () => {
    render(<ThemeSync />);
    flipSystem(true);
    expect(mockSetStyle).not.toHaveBeenCalled();
  });

  it('in the app, leaves the bars to Android while following the system and sets them for a manual choice', () => {
    mockNative = true;
    render(<ThemeSync />);
    expect(mockSetStyle).toHaveBeenLastCalledWith({ style: SystemBarsStyle.Default });
    act(() => { setThemePreference(window, 'dark'); });
    expect(mockSetStyle).toHaveBeenLastCalledWith({ style: SystemBarsStyle.Dark });
    act(() => { setThemePreference(window, 'light'); });
    expect(mockSetStyle).toHaveBeenLastCalledWith({ style: SystemBarsStyle.Light });
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('maps theme states to bar styles', () => {
    expect(systemBarsStyleFor({ theme: 'dark', preference: 'system' })).toBe(SystemBarsStyle.Default);
    expect(systemBarsStyleFor({ theme: 'dark', preference: 'dark' })).toBe(SystemBarsStyle.Dark);
    expect(systemBarsStyleFor({ theme: 'light', preference: 'light' })).toBe(SystemBarsStyle.Light);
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
