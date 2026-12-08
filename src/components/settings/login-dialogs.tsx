"use client";

import * as React from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { useTranslation } from 'react-i18next';
import { Loader2, PlusCircle, Trash2 } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Separator } from '@/components/ui/separator';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import { SUPPORTED_BANKS } from '@/lib/settings/banks';
import { BankNameWithLogo } from '@/components/bank-logo';
import { toSettingsError, type SettingsErrorCode } from '@/lib/settings/errors';
import { ErrorNote, SecretField } from '@/components/vault/vault-dialogs';
import type { LoginDraft } from './use-bank-logins';

const MAX_SECRET_CHARS = 200;

function loginSchema(t: (k: string) => string, editing: boolean) {
  return z.object({
    bank: z.enum(['HDFC', 'PNB']),
    holderName: z.string().trim().min(1, t('settings.form.holderRequired')).max(200, t('settings.form.tooLong')),
    // In edit mode a blank username keeps the stored one, like the password.
    username: editing
      ? z.string().max(MAX_SECRET_CHARS, t('settings.form.tooLong'))
      : z.string().min(1, t('settings.form.usernameRequired')).max(MAX_SECRET_CHARS, t('settings.form.tooLong')),
    password: editing
      ? z.string().max(MAX_SECRET_CHARS, t('settings.form.tooLong'))
      : z.string().min(1, t('settings.form.passwordRequired')).max(MAX_SECRET_CHARS, t('settings.form.tooLong')),
    accounts: z
      .array(
        z.object({
          id: z.string().optional(),
          kind: z.enum(['savings', 'current']),
          accountLast4: z.string().regex(/^[0-9]{4}$/, t('settings.form.last4Invalid')),
          hasFds: z.boolean(),
        }),
      )
      .max(20),
  });
}

type FormValues = z.infer<ReturnType<typeof loginSchema>>;

const EMPTY: LoginDraft = { bank: 'PNB', holderName: '', username: '', password: '', accounts: [] };

export interface LoginDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Values to start from in edit mode; the password is always blank. */
  initial?: Omit<LoginDraft, 'password'>;
  /** True when the stored username could not be shown (vault locked or unreadable). */
  usernameUnknown?: boolean;
  onSubmit: (draft: LoginDraft) => Promise<void>;
}

/** Add or edit a bank login. Edit leaves the password blank: blank keeps the stored one. */
export function LoginDialog({ open, onOpenChange, initial, usernameUnknown, onSubmit }: LoginDialogProps) {
  const { t } = useTranslation();
  const editing = !!initial;
  const form = useForm<FormValues>({
    resolver: zodResolver(loginSchema(t, editing)),
    defaultValues: { ...EMPTY, ...initial, password: '' },
  });
  const accounts = useFieldArray({ control: form.control, name: 'accounts' });
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<SettingsErrorCode | null>(null);

  // Reset only when the dialog opens or closes, never while the user types.
  const initialRef = React.useRef(initial);
  initialRef.current = initial;
  React.useEffect(() => {
    if (open) {
      form.reset({ ...EMPTY, ...initialRef.current, password: '' });
      setError(null);
    } else {
      // Drop typed secrets from form state when the dialog closes.
      form.reset({ ...EMPTY });
    }
  }, [open, form]);

  // The stored username is decrypted after the dialog opens; fill it in then,
  // unless the user has already typed one.
  const initialUsername = initial?.username ?? '';
  React.useEffect(() => {
    if (open && initialUsername && !form.getFieldState('username').isDirty) {
      form.setValue('username', initialUsername);
    }
  }, [open, initialUsername, form]);

  // busy is state and lags a render; this ref stops a second Enter press from
  // starting a second save (and a second login with its own id).
  const inFlight = React.useRef(false);
  const submit = async (values: FormValues) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(values);
      onOpenChange(false);
    } catch (e) {
      const err = toSettingsError(e, 'save_failed');
      if (err.code !== 'cancelled') setError(err.code);
    } finally {
      form.setValue('password', '');
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => (busy ? undefined : onOpenChange(v))}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? t('settings.editTitle') : t('settings.addTitle')}</DialogTitle>
          <DialogDescription>{editing ? t('settings.editBody') : t('settings.addBody')}</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(submit)} className="space-y-4" noValidate>
            <ErrorNote code={error} />
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="bank"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('settings.form.bank')}</FormLabel>
                    <Select onValueChange={field.onChange} value={field.value}>
                      <FormControl>
                        <SelectTrigger aria-label={t('settings.form.bank')}>
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {SUPPORTED_BANKS.map((b) => (
                          <SelectItem key={b} value={b}>
                            <BankNameWithLogo bankName={b} />
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="holderName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t('settings.form.holder')}</FormLabel>
                    <FormControl>
                      <Input {...field} autoComplete="off" />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
            <FormField
              control={form.control}
              name="username"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('settings.form.username')}</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder={usernameUnknown ? t('settings.form.usernameUnknown') : undefined}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('settings.form.password')}</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type="password"
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      placeholder={editing ? t('settings.form.passwordKeep') : undefined}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <Separator />
            <div className="space-y-3">
              <p className="text-sm font-medium">{t('settings.form.accounts')}</p>
              {accounts.fields.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('settings.form.noAccounts')}</p>
              ) : null}
              {accounts.fields.map((f, i) => (
                <div key={f.id} className="flex flex-wrap items-start gap-2 rounded-md border p-2">
                  <FormField
                    control={form.control}
                    name={`accounts.${i}.accountLast4`}
                    render={({ field }) => (
                      <FormItem className="w-28">
                        <FormLabel className="sr-only">{t('settings.form.last4')}</FormLabel>
                        <FormControl>
                          <Input
                            {...field}
                            inputMode="numeric"
                            maxLength={4}
                            autoComplete="off"
                            placeholder={t('settings.form.last4')}
                            aria-label={t('settings.form.last4')}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name={`accounts.${i}.kind`}
                    render={({ field }) => (
                      <FormItem className="w-32">
                        <Select onValueChange={field.onChange} value={field.value}>
                          <FormControl>
                            <SelectTrigger aria-label={t('settings.form.kind')}>
                              <SelectValue />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="savings">{t('settings.kind.savings')}</SelectItem>
                            <SelectItem value="current">{t('settings.kind.current')}</SelectItem>
                          </SelectContent>
                        </Select>
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name={`accounts.${i}.hasFds`}
                    render={({ field }) => (
                      <FormItem className="flex h-10 items-center gap-2 space-y-0">
                        <FormControl>
                          <Switch checked={field.value} onCheckedChange={field.onChange} aria-label={t('settings.form.fds')} />
                        </FormControl>
                        <FormLabel className="font-normal">{t('settings.form.fds')}</FormLabel>
                      </FormItem>
                    )}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="ml-auto text-destructive hover:bg-destructive/10 hover:text-destructive"
                    onClick={() => accounts.remove(i)}
                    aria-label={t('settings.form.removeAccount')}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => accounts.append({ kind: 'savings', accountLast4: '', hasFds: false })}
                disabled={accounts.fields.length >= 20}
              >
                <PlusCircle className="mr-2 h-4 w-4" />
                {t('settings.form.addAccount')}
              </Button>
            </div>
            <DialogFooter className="gap-2 sm:gap-0">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
                {t('settings.cancel')}
              </Button>
              <Button type="submit" disabled={busy}>
                {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                {t('settings.save')}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

export interface PasswordDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** e.g. "PNB · User3"; never a username. */
  label: string;
  onSubmit: (password: string) => Promise<void>;
}

/** One field: replace the stored bank password after the bank asked for a new one. */
export function PasswordDialog({ open, onOpenChange, label, onSubmit }: PasswordDialogProps) {
  const { t } = useTranslation();
  const [password, setPassword] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<SettingsErrorCode | null>(null);

  React.useEffect(() => {
    setPassword('');
    setError(null);
  }, [open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || password.length === 0 || password.length > MAX_SECRET_CHARS) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(password);
      onOpenChange(false);
    } catch (err) {
      const code = toSettingsError(err, 'save_failed').code;
      if (code !== 'cancelled') setError(code);
    } finally {
      setPassword('');
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => (busy ? undefined : onOpenChange(v))}>
      <DialogContent className="max-w-md">
        <form onSubmit={submit} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{t('settings.passwordTitle', { login: label })}</DialogTitle>
            <DialogDescription>{t('settings.passwordBody')}</DialogDescription>
          </DialogHeader>
          <ErrorNote code={error} />
          <SecretField
            id="settings-new-bank-password"
            label={t('settings.form.newPassword')}
            value={password}
            onChange={setPassword}
            autoComplete="off"
            autoFocus
          />
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              {t('settings.cancel')}
            </Button>
            <Button type="submit" disabled={busy || password.length === 0}>
              {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              {t('settings.passwordSave')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

