/**
 * Whether the app lock (or its background cover) is over the app now. The app lock writes it;
 * the Android bank page reads it and hides the native bank window while it is true, because a
 * native view sits above the app WebView and an HTML lock screen cannot cover it. A lock that is
 * held for a running refresh is not over the app, so an OTP or CAPTCHA wait is never hidden.
 */
let covered = false;
const listeners = new Set<() => void>();

export function setAppCovered(on: boolean): void {
  if (covered === on) return;
  covered = on;
  for (const l of Array.from(listeners)) l();
}

export function isAppCovered(): boolean {
  return covered;
}

export function subscribeAppCovered(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
