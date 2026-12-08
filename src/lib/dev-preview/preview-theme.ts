import { THEME_CHANGE_EVENT, applyTheme } from '@/lib/theme';

/**
 * The ?theme= query of the dev-only preview pages. `light` or `dark` forces
 * that theme for the page (class, color-scheme and theme-color, through the
 * app's own sync, in memory only; nothing is stored). Anything else (or none)
 * leaves the app's own theme wiring alone (src/lib/theme.ts), so a browser
 * that emulates prefers-color-scheme shows what the real app shows.
 */
export type PreviewTheme = 'light' | 'dark' | 'system';

export function previewTheme(value: unknown): PreviewTheme {
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function applyPreviewTheme(theme: PreviewTheme): void {
  if (theme === 'system') return;
  applyTheme(document, theme);
  window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: theme }));
}
