"use client";

import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Fingerprint, KeyRound, Loader2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MIN_PASSPHRASE_CODE_POINTS } from '@/lib/vault';
import { settingsErrorKey, toSettingsError, type SettingsErrorCode } from '@/lib/settings/errors';
import { useVault } from './vault-context';

/** The word the user types to confirm a vault reset. */
export const RESET_CONFIRM_WORD = 'reset';

export function ErrorNote({ code }: { code: SettingsErrorCode | null }) {
  const { t } = useTranslation();
  if (!code) return null;
  return (
    <Alert variant="destructive" role="alert">
      <AlertTriangle className="h-4 w-4" />
      <AlertDescription>{t(settingsErrorKey(code))}</AlertDescription>
    </Alert>
  );
}

interface SecretFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
  /** Always off: password managers must not offer to save a vault passphrase or a bank secret. */
  autoComplete: 'off';
  autoFocus?: boolean;
}

/** A password input that never spellchecks or autocorrects what is typed. */
export function SecretField({ id, label, value, onChange, hint, autoComplete, autoFocus }: SecretFieldProps) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        autoFocus={autoFocus}
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function KeepUnlocked({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-2">
      <Checkbox id="vault-keep-unlocked" checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <Label htmlFor="vault-keep-unlocked" className="font-normal">
        {t('vault.keepUnlocked')}
      </Label>
    </div>
  );
}

function BusyLabel({ busy, idle, working }: { busy: boolean; idle: string; working: string }) {
  return busy ? (
    <>
      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
      {working}
    </>
  ) : (
    <>{idle}</>
  );
}

/** The forgotten-passphrase explanation shared by the unlock dialog and Settings. */
export function ForgotPassphraseNote() {
  const { t } = useTranslation();
  return <p className="text-sm text-muted-foreground">{t('vault.forgotBody')}</p>;
}

function UnlockForm({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const vault = useVault();
  const [usePassphrase, setUsePassphrase] = React.useState(!vault.deviceEnrolled);
  const [passphrase, setPassphrase] = React.useState('');
  const [keep, setKeep] = React.useState(vault.keepUnlocked);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<SettingsErrorCode | null>(null);
  const [showForgot, setShowForgot] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || passphrase.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await vault.unlock(passphrase, keep);
    } catch (err) {
      setError(toSettingsError(err, 'crypto_failed').code);
      setBusy(false);
    } finally {
      setPassphrase('');
    }
  };

  const fingerprint = async () => {
    setBusy(true);
    setError(null);
    try {
      await vault.unlockWithDevice(keep);
    } catch {
      setError('device_failed');
      setUsePassphrase(true);
      setBusy(false);
    }
  };

  if (!usePassphrase) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{t('vault.fingerprintTitle')}</DialogTitle>
          <DialogDescription>{t('vault.fingerprintBody')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col items-center gap-4 py-4">
          <Fingerprint className="h-14 w-14 text-primary" aria-hidden />
          <Button onClick={fingerprint} disabled={busy} className="w-full">
            <BusyLabel busy={busy} idle={t('vault.fingerprintButton')} working={t('vault.unlocking')} />
          </Button>
          <Button variant="link" onClick={() => setUsePassphrase(true)} disabled={busy}>
            {t('vault.usePassphrase')}
          </Button>
        </div>
      </>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <DialogHeader>
        <DialogTitle>{t('vault.unlockTitle')}</DialogTitle>
        <DialogDescription>{t('vault.unlockBody')}</DialogDescription>
      </DialogHeader>
      <ErrorNote code={error} />
      <SecretField
        id="vault-unlock-passphrase"
        label={t('vault.passphraseLabel')}
        value={passphrase}
        onChange={setPassphrase}
        autoComplete="off"
        autoFocus
      />
      <KeepUnlocked checked={keep} onChange={setKeep} />
      <div>
        <Button type="button" variant="link" className="h-auto p-0" onClick={() => setShowForgot((v) => !v)}>
          {t('vault.forgotLink')}
        </Button>
        {showForgot ? <ForgotPassphraseNote /> : null}
      </div>
      <DialogFooter className="gap-2 sm:gap-0">
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          {t('settings.cancel')}
        </Button>
        <Button type="submit" disabled={busy || passphrase.length === 0}>
          <BusyLabel busy={busy} idle={t('vault.unlockButton')} working={t('vault.unlocking')} />
        </Button>
      </DialogFooter>
    </form>
  );
}

function SetupForm({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const vault = useVault();
  const [passphrase, setPassphrase] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [loginPassword, setLoginPassword] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<SettingsErrorCode | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await vault.setup(passphrase, confirm, loginPassword, true);
    } catch (err) {
      setError(toSettingsError(err, 'save_failed').code);
      setBusy(false);
    } finally {
      // The login password is compared once and dropped, whatever the outcome.
      setLoginPassword('');
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <DialogHeader>
        <DialogTitle>{t('vault.setupTitle')}</DialogTitle>
        <DialogDescription>{t('vault.setupBody')}</DialogDescription>
      </DialogHeader>
      <ErrorNote code={error} />
      <SecretField
        id="vault-setup-passphrase"
        label={t('vault.passphraseLabel')}
        value={passphrase}
        onChange={setPassphrase}
        hint={t('vault.passphraseHint', { min: MIN_PASSPHRASE_CODE_POINTS })}
        autoComplete="off"
        autoFocus
      />
      <SecretField
        id="vault-setup-confirm"
        label={t('vault.confirmLabel')}
        value={confirm}
        onChange={setConfirm}
        autoComplete="off"
      />
      <SecretField
        id="vault-setup-login-password"
        label={t('vault.loginPasswordLabel')}
        value={loginPassword}
        onChange={setLoginPassword}
        hint={t('vault.loginPasswordHint')}
        autoComplete="off"
      />
      <Alert>
        <KeyRound className="h-4 w-4" />
        <AlertDescription>{t('vault.setupWarning')}</AlertDescription>
      </Alert>
      <DialogFooter className="gap-2 sm:gap-0">
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          {t('settings.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          <BusyLabel busy={busy} idle={t('vault.setupButton')} working={t('vault.creating')} />
        </Button>
      </DialogFooter>
    </form>
  );
}

/** The unlock or first-time setup dialog that requestUnlock() opens. */
export function VaultPromptDialog({ mode, onClose }: { mode: 'unlock' | 'setup' | null; onClose: () => void }) {
  return (
    <Dialog open={mode !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        {mode === 'unlock' ? <UnlockForm onClose={onClose} /> : null}
        {mode === 'setup' ? <SetupForm onClose={onClose} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ChangePassphraseForm({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const vault = useVault();
  const [current, setCurrent] = React.useState('');
  const [next, setNext] = React.useState('');
  const [confirm, setConfirm] = React.useState('');
  const [loginPassword, setLoginPassword] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<SettingsErrorCode | null>(null);
  const [done, setDone] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await vault.changePassphrase(current, next, confirm, loginPassword);
      setDone(true);
      setCurrent('');
      setNext('');
      setConfirm('');
    } catch (err) {
      setError(toSettingsError(err, 'save_failed').code);
    } finally {
      setLoginPassword('');
      setBusy(false);
    }
  };

  if (done) {
    return (
      <>
        <DialogHeader>
          <DialogTitle>{t('vault.changeTitle')}</DialogTitle>
          <DialogDescription>{t('vault.changeDone')}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button onClick={onClose}>{t('settings.done')}</Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <DialogHeader>
        <DialogTitle>{t('vault.changeTitle')}</DialogTitle>
        <DialogDescription>{t('vault.changeBody')}</DialogDescription>
      </DialogHeader>
      <ErrorNote code={error} />
      <SecretField
        id="vault-change-current"
        label={t('vault.currentPassphraseLabel')}
        value={current}
        onChange={setCurrent}
        autoComplete="off"
        autoFocus
      />
      <SecretField
        id="vault-change-new"
        label={t('vault.newPassphraseLabel')}
        value={next}
        onChange={setNext}
        hint={t('vault.passphraseHint', { min: MIN_PASSPHRASE_CODE_POINTS })}
        autoComplete="off"
      />
      <SecretField
        id="vault-change-confirm"
        label={t('vault.confirmLabel')}
        value={confirm}
        onChange={setConfirm}
        autoComplete="off"
      />
      <SecretField
        id="vault-change-login-password"
        label={t('vault.loginPasswordLabel')}
        value={loginPassword}
        onChange={setLoginPassword}
        hint={t('vault.loginPasswordHint')}
        autoComplete="off"
      />
      <DialogFooter className="gap-2 sm:gap-0">
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          {t('settings.cancel')}
        </Button>
        <Button type="submit" disabled={busy}>
          <BusyLabel busy={busy} idle={t('vault.changeButton')} working={t('vault.saving')} />
        </Button>
      </DialogFooter>
    </form>
  );
}

export function ChangePassphraseDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
        {open ? <ChangePassphraseForm onClose={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ResetForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const vault = useVault();
  const [word, setWord] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<SettingsErrorCode | null>(null);
  const armed = word.trim().toLowerCase() === RESET_CONFIRM_WORD;

  const run = async () => {
    if (!armed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await vault.resetVault();
      onDone();
      onClose();
    } catch (err) {
      setError(toSettingsError(err, 'reset_failed').code);
      setBusy(false);
    }
  };

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{t('vault.resetTitle')}</AlertDialogTitle>
        <AlertDialogDescription asChild>
          <div className="space-y-2 text-sm text-muted-foreground">
            <p>{t('vault.resetGoes')}</p>
            <p>{t('vault.resetStays')}</p>
          </div>
        </AlertDialogDescription>
      </AlertDialogHeader>
      <ErrorNote code={error} />
      <div className="space-y-2">
        <Label htmlFor="vault-reset-word">{t('vault.resetTypeLabel', { word: RESET_CONFIRM_WORD })}</Label>
        <Input
          id="vault-reset-word"
          value={word}
          onChange={(e) => setWord(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
        />
      </div>
      <AlertDialogFooter className="gap-2 sm:gap-0">
        <AlertDialogCancel disabled={busy}>{t('settings.cancel')}</AlertDialogCancel>
        <Button variant="destructive" onClick={run} disabled={!armed || busy}>
          <BusyLabel busy={busy} idle={t('vault.resetButton')} working={t('vault.resetting')} />
        </Button>
      </AlertDialogFooter>
    </>
  );
}

export function ResetVaultDialog({
  open,
  onOpenChange,
  onDone,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onDone: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="max-w-md">
        {open ? <ResetForm onClose={() => onOpenChange(false)} onDone={onDone} /> : null}
      </AlertDialogContent>
    </AlertDialog>
  );
}
