"use client";

import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { Fingerprint, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

/**
 * prompt: the Unlock button (the system prompt opens by itself; this retries it).
 * password: the phone has no screen lock any more (or the prompt cannot work any more); the
 *   account password opens the app.
 * offer-off: the password was right and the app is unlocked; turn the lock off, or keep it.
 */
export type LockScreenMode = 'prompt' | 'password' | 'offer-off';
export type LockScreenNote = 'lockout' | 'error' | 'wrong-password' | 'sign-out-failed' | 'sign-out-slow' | null;

export interface LockScreenProps {
  native: boolean;
  mode: LockScreenMode;
  note: LockScreenNote;
  busy: boolean;
  /** A sign-out is under way. */
  signingOut?: boolean;
  /** False when the password check is not wired (only Sign out is offered then). */
  canCheckPassword: boolean;
  onUnlock(): void;
  onSignOut(): void;
  onPassword(password: string): void;
  onTurnOff(): void;
  onKeepOn(): void;
}

/** The full-screen lock (app-lock-mockups.html, Option 2): opaque, in the app's own tokens. */
export function LockScreen({ native, mode, note, busy, signingOut = false, canCheckPassword, onUnlock, onSignOut, onPassword, onTurnOff, onKeepOn }: LockScreenProps) {
  const { t } = useTranslation();
  const [password, setPassword] = React.useState('');
  React.useEffect(() => {
    if (mode !== 'password') setPassword('');
  }, [mode]);
  const signOutNote = note === 'sign-out-failed' ? t('appLock.signOutFailed') : note === 'sign-out-slow' ? t('appLock.signOutSlow') : null;
  const noteText =
    note === 'lockout' ? t('appLock.lockout') : note === 'error' ? t('appLock.error') : note === 'wrong-password'
          ? t('appLock.passwordWrong')
          : null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-lock-title"
      data-testid="app-lock-screen"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-background p-6 text-foreground"
      style={{ pointerEvents: 'auto' }}
    >
      <div className="flex max-w-[300px] flex-col items-center gap-3.5 text-center">
        <Wallet className="h-14 w-14 text-primary" aria-hidden />
        <h1 id="app-lock-title" className="text-[22px] font-semibold">
          {t('appLock.appName')}
        </h1>
        {mode === 'prompt' ? (
          <>
            <p className="text-muted-foreground">{native ? t('appLock.locked') : t('appLock.lockedWeb')}</p>
            {noteText ? (
              <p role="alert" className="text-sm text-muted-foreground">
                {noteText}
              </p>
            ) : null}
            <Button onClick={onUnlock} disabled={busy} autoFocus>
              <Fingerprint aria-hidden />
              {busy ? t('appLock.unlocking') : t('appLock.unlock')}
            </Button>
          </>
        ) : mode === 'password' ? (
          <>
            <p className="text-muted-foreground">{native ? t('appLock.screenLockGone') : t('appLock.screenLockGoneWeb')}</p>
            {canCheckPassword ? (
              <form
                className="flex w-full flex-col gap-3 text-left"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (password) onPassword(password);
                }}
              >
                <Label htmlFor="app-lock-password">{t('appLock.passwordLabel')}</Label>
                <Input
                  id="app-lock-password"
                  autoFocus
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  disabled={busy}
                />
                {noteText ? (
                  <p role="alert" className="text-sm text-destructive">
                    {noteText}
                  </p>
                ) : null}
                <Button type="submit" disabled={busy || !password}>
                  {busy ? t('appLock.checking') : t('appLock.passwordButton')}
                </Button>
              </form>
            ) : null}
          </>
        ) : (
          <>
            <p className="text-muted-foreground">{native ? t('appLock.offerOff') : t('appLock.offerOffWeb')}</p>
            {noteText ? (
              <p role="alert" className="text-sm text-destructive">
                {noteText}
              </p>
            ) : null}
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={onTurnOff} disabled={busy} autoFocus>
                {t('appLock.turnOff')}
              </Button>
              <Button variant="outline" onClick={onKeepOn} disabled={busy}>
                {t('appLock.keepOn')}
              </Button>
            </div>
          </>
        )}
        {signOutNote ? (
          <p role="alert" className="text-sm text-destructive">
            {signOutNote}
          </p>
        ) : null}
        {/* Not disabled by a prompt or password check: one that hangs must not trap the person. */}
        <Button variant="link" size="sm" className="h-auto p-0 text-muted-foreground" onClick={onSignOut} disabled={signingOut}>
          {signingOut ? t('appLock.signingOut') : t('appLock.signOut')}
        </Button>
      </div>
    </div>
  );
}
