"use client";

import * as React from 'react';
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, KeyRound, Lock, Pencil, PlusCircle, RefreshCw, Trash2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { BankLogo } from '@/components/bank-logo';
import { VaultCard } from '@/components/vault/vault-card';
import { AppLockCard } from '@/components/app-lock/app-lock-card';
import { useVault } from '@/components/vault/vault-context';
import { ErrorNote } from '@/components/vault/vault-dialogs';
import { toSettingsError, type SettingsErrorCode } from '@/lib/settings/errors';
import type { LoginMode } from '@/lib/db/bank-refresh-types';
import { LoginDialog, PasswordDialog } from './login-dialogs';
import { LoginModeControl } from './login-mode-control';
import { maskUsername, useBankLogins, type LoginDraft, type LoginWithAccounts } from './use-bank-logins';

function loginLabel(item: LoginWithAccounts): string {
  return `${item.login.bank} \u00b7 ${item.login.holderName}`;
}

function LoginCard({
  item,
  username,
  unlocked,
  onEdit,
  onPassword,
  onDelete,
  onLoginMode,
}: {
  item: LoginWithAccounts;
  username: string | undefined;
  unlocked: boolean;
  onEdit: () => void;
  onPassword: () => void;
  onDelete: () => void;
  onLoginMode: (mode: LoginMode) => Promise<void>;
}) {
  const { t } = useTranslation();
  const { login, accounts } = item;
  const usernameLine = unlocked && username !== undefined
    ? t('settings.usernameMasked', { masked: maskUsername(username) })
    : unlocked
      ? t('settings.usernameSaved')
      : t('settings.usernameLocked');
  return (
    <Card data-testid={`login-card-${login.id}`}>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
          <div className="flex min-w-0 flex-1 gap-3">
            <BankLogo bankName={login.bank} />
            <div className="min-w-0 space-y-1">
              <p className="font-semibold leading-tight">
                {login.bank} <span className="text-muted-foreground">{login.holderName}</span>
              </p>
              <p className="text-sm text-muted-foreground">
                {usernameLine} {'\u00b7'} {t('settings.passwordSaved')}
              </p>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {accounts.length === 0 ? (
                  <span className="text-sm text-muted-foreground">{t('settings.noAccountsYet')}</span>
                ) : (
                  accounts.map((a) => (
                    <Badge key={a.id} variant="secondary" className="font-normal">
                      {t(`settings.kind.${a.kind}`)} {'\u2022\u2022\u2022\u2022'}
                      {a.accountLast4}
                      {a.hasFds ? ` \u00b7 ${t('settings.fds')}` : ''}
                    </Badge>
                  ))
                )}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 sm:flex-col sm:items-stretch">
            <Button size="sm" onClick={onPassword}>
              <KeyRound className="mr-2 h-4 w-4" />
              {t('settings.changePassword')}
            </Button>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" className="flex-1" onClick={onEdit}>
                <Pencil className="mr-2 h-4 w-4" />
                {t('settings.edit')}
              </Button>
              <Button
                size="icon"
                variant="outline"
                className="h-9 w-9 text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={onDelete}
                aria-label={t('settings.deleteNamed', { login: loginLabel(item) })}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </div>
        <LoginModeControl item={item} onChange={onLoginMode} />
      </CardContent>
    </Card>
  );
}

type Dialog =
  | { kind: 'add' }
  | { kind: 'edit'; item: LoginWithAccounts }
  | { kind: 'password'; item: LoginWithAccounts }
  | { kind: 'delete'; item: LoginWithAccounts }
  | null;

/** The Settings screen (Option 1 of the refresh design): login Cards, the app lock card and the vault card. */
export function SettingsView() {
  const { t } = useTranslation();
  const vault = useVault();
  const logins = useBankLogins();
  const [dialog, setDialog] = React.useState<Dialog>(null);
  const [deleteBusy, setDeleteBusy] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<SettingsErrorCode | null>(null);
  const unlocked = vault.status === 'unlocked';

  // When the vault locks (by hand, auto-lock or the tab going hidden), close
  // any dialog that may show a decrypted username or hold a typed secret.
  // Closing resets the form, which drops those values from state and the DOM.
  const wasUnlocked = React.useRef(unlocked);
  React.useEffect(() => {
    if (wasUnlocked.current && !unlocked) {
      setDialog((d) => (d && d.kind !== 'delete' ? null : d));
    }
    wasUnlocked.current = unlocked;
  }, [unlocked]);

  // Edit needs the username, so unlock first; the dialog then opens prefilled.
  const openEdit = async (item: LoginWithAccounts) => {
    try {
      await vault.requestUnlock();
    } catch {
      return;
    }
    setDialog({ kind: 'edit', item });
  };

  const editInitial = React.useMemo(() => {
    if (dialog?.kind !== 'edit') return undefined;
    const { login, accounts } = dialog.item;
    return {
      bank: login.bank,
      holderName: login.holderName,
      username: logins.usernames[login.id] ?? '',
      accounts: accounts.map((a) => ({ id: a.id, kind: a.kind, accountLast4: a.accountLast4, hasFds: a.hasFds })),
    };
  }, [dialog, logins.usernames]);

  const confirmDelete = async () => {
    if (dialog?.kind !== 'delete') return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await logins.removeLogin(dialog.item.login.id);
      setDialog(null);
    } catch (e) {
      setDeleteError(toSettingsError(e, 'delete_failed').code);
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen w-full flex-col bg-background">
      <header className="sticky top-0 z-10 flex h-16 items-center gap-3 border-b bg-background/80 px-4 backdrop-blur-sm md:px-6">
        <Button asChild variant="ghost" size="icon" aria-label={t('settings.back')}>
          <Link href="/">
            <ArrowLeft className="h-5 w-5" />
          </Link>
        </Button>
        <h1 className="text-xl font-semibold text-foreground">{t('settings.title')}</h1>
        {unlocked ? (
          <Button variant="outline" size="sm" className="ml-auto" onClick={vault.lock}>
            <Lock className="mr-2 h-4 w-4" />
            {t('vault.lockNow')}
          </Button>
        ) : null}
      </header>
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 p-4 md:gap-6 md:p-8">
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
            <div className="space-y-1">
              <CardTitle className="text-lg">{t('settings.loginsTitle')}</CardTitle>
              <CardDescription>{t('settings.loginsBody')}</CardDescription>
            </div>
            <Button onClick={() => setDialog({ kind: 'add' })} disabled={vault.status === 'loading' || vault.status === 'error'}>
              <PlusCircle className="mr-2 h-4 w-4" />
              {t('settings.addLogin')}
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {vault.status === 'locked' ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed p-3 text-sm text-muted-foreground">
                <span>{t('settings.lockedNote')}</span>
                <Button size="sm" variant="outline" onClick={vault.openPrompt}>
                  {t('vault.unlockButton')}
                </Button>
              </div>
            ) : null}
            {logins.loadError ? (
              <div className="space-y-2">
                <ErrorNote code="load_failed" />
                <Button size="sm" variant="outline" onClick={() => void logins.reload()}>
                  <RefreshCw className="mr-2 h-4 w-4" />
                  {t('settings.retry')}
                </Button>
              </div>
            ) : logins.items === null ? (
              <div className="space-y-3">
                <Skeleton className="h-24 w-full" />
                <Skeleton className="h-24 w-full" />
              </div>
            ) : logins.items.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">{t('settings.empty')}</p>
            ) : (
              logins.items.map((item) => (
                <LoginCard
                  key={item.login.id}
                  item={item}
                  username={logins.usernames[item.login.id]}
                  unlocked={unlocked}
                  onEdit={() => void openEdit(item)}
                  onPassword={() => setDialog({ kind: 'password', item })}
                  onDelete={() => {
                    setDeleteError(null);
                    setDialog({ kind: 'delete', item });
                  }}
                  onLoginMode={(mode) => logins.setLoginMode(item.login.id, mode)}
                />
              ))
            )}
          </CardContent>
        </Card>
        <AppLockCard />
        <VaultCard />
      </main>

      <LoginDialog
        open={dialog?.kind === 'add'}
        onOpenChange={(o) => (o ? undefined : setDialog(null))}
        onSubmit={(draft: LoginDraft) => logins.addLogin(draft)}
      />
      <LoginDialog
        open={dialog?.kind === 'edit'}
        onOpenChange={(o) => (o ? undefined : setDialog(null))}
        initial={editInitial}
        usernameUnknown={dialog?.kind === 'edit' && logins.usernames[dialog.item.login.id] === undefined}
        onSubmit={(draft: LoginDraft) =>
          dialog?.kind === 'edit' ? logins.editLogin(dialog.item.login.id, draft, dialog.item) : Promise.resolve()
        }
      />
      <PasswordDialog
        open={dialog?.kind === 'password'}
        onOpenChange={(o) => (o ? undefined : setDialog(null))}
        label={dialog?.kind === 'password' ? loginLabel(dialog.item) : ''}
        onSubmit={(pw) => (dialog?.kind === 'password' ? logins.changePassword(dialog.item.login.id, pw) : Promise.resolve())}
      />
      <AlertDialog open={dialog?.kind === 'delete'} onOpenChange={(o) => (o || deleteBusy ? undefined : setDialog(null))}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('settings.deleteTitle', { login: dialog?.kind === 'delete' ? loginLabel(dialog.item) : '' })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('settings.deleteBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <ErrorNote code={deleteError} />
          <AlertDialogFooter className="gap-2 sm:gap-0">
            <AlertDialogCancel disabled={deleteBusy}>{t('settings.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={deleteBusy}
              onClick={(e) => {
                e.preventDefault();
                void confirmDelete();
              }}
            >
              {t('settings.deleteConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
