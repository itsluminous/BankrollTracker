"use client";

/**
 * DEV-ONLY PREVIEW. Routed only under `next dev` (see next.config.ts: the
 * `dev.tsx` page extension exists only in the development phase), so it is
 * never part of `next build` or a static export. It renders the real Settings
 * and vault screens against an in-memory fake Supabase client with synthetic
 * data, and makes no network call.
 *
 * Query: ?theme=dark|light (absent: the app's own theme wiring)  &state=list|locked|absent|setup|setup-error|unlock|unlock-error|
 *   add|edit|password|delete|change|reset|empty|modes|capped
 *   &page=bank-logins (default)|hub|app-lock|vault|refresh-logs  (which Settings page)
 *   &platform=android|web  (refresh logs: the phone's detailed logs or the web's step lists)
 *   &logs=sample|none  &dialog=open  (refresh logs: synthetic logs; open the first one's preview)
 * The app lock here is a static stand-in (on, 5 minutes) and changes nothing.
 */
import * as React from 'react';
import { useSearchParams } from 'next/navigation';
import { createVault, type UnlockedVault } from '@/lib/vault';
import { insertBankAccounts, insertBankLogin, saveVaultKey } from '@/lib/db/bank-refresh-repo';
import { FakeSupabase } from '@/lib/db/testing/fake-supabase';
import { VaultProvider, useVault } from '@/components/vault/vault-provider';
import { BankLoginsView } from '@/components/settings/bank-logins-view';
import { SettingsHub } from '@/components/settings/settings-hub';
import { AppLockView } from '@/components/settings/app-lock-view';
import { VaultView } from '@/components/settings/vault-view';
import { RefreshLogsView } from '@/components/settings/refresh-logs-view';
import { LogSharerContext, RefreshLogSourceContext } from '@/components/settings/refresh-log-source';
import { AppLockContext, type AppLockContextValue } from '@/components/app-lock/app-lock-context';
import { deviceLogSource, type RefreshLogSource } from '@/lib/diagnostics/source';
import { sampleStore } from '@/lib/diagnostics/testing/samples';
import type { LogSharer } from '@/lib/diagnostics/share';
import { LoginPolicyContext } from '@/components/settings/login-mode-control';
import type { LoginMode } from '@/lib/db/bank-refresh-types';
import type { LoginPolicySource, LoginPolicyView } from '@/lib/settings/login-mode';
import { applyPreviewTheme, previewTheme } from '@/lib/dev-preview/preview-theme';

const PREVIEW_USER = '00000000-0000-4000-8000-00000000d3a0';
const PREVIEW_PASSPHRASE = 'preview vault passphrase';
const PNB_PREVIEW_ID = '00000000-0000-4000-8000-0000000000a3';

/** Stored login modes per preview state (holder -> mode); default is user_types. */
const MODES: Record<string, Record<string, LoginMode>> = {
  modes: { User1: 'autofill', User3: 'auto' },
  capped: { User1: 'autofill', User3: 'auto' },
};

/** In-memory stand-in for the refresh engine's login policy, for the capped state only. */
function previewPolicy(): LoginPolicySource {
  let current: LoginPolicyView | null = {
    bankLoginId: PNB_PREVIEW_ID,
    modeCap: 'user_types',
    raiseBlockedUntil: null,
    lastSecurityPromptAt: Date.UTC(2026, 11, 3, 9, 30),
  };
  return {
    get: async (id) => (current?.bankLoginId === id ? current : null),
    raise: async () => {
      current = null;
      return { ok: true };
    },
  };
}

async function seed(db: FakeSupabase, withVault: boolean, withLogins: boolean, modes: Record<string, LoginMode> = {}): Promise<void> {
  if (!withVault) return;
  const { record, vault } = await createVault(PREVIEW_USER, PREVIEW_PASSPHRASE);
  await saveVaultKey(db.client, {
    iterations: record.iterations,
    salt: record.salt,
    wrappedDek: record.wrappedDek,
    wrapIv: record.wrapIv,
  });
  if (!withLogins) return;
  const logins: Array<[string, 'HDFC' | 'PNB', string, string, Array<[('savings' | 'current'), string, boolean]>]> = [
    ['00000000-0000-4000-8000-0000000000a1', 'HDFC', 'User1', 'demo-user-4821', [['savings', '1234', true], ['current', '5678', false]]],
    ['00000000-0000-4000-8000-0000000000a2', 'HDFC', 'User2', 'demo-user-7719', [['savings', '9012', true]]],
    ['00000000-0000-4000-8000-0000000000a3', 'PNB', 'User3', 'demo-user-0310', [['savings', '3456', true]]],
  ];
  for (const [id, bank, holder, user, accounts] of logins) {
    await addLogin(db, vault, id, bank, holder, user, accounts, modes[holder]);
  }
  vault.lock();
}

async function addLogin(
  db: FakeSupabase,
  vault: UnlockedVault,
  id: string,
  bank: 'HDFC' | 'PNB',
  holder: string,
  user: string,
  accounts: Array<['savings' | 'current', string, boolean]>,
  loginMode?: LoginMode,
) {
  const u = await vault.encryptField(id, 'username', user);
  const p = await vault.encryptField(id, 'password', `preview-password-${holder}`);
  await insertBankLogin(db.client, { id, bank, holderName: holder, usernameCt: u.ct, usernameIv: u.iv, passwordCt: p.ct, passwordIv: p.iv, loginMode });
  await insertBankAccounts(db.client, id, accounts.map(([kind, accountLast4, hasFds]) => ({ kind, accountLast4, hasFds })));
}

function clickByText(text: RegExp, root: ParentNode = document) {
  const el = Array.from(root.querySelectorAll('button')).find((b) => text.test(b.textContent ?? ''));
  (el as HTMLButtonElement | undefined)?.click();
}

function typeInto(label: string, value: string) {
  const lab = Array.from(document.querySelectorAll('label')).find((l) => l.textContent === label);
  const input = lab ? (document.getElementById(lab.htmlFor) as HTMLInputElement | null) : null;
  if (!input) return;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Drives the real screens into the requested state, as a user would. */
function StateDriver({ state }: { state: string }) {
  const vault = useVault();
  const ran = React.useRef(false);
  React.useEffect(() => {
    if (ran.current || vault.status === 'loading' || vault.status === 'signed_out') return;
    ran.current = true;
    void (async () => {
      const needsUnlock = ['list', 'add', 'edit', 'password', 'delete', 'change', 'reset', 'modes', 'capped'].includes(state);
      if (needsUnlock && vault.status === 'locked') await vault.unlock(PREVIEW_PASSPHRASE, true);
      await wait(400);
      const card = (holder: string) =>
        Array.from(document.querySelectorAll('[data-testid^="login-card-"]')).find((c) => c.textContent?.includes(holder));
      switch (state) {
        case 'setup':
        case 'unlock':
          vault.openPrompt();
          break;
        case 'setup-error':
          vault.openPrompt();
          await wait(300);
          typeInto('Vault passphrase', 'same synthetic secret');
          typeInto('Repeat the passphrase', 'same synthetic secret');
          typeInto('Balance Tracker login password', 'same synthetic secret');
          await wait(100);
          clickByText(/^Set up vault$/, document.querySelector('[role="dialog"]') ?? document);
          break;
        case 'unlock-error':
          vault.openPrompt();
          await wait(300);
          typeInto('Vault passphrase', 'not the preview passphrase');
          await wait(100);
          clickByText(/^Unlock$/, document.querySelector('[role="dialog"]') ?? document);
          break;
        case 'add':
          clickByText(/^Add bank login$/);
          break;
        case 'edit':
          clickByText(/^Edit$/, card('User3') ?? document);
          break;
        case 'password':
          clickByText(/^Change password$/, card('User3') ?? document);
          break;
        case 'delete': {
          const btn = card('User3')?.querySelector('button[aria-label^="Delete"]') as HTMLButtonElement | null;
          btn?.click();
          break;
        }
        case 'change':
          clickByText(/^Change passphrase$/);
          break;
        case 'reset':
          clickByText(/^Reset the vault$/);
          break;
        default:
          break;
      }
    })();
  }, [state, vault]);
  return null;
}

/** The app lock as Settings shows it when it is on (5 minutes); nothing is stored or prompted. */
const PREVIEW_LOCK: AppLockContextValue = {
  native: true,
  settings: { enabled: true, timeoutMs: 300_000, desktop: false },
  active: true,
  status: 'unlocked',
  availability: { available: true },
  setLockOn: async () => 'ok',
  setTimeoutMs: () => true,
};

/** Share does nothing in the preview: no clipboard write, download or share sheet. */
function previewSharer(native: boolean): LogSharer {
  return {
    native,
    webShare: !native,
    download: !native,
    share: async () => 'done',
    copy: async () => true,
    downloadText: () => true,
  };
}

function previewLogs(logs: string, native: boolean): RefreshLogSource {
  if (logs === 'none') return { kind: native ? 'device' : 'database', list: async () => [] };
  const { store } = sampleStore();
  const device = deviceLogSource(store);
  if (native) return device;
  // The web shows the same runs as step lists only.
  return {
    kind: 'database',
    list: async () => (await device.list()).map((r) => ({ ...r, env: { platform: 'Web app' as const }, entries: [], stepsOnly: true })),
  };
}

/** Opens the first log's preview, as a tap on its Share button does. */
function DialogDriver({ open }: { open: boolean }) {
  React.useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      (document.querySelector('[data-testid^="refresh-log-"] button') as HTMLButtonElement | null)?.click();
    }, 600);
    return () => clearTimeout(timer);
  }, [open]);
  return null;
}

function SettingsPreview() {
  const params = useSearchParams();
  const state = params.get('state') ?? 'list';
  const page = params.get('page') ?? 'bank-logins';
  const native = params.get('platform') !== 'web';
  const logs = React.useMemo(() => previewLogs(params.get('logs') ?? 'sample', native), [params, native]);
  const sharer = React.useMemo(() => previewSharer(native), [native]);
  const theme = previewTheme(params.get('theme'));
  const [db, setDb] = React.useState<FakeSupabase | null>(null);

  React.useEffect(() => {
    applyPreviewTheme(theme);
  }, [theme]);

  React.useEffect(() => {
    const fake = new FakeSupabase(PREVIEW_USER);
    const withVault = state !== 'absent' && state !== 'setup' && state !== 'setup-error';
    const withLogins = state !== 'empty' && withVault;
    void seed(fake, withVault, withLogins, MODES[state]).then(() => setDb(fake));
  }, [state]);

  const policy = React.useMemo(() => (state === 'capped' ? previewPolicy() : null), [state]);
  if (!db) return null;
  return (
    <LoginPolicyContext.Provider value={policy}>
      <AppLockContext.Provider value={PREVIEW_LOCK}>
        <RefreshLogSourceContext.Provider value={logs}>
          <LogSharerContext.Provider value={sharer}>
            <VaultProvider client={db.client} userId={PREVIEW_USER}>
              {page === 'hub' ? (
                <SettingsHub />
              ) : page === 'app-lock' ? (
                <AppLockView />
              ) : page === 'vault' ? (
                <VaultView />
              ) : page === 'refresh-logs' ? (
                <RefreshLogsView />
              ) : (
                <BankLoginsView />
              )}
              <StateDriver state={state} />
              <DialogDriver open={page === 'refresh-logs' && params.get('dialog') === 'open'} />
            </VaultProvider>
          </LogSharerContext.Provider>
        </RefreshLogSourceContext.Provider>
      </AppLockContext.Provider>
    </LoginPolicyContext.Provider>
  );
}

export default function SettingsPreviewPage() {
  return (
    <React.Suspense fallback={null}>
      <SettingsPreview />
    </React.Suspense>
  );
}
