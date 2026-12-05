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
  LOGIN_MODES_BY_BANK,
  lowerMode,
  offeredMode,
  type LoginPolicySource,
  type LoginPolicyView,
} from '@/lib/settings/login-mode';
import type { LoginWithAccounts } from './use-bank-logins';

/**
 * Where Settings reads the refresh engine's per-login cap. Null (the default)
 * until the refresh store is on this branch; see lib/settings/login-mode.ts.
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
  const offered = LOGIN_MODES_BY_BANK[login.bank];
  const stored = offeredMode(login.bank, login.loginMode);

  const [policy, setPolicy] = React.useState<LoginPolicyView | null>(null);
  const [blockedUntil, setBlockedUntil] = React.useState<number | null>(null);
  const [pending, setPending] = React.useState<LoginMode | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<SettingsErrorCode | null>(null);

  const readPolicy = React.useCallback(async () => {
    if (!policySource) return;
    try {
      setPolicy(await policySource.get(login.id));
    } catch {
      setPolicy(null);
    }
  }, [policySource, login.id]);
  React.useEffect(() => {
    void readPolicy();
  }, [readPolicy]);

  const cap = policy?.modeCap ?? null;
  // A cap only matters when it is below what the bank allows here.
  const capped = cap !== null && rank(cap) < rank(offered[offered.length - 1]);
  const selected = pending ?? (capped ? lowerMode(stored, cap) : stored);

  const choose = async (value: string) => {
    const mode = value as LoginMode;
    if (busy || mode === stored || !offered.includes(mode)) return;
    if (capped && rank(mode) > rank(cap)) return;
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
  const until = blockedUntil ?? (policy?.raiseBlockedUntil != null && policy.raiseBlockedUntil > Date.now() ? policy.raiseBlockedUntil : null);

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
          const disabled = busy || (capped && rank(mode) > rank(cap as LoginMode));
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
      {capped ? (
        <Alert>
          <ShieldAlert className="h-4 w-4" />
          <AlertDescription className="space-y-2">
            <p>
              {policy?.lastSecurityPromptAt != null
                ? t('settings.loginMode.lowered', { date: formatDate(policy.lastSecurityPromptAt, i18n.language) })
                : t('settings.loginMode.loweredNoDate')}
            </p>
            {until !== null ? (
              <p className="text-muted-foreground">
                {t('settings.loginMode.coolOff', { date: formatDate(until, i18n.language) })}
              </p>
            ) : (
              <Button size="sm" variant="outline" onClick={() => void raise()} disabled={busy}>
                {t('settings.loginMode.raise')}
              </Button>
            )}
          </AlertDescription>
        </Alert>
      ) : null}
      <ErrorNote code={error} />
    </div>
  );
}
