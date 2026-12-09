"use client";

import * as React from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldCheck } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { TIMEOUT_CHOICES_MS } from '@/lib/app-lock/settings';
import { useAppLock, type LockChange } from './app-lock-context';

function timeoutLabel(t: (k: string, o?: Record<string, unknown>) => string, ms: number): string {
  return ms === 0 ? t('appLock.timeoutImmediately') : t('appLock.timeoutMinutes', { count: ms / 60_000 });
}

/** The note under the switch after a change that did not go through. */
function changeNoteKey(r: LockChange): string | null {
  switch (r) {
    case 'ok':
    case 'CANCELLED':
    case 'BUSY':
    case 'PASSWORD_NEEDED':
      return null;
    case 'LOCKOUT':
      return 'appLock.lockout';
    case 'NO_SCREEN_LOCK':
    case 'UNAVAILABLE':
      return 'appLock.noScreenLock';
    case 'SAVE_FAILED':
      return 'appLock.saveFailed';
    default:
      return 'appLock.error';
  }
}

function Row({ id, label, help, children }: { id: string; label: string; help: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-t pt-3">
      <div className="space-y-0.5">
        <Label htmlFor={id} className="text-sm font-semibold">
          {label}
        </Label>
        <div id={`${id}-help`} className="text-xs leading-snug text-muted-foreground">
          {help}
        </div>
      </div>
      {children}
    </div>
  );
}

/**
 * Settings, "App lock" (app-lock-mockups.html, Option 2): the phone's screen lock in the Android
 * app, or this browser's platform authenticator ("Also lock in desktop browsers", off by default),
 * and how long the app may be away before it locks. Turning either switch on or off asks for the
 * prompt first; nothing changes unless it succeeds.
 */
export function AppLockCard() {
  const { t } = useTranslation();
  const lock = useAppLock();
  const [working, setWorking] = React.useState(false);
  const [noteKey, setNoteKey] = React.useState<string | null>(null);
  if (!lock) return null;
  const { native, settings, active, availability } = lock;
  const unavailable = availability !== null && !availability.available;
  const noScreenLock = availability !== null && !availability.available && availability.reason === 'NO_SCREEN_LOCK';

  const toggle = async (on: boolean) => {
    setWorking(true);
    setNoteKey(null);
    try {
      setNoteKey(changeNoteKey(await lock.setLockOn(on)));
    } finally {
      setWorking(false);
    }
  };

  const switchId = native ? 'app-lock-enable' : 'app-lock-desktop';
  // Turning it on needs a platform that can prompt; turning it off is always offered.
  const switchDisabled = working || availability === null || (!active && unavailable);
  const help = native ? (
    <>
      <p>{t('appLock.enableHelp')}</p>
      <p>{t('appLock.recentsHelp')}</p>
      {!active && noScreenLock ? <p className="text-foreground">{t('appLock.noScreenLock')}</p> : null}
      {!active && unavailable && !noScreenLock ? <p className="text-foreground">{t('appLock.unsupported')}</p> : null}
    </>
  ) : (
    <>
      <p>{t('appLock.desktopHelp')}</p>
      {!active && unavailable ? <p className="text-foreground">{t('appLock.desktopUnavailable')}</p> : null}
    </>
  );

  return (
    <Card data-testid="app-lock-card">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-lg">
          <ShieldCheck className="h-5 w-5 text-primary" aria-hidden />
          {t('appLock.title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <Row id={switchId} label={native ? t('appLock.enable') : t('appLock.desktop')} help={help}>
          <Switch
            id={switchId}
            aria-describedby={`${switchId}-help`}
            checked={active}
            disabled={switchDisabled}
            onCheckedChange={(on) => void toggle(on)}
          />
        </Row>
        <Row id="app-lock-timeout" label={t('appLock.timeout')} help={<p>{t('appLock.timeoutHelp')}</p>}>
          <Select
            value={String(settings.timeoutMs)}
            disabled={!active || working}
            onValueChange={(v) => {
              setNoteKey(lock.setTimeoutMs(Number(v)) ? null : 'appLock.saveFailed');
            }}
          >
            <SelectTrigger id="app-lock-timeout" className="h-9 w-auto min-w-[8.5rem] gap-2" aria-describedby="app-lock-timeout-help">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TIMEOUT_CHOICES_MS.map((ms) => (
                <SelectItem key={ms} value={String(ms)}>
                  {timeoutLabel(t, ms)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Row>
        {noteKey ? (
          <p role="alert" className="text-sm text-destructive">
            {t(noteKey)}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
