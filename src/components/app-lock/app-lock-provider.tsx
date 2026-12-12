"use client";

import * as React from 'react';
import { flushSync, createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { getNativeAuthenticator, type AppLockAuthenticator, type AuthResult, type Availability } from '@/lib/app-lock/authenticator';
import { webAuthenticator } from '@/lib/app-lock/web-authenticator';
import { appStorage, lockActive, readSettings, writeSettings, type AppLockSettings } from '@/lib/app-lock/settings';
import { initialState, isLocked, reduce, type AppLockEvent } from '@/lib/app-lock/machine';
import { useRefreshBusy } from '@/lib/app-lock/refresh-activity';
import { setAppCovered } from '@/lib/app-lock/lock-cover';
import { isNativeApp } from '@/lib/platform';
import { AppLockContext, type AppLockContextValue, type LockChange } from './app-lock-context';
import { LockScreen, type LockScreenNote } from './lock-screen';

/** How long the account password check may take before it counts as failed. */
export const PASSWORD_CHECK_TIMEOUT_MS = 20_000;
/** How long a sign-out from the lock screen may take before the lock screen says it has not finished. */
export const SIGN_OUT_NOTICE_MS = 20_000;
/**
 * A prompt that succeeded while the app was hidden (Android 7-9's PIN screen is an activity of
 * its own) is followed by the app's return: a return this soon after is that prompt's own, not
 * time away, even with "Immediately".
 */
export const PROMPT_RETURN_GRACE_MS = 5_000;

const useIsoLayoutEffect = typeof window === 'undefined' ? React.useEffect : React.useLayoutEffect;

const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

export interface AppLockProviderProps {
  children: React.ReactNode;
  /**
   * The signed-in user's id, null when signed out (the lock only covers a signed-in app). Any
   * change to a signed-in user (a sign-in after a sign-out, another account, a session that comes
   * back by itself) locks the app; only the prompt or the account password opens it again.
   */
  userId: string | null;
  /** True while the stored session is being read. */
  authLoading: boolean;
  onSignOut(): Promise<void> | void;
  /** Checks the account password (the phone's screen lock was removed). Absent: only Sign out. */
  verifyPassword?(password: string): Promise<boolean>;
  /** Defaults: the Android plugin in the app, WebAuthn in a browser. */
  authenticator?: AppLockAuthenticator;
  native?: boolean;
  storage?: Storage | null;
  now?: () => number;
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/**
 * The app lock (DESIGN.md section 3.4). Children are always rendered and never unmounted, so a
 * running refresh and its OTP or CAPTCHA wait survive a lock; when locked, an opaque lock screen
 * covers them and everything else on the page is made inert, and the native bank page is hidden
 * (lock-cover.ts). It fails closed: only a prompt that resolved `{ ok: true }`, or the account
 * password when the phone's screen lock was removed, opens the app. A sign-in, or a session that
 * appears by itself, locks it (userId).
 * It is separate from the vault: unlocking one never unlocks the other.
 */
export function AppLockProvider({
  children,
  userId,
  authLoading,
  onSignOut,
  verifyPassword,
  authenticator,
  native: nativeProp,
  storage: storageProp,
  now = Date.now,
}: AppLockProviderProps) {
  const { t } = useTranslation();
  const native = nativeProp ?? isNativeApp();
  const storage = storageProp === undefined ? appStorage() : storageProp;
  const auth = React.useMemo(() => authenticator ?? (native ? getNativeAuthenticator() : webAuthenticator()), [authenticator, native]);

  // Read before the first render, so a cold start is locked before any balance can paint.
  const [settings, setSettings] = React.useState<AppLockSettings>(() => readSettings(storage));
  const active = lockActive(settings, native);
  const [state, dispatch] = React.useReducer(reduce, active, initialState);
  const [availability, setAvailability] = React.useState<Availability | null>(null);
  const [passwordMode, setPasswordMode] = React.useState(false);
  // The account password was checked: the app is unlocked and offers to turn the lock off.
  const [offerOff, setOfferOff] = React.useState(false);
  const [note, setNote] = React.useState<LockScreenNote>(null);
  const [busy, setBusy] = React.useState(false);
  const [mounted, setMounted] = React.useState(false);
  // While the app is in the background: an opaque cover, so a return that turns out to be due for
  // a lock never shows the old frame's balances first. Never during a refresh (an OTP wait).
  const [covered, setCovered] = React.useState(false);
  // Bumped to ask for the automatic prompt again (a return to the app while locked).
  const [promptRequest, setPromptRequest] = React.useState(0);

  const refreshBusy = useRefreshBusy();
  const refreshBusyRef = React.useRef(refreshBusy);
  refreshBusyRef.current = refreshBusy;
  const settingsRef = React.useRef(settings);
  settingsRef.current = settings;
  const nowRef = React.useRef(now);
  nowRef.current = now;
  const passwordModeRef = React.useRef(passwordMode);
  passwordModeRef.current = passwordMode;
  // A prompt is open. Its own trips to the background (Android's PIN screen) are not time away,
  // but a hide during it is remembered and settled when it ends (afterPrompt).
  const promptingRef = React.useRef(false);
  const hiddenDuringPromptRef = React.useRef<number | null>(null);
  // The app was left while no prompt was open: its return asks for the prompt again.
  const awayRef = React.useRef(false);
  // Set by a prompt that succeeded while hidden: the next return within the grace is its own.
  const graceUntilRef = React.useRef<number | null>(null);
  const activeRef = React.useRef(false);
  // Bumped when the session goes away: a prompt still open then is abandoned and its result ignored.
  const promptGenRef = React.useRef(0);
  const signingOutRef = React.useRef(false);

  useIsoLayoutEffect(() => setMounted(true), []);
  activeRef.current = active;

  // Locked on every change to a signed-in user, before that user's data can paint.
  const signedIn = userId !== null;
  const lastUserRef = React.useRef(userId);
  useIsoLayoutEffect(() => {
    const prev = lastUserRef.current;
    lastUserRef.current = userId;
    if (userId !== null && userId !== prev) dispatch({ type: 'lock-now' });
  }, [userId]);

  const knownSignedOut = !authLoading && !signedIn;
  const lockable = mounted && !knownSignedOut;
  const showLock = lockable && isLocked(state);
  const showOffer = lockable && !showLock && offerOff && state.status === 'unlocked';
  const showCover = lockable && !showLock && !showOffer && covered;
  const overApp = showLock || showOffer || showCover;

  // Signed out: a prompt or check still open is abandoned, so the next session starts clean.
  React.useEffect(() => {
    if (!knownSignedOut) return;
    promptGenRef.current += 1;
    promptingRef.current = false;
    hiddenDuringPromptRef.current = null;
    setBusy(false);
  }, [knownSignedOut]);

  const timeAway = React.useCallback((hiddenAt: number) => {
    const shown: AppLockEvent = { type: 'shown', now: nowRef.current(), timeoutMs: settingsRef.current.timeoutMs, refreshBusy: refreshBusyRef.current };
    dispatch({ type: 'hidden', now: hiddenAt });
    dispatch(shown);
  }, []);

  // The native bank page hides under the lock: an HTML lock screen cannot cover a native view.
  useIsoLayoutEffect(() => {
    setAppCovered(overApp);
  }, [overApp]);
  useIsoLayoutEffect(() => () => setAppCovered(false), []);

  // The window flag follows the stored setting (MainActivity set it from the native copy at launch).
  React.useEffect(() => {
    if (native && storage) void auth.setSecureWindow(settingsRef.current.enabled);
  }, [auth, native, storage]);

  React.useEffect(() => {
    let live = true;
    auth.isAvailable().then(
      (a) => live && setAvailability(a),
      () => live && setAvailability({ available: false, reason: 'UNSUPPORTED' }),
    );
    return () => {
      live = false;
    };
  }, [auth]);

  // Time away: wall clock at hide, compared at show.
  React.useEffect(() => {
    if (!active) return;
    const onVisibility = () => {
      const at = nowRef.current();
      if (isHidden()) {
        if (promptingRef.current) {
          if (hiddenDuringPromptRef.current === null) hiddenDuringPromptRef.current = at;
          return;
        }
        dispatch({ type: 'hidden', now: at });
        awayRef.current = true;
        if (!refreshBusyRef.current) setCovered(true);
        return;
      }
      if (promptingRef.current) return;
      const grace = graceUntilRef.current;
      graceUntilRef.current = null;
      const ownReturn = grace !== null && at <= grace;
      // In one commit: the cover goes as the lock (if due) comes, so no frame shows the app between.
      flushSync(() => {
        if (!ownReturn) dispatch({ type: 'shown', now: at, timeoutMs: settingsRef.current.timeoutMs, refreshBusy: refreshBusyRef.current });
        else dispatch({ type: 'shown', now: at, timeoutMs: Number.POSITIVE_INFINITY, refreshBusy: refreshBusyRef.current });
        setCovered(false);
      });
      if (awayRef.current) {
        awayRef.current = false;
        setPromptRequest((n) => n + 1);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      setCovered(false);
    };
  }, [active]);

  // The lock turned off: nothing may stay covered.
  React.useEffect(() => {
    if (!active) setCovered(false);
  }, [active]);

  // A lock held for a refresh shows once the refresh ends; a refresh that ends while the app is
  // away covers it until it returns.
  React.useEffect(() => {
    if (refreshBusy) return;
    dispatch({ type: 'refresh-idle' });
    if (active && isHidden()) setCovered(true);
  }, [refreshBusy, active]);

  // A lock (or the lock turned off) ends a pending "turn it off?" offer.
  React.useEffect(() => {
    if (state.status !== 'unlocked') setOfferOff(false);
  }, [state.status]);

  /**
   * Settles a hide that happened while a prompt or a check was open. Call after its own outcome was
   * dispatched. `ownTrip`: the system prompt itself can take the app to the background (Android
   * 7-9's PIN screen), so after a success that hide is not time away; the account password check
   * never does, so a hide during it always counts from when it happened.
   */
  const afterPrompt = React.useCallback(
    (ok: boolean, ownTrip = true) => {
      const hiddenAt = hiddenDuringPromptRef.current;
      hiddenDuringPromptRef.current = null;
      if (hiddenAt === null) return;
      const own = ok && ownTrip;
      if (isHidden()) {
        // Still away: from now on this is ordinary time away. No automatic prompt on the return
        // that follows: on Android 7-9 the PIN screen's cancel arrives before the app is visible
        // again, and a new prompt then would loop; the Unlock button is the retry.
        const at = nowRef.current();
        dispatch({ type: 'hidden', now: own ? at : hiddenAt });
        if (own) graceUntilRef.current = at + PROMPT_RETURN_GRACE_MS;
        if (activeRef.current && !refreshBusyRef.current) setCovered(true);
      } else if (!own) {
        // Back already: the time since that hide counts. No new prompt (that would loop on a cancel).
        timeAway(hiddenAt);
      }
    },
    [timeAway],
  );

  /** The prompt's result, or null when it was abandoned (signed out meanwhile): then nothing may act on it. */
  const runPrompt = React.useCallback(async (): Promise<AuthResult | null> => {
    if (promptingRef.current) return { ok: false, reason: 'ERROR' };
    const gen = promptGenRef.current;
    promptingRef.current = true;
    hiddenDuringPromptRef.current = null;
    let r: AuthResult;
    try {
      const raw = await auth.authenticate({ title: t('appLock.promptTitle'), subtitle: t('appLock.promptSubtitle') });
      // Anything but a well-formed success is a failure.
      r = raw && raw.ok === true ? { ok: true } : { ok: false, reason: raw && raw.ok === false ? raw.reason : 'ERROR' };
    } catch {
      r = { ok: false, reason: 'ERROR' };
    }
    if (gen !== promptGenRef.current) return null;
    promptingRef.current = false;
    return r;
  }, [auth, t]);

  const unlockWithPrompt = React.useCallback(async () => {
    if (promptingRef.current) return;
    setBusy(true);
    setNote(null);
    const r = await runPrompt();
    if (!r) return;
    setBusy(false);
    if (r.ok) dispatch({ type: 'unlocked' });
    else if (r.reason === 'NO_SCREEN_LOCK') setPasswordMode(true);
    else if (r.reason === 'LOCKOUT') setNote('lockout');
    afterPrompt(r.ok);
    if (r.ok || r.reason === 'NO_SCREEN_LOCK' || r.reason === 'LOCKOUT') return;
    // A prompt that cannot work any more (the computer's PIN removed: a browser reports that as a
    // cancel after its timeout; the phone's screen lock unusable): the account password is the
    // way in, which is still a check. A cancel cannot change availability on Android.
    const gen = promptGenRef.current;
    const a = await auth.isAvailable().catch((): Availability => ({ available: false, reason: 'UNSUPPORTED' }));
    if (gen !== promptGenRef.current) return;
    setAvailability(a);
    if (!a.available) setPasswordMode(true);
    else if (r.reason === 'ERROR') setNote('error');
  }, [auth, runPrompt, afterPrompt]);

  // Entering the lock, and a return to the app while locked: the prompt opens by itself, once.
  React.useEffect(() => {
    if (!showLock) {
      setPasswordMode(false);
      setNote(null);
      return;
    }
    // Drawn while the session is read, but the prompt waits for a session to exist.
    if (isHidden() || authLoading || !signedIn) return;
    const frame = requestAnimationFrame(() => {
      if (!passwordModeRef.current && !isHidden()) void unlockWithPrompt();
    });
    return () => cancelAnimationFrame(frame);
  }, [showLock, promptRequest, unlockWithPrompt, authLoading, signedIn]);

  const save = React.useCallback(
    (next: AppLockSettings): boolean => {
      if (!writeSettings(storage, next)) return false;
      setSettings(next);
      return true;
    },
    [storage],
  );

  const turnOff = React.useCallback(async (): Promise<boolean> => {
    const next: AppLockSettings = native ? { ...settingsRef.current, enabled: false } : { ...settingsRef.current, desktop: false };
    if (!save(next)) return false;
    dispatch({ type: 'disabled' });
    if (native) await auth.setSecureWindow(false);
    return true;
  }, [auth, native, save]);

  const setLockOn = React.useCallback(
    async (on: boolean): Promise<LockChange> => {
      if (promptingRef.current) return 'BUSY';
      if (on) {
        const a = await auth.isAvailable().catch((): Availability => ({ available: false, reason: 'UNSUPPORTED' }));
        setAvailability(a);
        if (!a.available) return 'UNAVAILABLE';
      }
      const r = await runPrompt();
      if (!r) return 'BUSY';
      try {
        if (!r.ok) {
          if (!on && r.reason === 'NO_SCREEN_LOCK') {
            // The phone's screen lock is gone: the lock screen's password check is the way off.
            dispatch({ type: 'lock-now' });
            return 'PASSWORD_NEEDED';
          }
          return r.reason;
        }
        if (!on) return (await turnOff()) ? 'ok' : 'SAVE_FAILED';
        const next: AppLockSettings = native ? { ...settingsRef.current, enabled: true } : { ...settingsRef.current, desktop: true };
        // FLAG_SECURE first: a lock that is on is never left without it.
        if (native && !(await auth.setSecureWindow(true))) return 'SAVE_FAILED';
        if (!save(next)) {
          if (native) await auth.setSecureWindow(false);
          return 'SAVE_FAILED';
        }
        dispatch({ type: 'enabled' });
        return 'ok';
      } finally {
        afterPrompt(r.ok);
      }
    },
    [auth, native, runPrompt, save, turnOff, afterPrompt],
  );

  const setTimeoutMs = React.useCallback((ms: number) => save({ ...settingsRef.current, timeoutMs: ms }), [save]);

  /** Runs the account password check with hides during it recorded, bounded in time. */
  const runCheck = React.useCallback(async (check: () => Promise<boolean>): Promise<boolean | null> => {
    const gen = promptGenRef.current;
    promptingRef.current = true;
    hiddenDuringPromptRef.current = null;
    const ok = (await withTimeout(Promise.resolve().then(check), PASSWORD_CHECK_TIMEOUT_MS, false)) === true;
    if (gen !== promptGenRef.current) return null;
    promptingRef.current = false;
    return ok;
  }, []);

  const onPassword = React.useCallback(
    async (password: string) => {
      if (!verifyPassword) return;
      if (promptingRef.current) return;
      setBusy(true);
      setNote(null);
      const ok = await runCheck(() => verifyPassword(password));
      if (ok === null) return;
      setBusy(false);
      if (!ok) {
        setNote('wrong-password');
        afterPrompt(false, false);
        return;
      }
      // The password is the unlock: from here the normal time-away rule applies again.
      flushSync(() => {
        dispatch({ type: 'unlocked' });
        setOfferOff(true);
      });
      afterPrompt(true, false);
    },
    [verifyPassword, runCheck, afterPrompt],
  );

  const onTurnOff = React.useCallback(async () => {
    setBusy(true);
    setNote(null);
    const ok = await turnOff();
    setBusy(false);
    if (ok) setOfferOff(false);
    else setNote('error');
  }, [turnOff]);

  const onKeepOn = React.useCallback(() => setOfferOff(false), []);

  const [signingOut, setSigningOut] = React.useState(false);
  // In flight until the sign-out itself settles (a timer cannot cancel it); after a while the lock
  // screen says it has not finished. Unlock stays usable meanwhile: a sign-out that hangs must not
  // trap the person.
  const onSignOutClick = React.useCallback(() => {
    if (signingOutRef.current) return;
    signingOutRef.current = true;
    setSigningOut(true);
    setNote(null);
    const notice = setTimeout(() => setNote('sign-out-slow'), SIGN_OUT_NOTICE_MS);
    void Promise.resolve()
      .then(onSignOut)
      .then(
        () => true,
        () => false,
      )
      .then((ok) => {
        clearTimeout(notice);
        signingOutRef.current = false;
        setSigningOut(false);
        setNote(ok ? null : 'sign-out-failed');
      });
  }, [onSignOut]);

  const away = state.status === 'unlocked' && state.hiddenAt !== null;
  const value = React.useMemo<AppLockContextValue>(
    () => ({ native, settings, active, status: state.status, away, availability, setLockOn, setTimeoutMs }),
    [native, settings, active, state.status, away, availability, setLockOn, setTimeoutMs],
  );

  const mode = showOffer ? 'offer-off' : passwordMode ? 'password' : 'prompt';
  return (
    <AppLockContext.Provider value={value}>
      {children}
      {showLock || showOffer ? (
        <LockLayer>
          <LockScreen
            native={native}
            mode={mode}
            note={note}
            busy={busy}
            signingOut={signingOut}
            canCheckPassword={Boolean(verifyPassword)}
            onUnlock={() => void unlockWithPrompt()}
            onSignOut={onSignOutClick}
            onPassword={(pw) => void onPassword(pw)}
            onTurnOff={() => void onTurnOff()}
            onKeepOn={onKeepOn}
          />
        </LockLayer>
      ) : showCover ? (
        <LockLayer>
          <div data-testid="app-lock-cover" className="fixed inset-0 z-[100] bg-background" style={{ pointerEvents: 'auto' }} />
        </LockLayer>
      ) : null}
    </AppLockContext.Provider>
  );
}

const LAYER_EVENTS = ['pointerdown', 'mousedown', 'touchstart', 'focusin', 'focusout'] as const;

/**
 * The lock screen's own layer in <body>. While it is up, every other child of <body> (the app,
 * and any dialog, menu or toast portalled there) is inert and hidden from assistive technology,
 * so nothing behind the lock can be focused, typed into or read out. Pointer-down and focus
 * events stop here, so an open dialog behind the lock does not see them as "outside" and close,
 * and keys pressed outside the layer (Escape on a dialog behind it) reach nothing.
 */
function LockLayer({ children }: { children: React.ReactNode }) {
  const [host, setHost] = React.useState<HTMLElement | null>(null);
  useIsoLayoutEffect(() => {
    const el = document.createElement('div');
    el.setAttribute('data-app-lock-layer', '');
    document.body.appendChild(el);
    const stop = (e: Event) => e.stopPropagation();
    for (const type of LAYER_EVENTS) el.addEventListener(type, stop);
    // Window capture runs before the document listeners Radix uses for Escape. A key pressed with
    // focus outside the layer (on <body>) reaches nothing behind it; Tab moves focus into the
    // layer; the browser's own keys (reload) still work.
    const swallowKeys = (e: KeyboardEvent) => {
      if (e.target instanceof Node && el.contains(e.target)) return;
      e.stopImmediatePropagation();
      if (e.key === 'Tab') {
        const controls = el.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])');
        const target = e.shiftKey ? controls[controls.length - 1] : controls[0];
        if (target) {
          e.preventDefault();
          target.focus();
        }
      }
    };
    window.addEventListener('keydown', swallowKeys, true);
    // Only what this layer added is taken back off: a value another component set is left as it is now.
    const added: Array<[Element, boolean, boolean]> = [];
    const cover = (child: Element) => {
      if (child === el || added.some(([c]) => c === child)) return;
      const addInert = !child.hasAttribute('inert');
      const addHidden = !child.hasAttribute('aria-hidden');
      if (addInert) child.setAttribute('inert', '');
      if (addHidden) child.setAttribute('aria-hidden', 'true');
      added.push([child, addInert, addHidden]);
    };
    for (const child of Array.from(document.body.children)) cover(child);
    // Anything added to <body> while locked (a toast, a portal) is covered too.
    const observer =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver((records) => {
            for (const r of records) for (const n of Array.from(r.addedNodes)) if (n instanceof Element && n.parentElement === document.body) cover(n);
          });
    observer?.observe(document.body, { childList: true });
    setHost(el);
    return () => {
      observer?.disconnect();
      for (const [child, addedInert, addedHidden] of added) {
        if (addedInert) child.removeAttribute('inert');
        if (addedHidden) child.removeAttribute('aria-hidden');
      }
      window.removeEventListener('keydown', swallowKeys, true);
      for (const type of LAYER_EVENTS) el.removeEventListener(type, stop);
      el.remove();
      setHost(null);
    };
  }, []);
  return host ? createPortal(children, host) : null;
}
