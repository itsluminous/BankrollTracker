"use client";

import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldAlert } from 'lucide-react';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ErrorNote } from '@/components/vault/vault-dialogs';
import { cn } from '@/lib/utils';
import type { LoginMode } from '@/lib/db/bank-refresh-types';
import { toSettingsError, type SettingsErrorCode } from '@/lib/settings/errors';
import {
  LOGIN_MODE_ORDER,
  lowerMode,
  offeredModes,
  type LoginPolicySource,
  type LoginPolicyView,
} from '@/lib/settings/login-mode';
import type { LoginWithAccounts } from './use-bank-logins';

/**
 * Where Settings reads the refresh engine's per-login cap. The app provides
 * it with RefreshPolicyProvider (components/refresh-policy-provider.tsx);
 * with no provider (null) Settings shows no cap.
 */
export const LoginPolicyContext = React.createContext<LoginPolicySource | null>(null);

function formatDate(ms: number, language: string): string {
  try {
    return new Intl.DateTimeFormat(language || 'en', { dateStyle: 'medium' }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

const rank = (m: LoginMode) => LOGIN_MODE_ORDER.indexOf(m);

export interface LoginModeControlProps {
  item: LoginWithAccounts;
  onChange: (mode: LoginMode) => Promise<void>;
}

/** Radio rows for how the refresh logs in to this bank login. Needs no vault: the mode is not a secret. */
export function LoginModeControl({ item, onChange }: LoginModeControlProps) {
  const { t, i18n } = useTranslation();
  const policySource = React.useContext(LoginPolicyContext);
  const { login } = item;
  const offered = offeredModes(login.bank);
  const top = offered[offered.length - 1];
  // A saved mode this bank does not allow (a stale or hand-edited row) is shown as
  // such, not clamped into a radio that looks right but cannot be saved.
  const stored: LoginMode | null = offered.includes(login.loginMode) ? login.loginMode : null;

  const [policy, setPolicy] = React.useState<LoginPolicyView | null>(null);
  const [policyUnknown, setPolicyUnknown] = React.useState(false);
  const [blockedUntil, setBlockedUntil] = React.useState<number | null>(null);
  const [pending, setPending] = React.useState<LoginMode | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<SettingsErrorCode | null>(null);
  const policyGen = React.useRef(0);

  const readPolicy = React.useCallback(async () => {
    if (!policySource) return;
    const gen = ++policyGen.current;
    try {
      const view = await policySource.get(login.id);
      if (gen !== policyGen.current) return;
      setPolicy(view);
      setPolicyUnknown(false);
    } catch {
      // Keep the last known cap; the engine still applies the real one.
      if (gen === policyGen.current) setPolicyUnknown(true);
    }
  }, [policySource, login.id]);
  React.useEffect(() => {
    void readPolicy();
  }, [readPolicy]);

  const cap = policy?.modeCap ?? null;
  // Options above the cap are blocked whenever the cap is below what the bank allows.
  const capApplies = cap !== null && rank(cap) < rank(top);
  // The notice only when the cap actually lowered the saved choice.
  const lowered = capApplies && stored !== null && rank(stored) > rank(cap);
  const selected = pending ?? (stored === null ? '' : capApplies ? lowerMode(stored, cap) : stored);

  const choose = async (value: string) => {
    const mode = value as LoginMode;
    if (busy || mode === login.loginMode || !offered.includes(mode)) return;
    if (capApplies && rank(mode) > rank(cap)) return;
    setBusy(true);
    setPending(mode);
    setError(null);
    try {
      await onChange(mode);
    } catch (e) {
      setError(toSettingsError(e, 'save_failed').code);
    } finally {
      setPending(null);
      setBusy(false);
    }
  };

  const raise = async () => {
    if (!policySource || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await policySource.raise(login.id);
      if (r.ok) {
        setBlockedUntil(null);
        await readPolicy();
      } else {
        setBlockedUntil(r.until);
      }
    } catch (e) {
      setError(toSettingsError(e, 'save_failed').code);
    } finally {
      setBusy(false);
    }
  };

  const baseId = `login-mode-${login.id}`;
  const now = Date.now();
  const futureBlocks = [blockedUntil, policy?.raiseBlockedUntil ?? null].filter((x): x is number => x !== null && x > now);
  const until = futureBlocks.length > 0 ? Math.max(...futureBlocks) : null;
  const label = (m: LoginMode) => t(`settings.loginMode.${m}`);

  return (
    <div className="space-y-2 border-t pt-3" data-testid={`login-mode-${login.id}`}>
      <p id={`${baseId}-title`} className="text-sm font-medium">
        {t('settings.loginMode.title')}
      </p>
      <RadioGroup
        value={selected}
        onValueChange={(v) => void choose(v)}
        aria-labelledby={`${baseId}-title`}
        className={cn('grid gap-2', offered.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}
      >
        {offered.map((mode) => {
          const id = `${baseId}-${mode}`;
          const isSel = selected === mode;
          const disabled = busy || (capApplies && rank(mode) > rank(cap as LoginMode));
          return (
            <label
              key={mode}
              htmlFor={id}
              className={cn(
                'flex cursor-pointer items-start gap-2.5 rounded-md border p-2.5 text-sm transition-colors',
                isSel && 'border-primary bg-primary/10',
                disabled && !isSel && 'cursor-not-allowed opacity-50',
              )}
            >
              <RadioGroupItem
                id={id}
                value={mode}
                disabled={disabled}
                aria-label={t(`settings.loginMode.${mode}`)}
                aria-describedby={`${id}-body`}
                className="mt-0.5"
              />
              <span className="min-w-0">
                <span className="block font-medium leading-tight">{t(`settings.loginMode.${mode}`)}</span>
                <span id={`${id}-body`} className="mt-0.5 block text-xs text-muted-foreground">
                  {t(`settings.loginMode.${mode}Body`)}
                </span>
              </span>
            </label>
          );
        })}
      </RadioGroup>
      {login.bank === 'HDFC' ? (
        <p className="text-xs text-muted-foreground">{t('settings.loginMode.hdfcNote')}</p>
      ) : null}
      {stored === null ? (
        <p className="text-xs text-destructive">
          {t('settings.loginMode.unsupported', { mode: label(login.loginMode), bank: login.bank })}
        </p>
      ) : null}
      {capApplies ? (
        <Alert>
          <ShieldAlert className="h-4 w-4" />
          <AlertDescription className="space-y-2">
            <p>
              {policy?.lastSecurityPromptAt != null
                ? t(lowered ? 'settings.loginMode.lowered' : 'settings.loginMode.paused', {
                    date: formatDate(policy.lastSecurityPromptAt, i18n.language),
                  })
                : t(lowered ? 'settings.loginMode.loweredNoDate' : 'settings.loginMode.pausedNoDate')}
            </p>
            {lowered ? (
              <p className="text-muted-foreground">{t('settings.loginMode.savedChoice', { mode: label(stored as LoginMode) })}</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {lowered ? (
                <Button size="sm" variant="outline" onClick={() => void choose(cap as LoginMode)} disabled={busy}>
                  {t('settings.loginMode.keepCapped', { mode: label(cap as LoginMode) })}
                </Button>
              ) : null}
              {until === null ? (
                <Button size="sm" variant="outline" onClick={() => void raise()} disabled={busy}>
                  {t('settings.loginMode.raise')}
                </Button>
              ) : null}
            </div>
            {until !== null ? (
              <p className="text-muted-foreground">
                {t('settings.loginMode.coolOff', { date: formatDate(until, i18n.language) })}
              </p>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {policyUnknown ? <p className="text-xs text-muted-foreground">{t('settings.loginMode.policyUnknown')}</p> : null}
      <ErrorNote code={error} />
    </div>
  );
}
