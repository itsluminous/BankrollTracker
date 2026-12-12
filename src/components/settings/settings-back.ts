/**
 * What Android's Back does on a Settings page, asked by MainActivity (settingsBack) before it goes
 * back in the WebView's history:
 * - "pass": the app lock covers the page, so Back keeps Android's default (the app goes to the
 *   background) and the page under the lock is left as it is.
 * - "closed": a dialog was open; it is closed (as Escape closes it) and the page stays.
 * - "back": go back to the page before, as the page's own back arrow does.
 */
export type SettingsBack = 'pass' | 'closed' | 'back';

export const SETTINGS_BACK_HOOK = '__bankrollSettingsBack';

export function settingsBack(doc: Document = document): SettingsBack {
  if (doc.querySelector('[data-app-lock-layer]')) return 'pass';
  const open = doc.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]');
  if (open) {
    // Radix closes its dialog on an Escape keydown that reaches the document.
    open.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    return 'closed';
  }
  return 'back';
}

/** Puts the hook where the native Back handler finds it; returns the undo. */
export function installSettingsBack(): () => void {
  const w = window as unknown as Record<string, unknown>;
  const hook = () => settingsBack();
  w[SETTINGS_BACK_HOOK] = hook;
  return () => {
    if (w[SETTINGS_BACK_HOOK] === hook) delete w[SETTINGS_BACK_HOOK];
  };
}
