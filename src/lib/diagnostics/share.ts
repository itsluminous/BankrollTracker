/**
 * The ways a refresh log leaves the app, each only from the preview dialog after the person saw the
 * exact text. Android: the share sheet (Diagnostics.shareText) and Copy. Web: Copy, Download .txt,
 * and the Web Share API where the browser has it. No package is needed for any of them.
 */
import { getDiagnosticsPlugin, isNativeShareAvailable, type DiagnosticsPlugin } from './native';

export type ShareResult = 'done' | 'cancelled' | 'failed';

export interface LogSharer {
  /** Android's share sheet. */
  native: boolean;
  /** The browser's own share (navigator.share). */
  webShare: boolean;
  /** A .txt download (not in the Android app: its WebView saves no downloads). */
  download: boolean;
  share(title: string, text: string): Promise<ShareResult>;
  copy(text: string): Promise<boolean>;
  downloadText(fileName: string, text: string): boolean;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to the selection copy.
  }
  let ta: HTMLTextAreaElement | null = null;
  try {
    ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    // Inside the open dialog: a modal dialog keeps focus in itself, so a textarea outside it could
    // not be selected and the copy would take nothing.
    const host = document.querySelector('[role="dialog"][data-state="open"]') ?? document.body;
    host.appendChild(ta);
    ta.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    // The log text never stays in the page.
    ta?.remove();
  }
}

function downloadText(fileName: string, text: string): boolean {
  try {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

function hasWebShare(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
  try {
    return typeof navigator.canShare !== 'function' || navigator.canShare({ text: 'x' });
  } catch {
    return false;
  }
}

/** The sharer for where the app runs; tests pass a fake plugin and `native`. */
export function createLogSharer(o: { native?: boolean; plugin?: DiagnosticsPlugin } = {}): LogSharer {
  const native = o.native ?? isNativeShareAvailable();
  const webShare = !native && hasWebShare();
  return {
    native,
    webShare,
    download: !native,
    async share(title, text) {
      if (native) {
        try {
          await (o.plugin ?? getDiagnosticsPlugin()).shareText({ text, title });
          return 'done';
        } catch {
          return 'failed';
        }
      }
      if (!webShare) return 'failed';
      try {
        await navigator.share({ title, text });
        return 'done';
      } catch (e) {
        return e instanceof Error && e.name === 'AbortError' ? 'cancelled' : 'failed';
      }
    },
    copy: copyText,
    downloadText,
  };
}
