/**
 * The app's own AppTheme Capacitor plugin (android/app/src/main/java/com/itsluminous/bankroll/
 * apptheme): setMode puts the Android activity in the page's theme choice, so the window behind
 * the page, the status and navigation bars and the next launch match it.
 */
import { registerPlugin } from '@capacitor/core';
import type { ThemePreference } from '@/lib/theme';

export interface AppThemePlugin {
  setMode(o: { mode: ThemePreference }): Promise<void>;
}

let plugin: AppThemePlugin | null = null;

/** The native plugin, registered on first use. */
export function getAppThemePlugin(): AppThemePlugin {
  plugin ??= registerPlugin<AppThemePlugin>('AppTheme');
  return plugin;
}
