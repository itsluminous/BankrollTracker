/**
 * The app's own Diagnostics Capacitor plugin (android/app/src/main/java/com/itsluminous/bankroll/
 * diagnostics): info() gives the app, Android and WebView versions for the refresh log, and
 * shareText() opens Android's share sheet with the exact text the preview showed.
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { intIn, version } from './allowlist';
import type { LogEnv } from './record';
import type { NativeDiagEvent } from './recorder';

export interface DiagnosticsPlugin {
  info(): Promise<{ version?: unknown; build?: unknown; android?: unknown; sdk?: unknown; webview?: unknown }>;
  shareText(o: { text: string; title?: string }): Promise<void>;
}

let plugin: DiagnosticsPlugin | null = null;

export function getDiagnosticsPlugin(): DiagnosticsPlugin {
  plugin ??= registerPlugin<DiagnosticsPlugin>('Diagnostics');
  return plugin;
}

/** True inside the Android app with the plugin: Share then opens Android's share sheet. */
export function isNativeShareAvailable(): boolean {
  try {
    return Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('Diagnostics');
  } catch {
    return false;
  }
}

/** The device facts of the log, each through its validator; anything else the call returns is dropped. */
export async function nativeEnv(p: DiagnosticsPlugin = getDiagnosticsPlugin()): Promise<Partial<LogEnv>> {
  const i = await p.info();
  const env: Partial<LogEnv> = {};
  const v = version(i.version);
  if (v) env.version = v;
  const b = intIn(i.build, 1, 2_100_000_000);
  if (b !== null) env.build = b;
  const a = version(i.android);
  if (a) env.android = a;
  const sdk = intIn(i.sdk, 21, 99);
  if (sdk !== null) env.sdk = sdk;
  const w = version(i.webview);
  if (w) env.webview = w;
  return env;
}

/** The part of a Capacitor plugin proxy that takes event listeners. */
export interface ListenerSource {
  addListener(event: string, fn: (data: Record<string, unknown>) => void): Promise<PluginListenerHandle>;
}

/**
 * Listens to the bank page's native events the log takes (netError, rendererGone,
 * navigationBlocked) and passes on only their fixed facts. Returns a stop function.
 */
export function listenBankPageEvents(source: ListenerSource, onEvent: (e: NativeDiagEvent) => void): () => void {
  const handles: Promise<PluginListenerHandle>[] = [];
  const add = (name: string, map: (d: Record<string, unknown>) => NativeDiagEvent) => {
    try {
      handles.push(source.addListener(name, (d) => onEvent(map(d ?? {}))).catch(() => ({ remove: async () => undefined })));
    } catch {
      // No listener: the log just has fewer lines.
    }
  };
  add('netError', (d) => ({ type: 'netError', code: d.code }));
  add('rendererGone', () => ({ type: 'rendererGone' }));
  add('navigationBlocked', (d) => ({ type: 'navigationBlocked', maintenance: d.maintenance }));
  return () => {
    for (const h of handles) void h.then((x) => x.remove()).catch(() => undefined);
  };
}
