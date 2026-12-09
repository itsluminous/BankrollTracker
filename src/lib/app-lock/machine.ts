/**
 * The app lock's state, as a pure reducer (DESIGN.md section 3.4). Wall-clock time decides a
 * timeout, never a running timer, so a WebView suspended in the background still locks on its
 * return. A lock that falls due while a bank refresh runs waits (`pending-lock`) and shows when
 * the refresh ends, so an OTP or CAPTCHA prompt is never covered.
 */
export type LockReason = 'cold-start' | 'timeout';

export type AppLockState =
  | { status: 'disabled' }
  | { status: 'unlocked'; hiddenAt: number | null }
  | { status: 'locked'; reason: LockReason }
  | { status: 'pending-lock' };

export type AppLockEvent =
  /** Start, or the setting was read again: on means locked until the person unlocks. */
  | { type: 'init'; active: boolean }
  /** The app went to the background. */
  | { type: 'hidden'; now: number }
  /** The app came back. */
  | { type: 'shown'; now: number; timeoutMs: number; refreshBusy: boolean }
  /** The refresh that held a due lock has ended. */
  | { type: 'refresh-idle' }
  /** The prompt resolved `{ ok: true }` (or the account password was checked). */
  | { type: 'unlocked' }
  /** The person turned the lock on in Settings, after a successful prompt. */
  | { type: 'enabled' }
  /** The person turned the lock off, after a successful prompt (or the password check). */
  | { type: 'disabled' }
  /** Lock now: a change of signed-in user, or turning the lock off from Settings when the phone's screen lock is gone (the password path does it). */
  | { type: 'lock-now' };

export const INITIAL_DISABLED: AppLockState = { status: 'disabled' };

export function initialState(active: boolean): AppLockState {
  return active ? { status: 'locked', reason: 'cold-start' } : { status: 'disabled' };
}

/** True when the lock screen must be drawn over the app. */
export function isLocked(s: AppLockState): boolean {
  return s.status === 'locked';
}

export function reduce(s: AppLockState, e: AppLockEvent): AppLockState {
  switch (e.type) {
    case 'init':
      return initialState(e.active);
    case 'enabled':
      // Only from off: an "on" that is already locked stays locked.
      return s.status === 'disabled' ? { status: 'unlocked', hiddenAt: null } : s;
    case 'disabled':
      return { status: 'disabled' };
    case 'hidden':
      // The first time it left counts; a second hide before a show changes nothing.
      return s.status === 'unlocked' && s.hiddenAt === null ? { status: 'unlocked', hiddenAt: e.now } : s;
    case 'shown': {
      if (s.status !== 'unlocked' || s.hiddenAt === null) return s;
      const away = e.now - s.hiddenAt;
      // A clock that went backwards cannot prove the app was away briefly: lock.
      const due = away < 0 || away >= e.timeoutMs;
      if (!due) return { status: 'unlocked', hiddenAt: null };
      return e.refreshBusy ? { status: 'pending-lock' } : { status: 'locked', reason: 'timeout' };
    }
    case 'refresh-idle':
      return s.status === 'pending-lock' ? { status: 'locked', reason: 'timeout' } : s;
    case 'unlocked':
      return s.status === 'locked' ? { status: 'unlocked', hiddenAt: null } : s;
    case 'lock-now':
      return s.status === 'disabled' ? s : { status: 'locked', reason: 'timeout' };
  }
}
