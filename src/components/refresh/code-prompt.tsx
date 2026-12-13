'use client';

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { MessageSquareText, Timer } from 'lucide-react';
import type { CapturedImage, Clock } from '@/lib/refresh';
import type { SmsAutofill } from '@/lib/refresh-ui/deps';
import type { PromptView } from '@/lib/refresh-ui/view-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { isAppCovered, subscribeAppCovered } from '@/lib/app-lock/lock-cover';

export const WINDOW_MS = 5 * 60 * 1000;

function isVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden';
}

function subscribeVisibility(fn: () => void): () => void {
  document.addEventListener('visibilitychange', fn);
  return () => document.removeEventListener('visibilitychange', fn);
}

export function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * Time left until `deadline`, ticking once a second on the injected clock.
 * Display only: the engine decides when the step times out.
 */
export function useRemaining(deadline: number, clock: Clock): number {
  const [now, setNow] = useState(() => clock.now());
  useEffect(() => {
    const ac = new AbortController();
    let live = true;
    const tick = () => {
      if (!live) return;
      setNow(clock.now());
      if (clock.now() >= deadline) return;
      clock.sleep(1000, ac.signal).then(tick, () => undefined);
    };
    tick();
    return () => {
      live = false;
      ac.abort();
    };
  }, [deadline, clock]);
  return Math.max(0, deadline - now);
}

export function Countdown({ deadline, clock, compact = false }: { deadline: number; clock: Clock; compact?: boolean }) {
  const { t } = useTranslation();
  const left = useRemaining(deadline, clock);
  return (
    <div className="space-y-1" data-testid="countdown">
      <div className={compact ? 'flex items-center gap-2 text-xs font-medium' : 'flex items-center gap-2 text-sm font-medium'} role="timer" aria-live="off">
        <Timer className="h-4 w-4 text-primary" aria-hidden />
        <span>{t('refresh.prompt.timeLeft', { time: formatRemaining(left) })}</span>
      </div>
      {!compact && <Progress value={(left / WINDOW_MS) * 100} className="h-1.5" aria-hidden />}
    </div>
  );
}

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg']);
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
/** About 512 KB of image; a CAPTCHA crop is a few KB. */
const MAX_BASE64 = 700_000;

/** A data: URI for a captured CAPTCHA crop, or null when it is not a small PNG or JPEG. */
export function captchaSrc(image: CapturedImage | undefined): string | null {
  if (!image || !IMAGE_MIMES.has(image.mime)) return null;
  if (typeof image.base64 !== 'string' || image.base64.length > MAX_BASE64 || !BASE64_RE.test(image.base64)) return null;
  return `data:${image.mime};base64,${image.base64}`;
}

const OTP_RE = /^\d{4,8}$/;
const CAPTCHA_RE = /^[A-Za-z0-9]{3,12}$/;

export interface CodePromptProps {
  prompt: PromptView;
  bankLabel: string;
  clock: Clock;
  onSubmit: (stepId: string, value: string) => boolean;
  onSkip: (stepId: string) => void;
  smsAutofill?: SmsAutofill;
  /**
   * Opens the soft keyboard on the field this prompt has just focused (the Android app: a WebView
   * shows no keyboard for a focus that no tap made). Absent in a browser, which needs none.
   */
  showKeyboard?: (opts?: { takeFocus?: boolean }) => void;
  /** In the Refresh screen's top bar, above the keyboard: the same prompt, packed tighter. */
  compact?: boolean;
  /**
   * Which ask the field was last focused for, kept by the screen that shows the prompt: the
   * prompt unmounts when the bank page moves on (the person asked it for a new code there), and
   * the ask that follows must not take the focus again. Kept locally when absent.
   */
  focusMemory?: { current: FocusMemory };
}

/**
 * The ask (step, kind, attempt) the field was last focused for; whether it was answered here
 * since; and whether the focus was lost to a cover or the background (not moved by the person).
 */
export interface FocusMemory {
  key: string | null;
  answeredInApp: boolean;
  returning: boolean;
}

/** A fresh FocusMemory for a screen that shows CodePrompts one after another. */
export function newFocusMemory(): FocusMemory {
  return { key: null, answeredInApp: false, returning: false };
}

/**
 * The in-app OTP or CAPTCHA prompt. The typed value lives only in this
 * component's state: it is handed to the engine on Submit and cleared, and it
 * is dropped when the prompt closes. Enter never submits (an accidental Enter
 * submitted early in the old script); only the Submit button does, once per
 * prompt, and only for a complete code. The field takes the focus, and on the
 * phone the keyboard, as each prompt opens.
 */
export function CodePrompt({ prompt, bankLabel, clock, onSubmit, onSkip, smsAutofill, showKeyboard, compact = false, focusMemory }: CodePromptProps) {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [sms, setSms] = useState<'waiting' | 'filled' | 'none'>(smsAutofill ? 'waiting' : 'none');
  const sentRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // Each ask (step, kind, attempt) takes the focus once, never again after the person moved it
  // elsewhere. A new prompt for the same ask comes from the bank page (the person asked it for a
  // new code there) or from a repeated in-app answer; only the latter takes the focus, so typing
  // on the bank page is never split across two fields.
  const ownMemory = useRef<FocusMemory>(newFocusMemory());
  const mem = focusMemory ?? ownMemory;
  const covered = useSyncExternalStore(subscribeAppCovered, isAppCovered, () => false);
  const visible = useSyncExternalStore(subscribeVisibility, isVisible, () => true);
  const isOtp = prompt.kind === 'otp';
  const pattern = isOtp ? OTP_RE : CAPTCHA_RE;
  const complete = pattern.test(value.trim());
  const left = useRemaining(prompt.deadline, clock);
  const expired = left <= 0;

  // Each needs_user event gives a new prompt object (a new step, a new try, or
  // the engine asking again after refusing a repeated answer): start empty.
  // On unmount the state, and the value with it, is dropped.
  useEffect(() => {
    setValue('');
    setSubmitting(false);
    sentRef.current = false;
    setSms((cur) => (cur === 'filled' ? 'waiting' : cur));
  }, [prompt]);

  // A cover (the app lock) that comes up, or the app going to the background, while the field
  // holds the focus takes it (and the keyboard) away without the person moving it: the field takes
  // it again, and asks for the keyboard again, once the app is in view. That ask does not take the
  // input focus from the bank page: the field may still be the page's focused element after the
  // person tapped a bank field, and only the native side knows which one has the focus.
  useEffect(() => {
    const lost = () => {
      if ((isAppCovered() || !isVisible()) && inputRef.current && document.activeElement === inputRef.current) {
        mem.current.key = null;
        mem.current.returning = true;
      }
    };
    const offCover = subscribeAppCovered(lost);
    const offVisibility = subscribeVisibility(lost);
    return () => {
      offCover();
      offVisibility();
    };
  }, [mem]);

  // The field takes the focus as each ask opens (a new step, a wrong OTP, a new CAPTCHA), so the
  // person types at once instead of tapping it first. Not while the app lock covers the app or the
  // app is in the background (the code would go into a field the person cannot see, and the
  // keyboard would not open), and not while the field is disabled: a prompt that replaces a
  // submitted one is focused on the render that enables it again. The cover is read live as well,
  // as it can come up in the commit that delivers the prompt. An attempt counts only once the
  // field has the focus. preventScroll: the field sits in the bar at the top of the Refresh screen.
  const disabled = submitting || expired;
  useEffect(() => {
    if (covered || !visible || disabled || isAppCovered() || !isVisible()) return;
    const key = `${prompt.stepId}:${prompt.kind}:${prompt.attempt}`;
    const m = mem.current;
    if (m.key === key && !m.answeredInApp) return;
    const el = inputRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    if (document.activeElement !== el) return;
    const takeFocus = !m.returning;
    m.key = key;
    m.answeredInApp = false;
    m.returning = false;
    showKeyboard?.({ takeFocus });
  }, [prompt, covered, visible, disabled, showKeyboard, mem]);

  useEffect(() => {
    if (!isOtp || !smsAutofill) return;
    const ac = new AbortController();
    setSms('waiting');
    smsAutofill.listen(ac.signal).then(
      (code) => {
        if (ac.signal.aborted || !code) return;
        const digits = code.replace(/\D/g, '').slice(0, 8);
        if (!OTP_RE.test(digits)) return;
        // Filled, not sent: the user checks it and taps Submit, because a wrong OTP fails the step at once.
        setValue(digits);
        setSms('filled');
      },
      () => undefined,
    );
    return () => ac.abort();
  }, [isOtp, smsAutofill, prompt]);

  const submit = () => {
    if (sentRef.current || !complete || expired) return;
    sentRef.current = true;
    setSubmitting(true);
    const v = value.trim();
    if (onSubmit(prompt.stepId, v)) {
      mem.current.answeredInApp = true;
      setValue('');
    } else {
      // Not accepted (the prompt is no longer open): keep what was typed.
      sentRef.current = false;
      setSubmitting(false);
    }
  };

  const onFormSubmit = (e: FormEvent) => {
    // Blocks the implicit submit that Enter triggers in a form.
    e.preventDefault();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') e.preventDefault();
  };

  const onChange = (raw: string) => {
    const next = isOtp ? raw.replace(/\D/g, '').slice(0, 8) : raw.replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
    setValue(next);
  };

  const imgSrc = isOtp ? null : captchaSrc(prompt.image);
  const inputId = `code-${prompt.stepId}`;

  return (
    <form
      onSubmit={onFormSubmit}
      autoComplete="off"
      className={compact ? 'space-y-2 rounded-md border border-primary/40 bg-primary/5 p-2' : 'space-y-3 rounded-md border border-primary/40 bg-primary/5 p-3'}
      data-testid="code-prompt"
    >
      <p className="text-sm font-medium">
        {isOtp ? t('refresh.prompt.otpTitle', { bank: bankLabel }) : t('refresh.prompt.captchaTitle')}
      </p>
      <div className={compact ? 'flex flex-wrap items-center gap-x-3 gap-y-1' : 'space-y-3'}>
        <Countdown deadline={prompt.deadline} clock={clock} compact={compact} />
        {prompt.maxAttempts > 1 && (
          <p className="text-xs text-muted-foreground">{t('refresh.prompt.attempt', { attempt: prompt.attempt, max: prompt.maxAttempts })}</p>
        )}
      </div>
      {imgSrc && (
        // eslint-disable-next-line @next/next/no-img-element -- a data: URI of the bank's CAPTCHA crop; next/image adds nothing here
        <img src={imgSrc} alt={t('refresh.prompt.captchaAlt')} className={compact ? 'h-11 max-w-full rounded border bg-white object-contain p-1' : 'h-14 max-w-full rounded border bg-white object-contain p-1'} />
      )}
      {isOtp && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="sms-status">
          <MessageSquareText className="h-4 w-4" aria-hidden />
          {sms === 'waiting'
            ? t('refresh.prompt.autofillWaiting')
            : sms === 'filled'
              ? t('refresh.prompt.autofillFilled')
              : t('refresh.prompt.autofillUnavailable')}
        </p>
      )}
      <div className="space-y-1">
        <Label htmlFor={inputId}>{isOtp ? t('refresh.prompt.otpLabel') : t('refresh.prompt.captchaLabel')}</Label>
        <div className="flex gap-2">
          <Input
            ref={inputRef}
            id={inputId}
            name={isOtp ? 'one-time-code' : 'captcha'}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            autoComplete={isOtp ? 'one-time-code' : 'off'}
            inputMode={isOtp ? 'numeric' : 'text'}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="done"
            maxLength={isOtp ? 8 : 12}
            className="font-mono tracking-widest"
            disabled={disabled}
          />
          <Button type="button" onClick={submit} disabled={!complete || submitting || expired}>
            {isOtp ? t('refresh.prompt.submitOtp') : t('refresh.prompt.submit')}
          </Button>
        </div>
        <p className={compact ? 'sr-only' : 'text-xs text-muted-foreground'}>{t('refresh.prompt.enterHint')}</p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{isOtp ? t('refresh.prompt.otherPhone') : t('refresh.prompt.onPage')}</p>
        <Button type="button" variant="ghost" size="sm" onClick={() => onSkip(prompt.stepId)} disabled={submitting}>
          {t('refresh.prompt.skip')}
        </Button>
      </div>
    </form>
  );
}
