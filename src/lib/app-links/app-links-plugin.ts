/**
 * The app's own AppLinks Capacitor plugin (android/app/src/main/java/com/itsluminous/bankroll/
 * applinks): the https link to the public site that opened the app, kept until the page takes it.
 * `appLink` fires when one arrives while the app runs; it carries nothing, so the page always
 * reads the link through takePending and each link is applied once.
 */
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface AppLinksPlugin {
  takePending(): Promise<{ url?: string | null }>;
  addListener(event: 'appLink', fn: () => void): Promise<PluginListenerHandle>;
}

let plugin: AppLinksPlugin | null = null;

/** The native plugin, registered on first use. */
export function getAppLinksPlugin(): AppLinksPlugin {
  plugin ??= registerPlugin<AppLinksPlugin>('AppLinks');
  return plugin;
}
