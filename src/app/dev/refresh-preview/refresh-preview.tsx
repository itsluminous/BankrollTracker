'use client';

/**
 * Dev preview of the Refresh dialog in every state, for screenshots. Reached
 * only through page.dev.tsx, which exists only under `next dev`. It drives the
 * real engine over the fake host and an in-memory store on a fake clock:
 * nothing here talks to Supabase, a bank or the network.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { format } from 'date-fns';
import { useTranslation } from 'react-i18next';
import { Home, LineChart, Power, Wallet } from 'lucide-react';
import { FakeClock, MemoryRefreshStore, MemoryResultSink, SecretUnavailableError, type SecretRef, type SecretResolver } from '@/lib/refresh';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createVault } from '@/lib/vault';
import { saveVaultKey } from '@/lib/db/bank-refresh-repo';
import { FakeSupabase } from '@/lib/db/testing/fake-supabase';
import { VaultProvider, useVault } from '@/components/vault/vault-provider';
import type { RunSecrets } from '@/lib/refresh-ui/deps';
import { vaultUnlocker } from '@/lib/refresh-ui/vault-resolver';
import { exampleAdapter } from '@/lib/refresh/adapters/example';
import type { FakeHost, FakePage } from '@/lib/refresh/testing/fake-host';
import type { BankPageProps, RefreshDeps, RefreshPlatform } from '@/lib/refresh-ui/deps';
import { useRefreshController, type RefreshController } from '@/hooks/use-refresh-controller';
import { RefreshDialog } from '@/components/refresh/refresh-dialog';
import { RefreshIconButton } from '@/components/refresh/refresh-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import DailyView from '@/components/daily-view';
import { useNewestDayAfterRefresh } from '@/hooks/use-newest-day-after-refresh';
import { dayToDate } from '@/lib/app-links/link-date';
import { recordDateOf } from '@/lib/refresh-ui/deps';
import type { Account, DailyRecord } from '@/lib/types';
import type { Scene } from './scene-names';
import { PREVIEW_CODES, PREVIEW_CREDS, PREVIEW_LOCKING_BANK, PREVIEW_MAINTENANCE_BANK, previewHost, previewLogins, seedPartialRun, tick, type PreviewScenario } from './scenes';
import { applyPreviewTheme, type PreviewTheme } from '@/lib/dev-preview/preview-theme';


interface PageView {
  host: FakeHost | null;
  pages: Record<string, FakePage>;
  version: number;
}
const PageCtx = createContext<PageView>({ host: null, pages: {}, version: 0 });

const FRAME_STYLE = `<style>
body{font:14px/1.5 Arial,Helvetica,sans-serif;margin:0;padding:16px;background:#fff;color:#1f2937}
nav{display:flex;gap:12px;padding:8px 12px;margin:-16px -16px 16px;background:#1e3a5f}
nav a{color:#fff;text-decoration:none}
h1,h2{font-size:18px;margin:0 0 12px}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #d1d5db;padding:6px 8px;text-align:left}
input{display:block;margin:4px 0 10px;padding:6px;border:1px solid #9ca3af;border-radius:4px;width:220px}
button{padding:6px 14px;background:#1e3a5f;color:#fff;border:0;border-radius:4px}
.modal,[role=dialog]{border:2px solid #b91c1c;padding:12px;margin-top:12px;background:#fef2f2}
</style>`;

/**
 * The fixture page the fake host shows, in a sandboxed frame: scripts, forms,
 * popups and navigation are all blocked, and links are inert. allow-same-origin
 * is set only because an opaque-origin frame (sandbox="") painted blank in the
 * screenshot captures; without allow-scripts the fixture HTML cannot run code.
 * Never add allow-scripts here: with allow-same-origin, a frame that can run
 * script can lift its own sandbox and read this origin's storage.
 */
function PreviewBankPage({ interactive, origin }: BankPageProps) {
  const { host, pages, version } = useContext(PageCtx);
  const url = host?.currentUrl ?? '';
  const html = (pages[url]?.html ?? '<p>Loading...</p>').replace(/\shref=/gi, ' data-href=');
  return (
    <div className="flex h-full flex-col" data-version={version}>
      <div className="truncate border-b bg-muted px-2 py-1 font-mono text-xs text-muted-foreground">{origin ?? url.replace(/^(https:\/\/[^/]+).*/, '$1')}</div>
      <iframe
        title="Bank page (synthetic fixture)"
        sandbox="allow-same-origin"
        srcDoc={FRAME_STYLE + html}
        className="w-full flex-1 bg-white"
        style={{ pointerEvents: interactive ? 'auto' : 'none' }}
      />
    </div>
  );
}

const stubVault: SecretResolver = { resolve: async () => '' };

const PREVIEW_USER = '00000000-0000-4000-8000-00000000d3a1';
const PREVIEW_PASSPHRASE = 'preview vault passphrase';
const VAULT_SCENES: readonly Scene[] = ['unlock', 'unlocked-progress', 'vault-locked'];

/** The app's vault in the preview: the real VaultProvider over an in-memory client holding a synthetic vault key. */
export interface PreviewVault {
  client: SupabaseClient;
  vault: MutableRefObject<ReturnType<typeof useVault> | null>;
  /** One shared unlock: StrictMode runs the drive effect twice, and a second unlock would lock the first vault. */
  unlocking?: Promise<unknown>;
}

/**
 * Vault scenes ask through the production unlocker and its real prompt. The
 * preview logins are not bank_logins rows, so the host fills the synthetic
 * values, but only while the run's vault is unlocked, as the real resolver does.
 */
function lockAware(run: RunSecrets, lockBefore?: (ref: SecretRef) => void): SecretResolver {
  return {
    async resolve(ref) {
      lockBefore?.(ref);
      if (run.isLocked?.()) throw new SecretUnavailableError('vault_locked');
      return PREVIEW_CREDS[ref.field];
    },
  };
}

function makeDeps(scene: Scene, clock: FakeClock, store: MemoryRefreshStore, sink: MemoryResultSink, pages: Record<string, FakePage>, onHost: (h: FakeHost) => void, pv: PreviewVault | null): RefreshDeps {
  const locking = scene === 'blocked-offer' || scene === 'blocked-summary';
  const logins = previewLogins(locking, scene === 'maintenance');
  if (scene === 'login') logins[0] = { ...logins[0], loginMode: 'user_types' };
  const sc: PreviewScenario =
    scene === 'security'
      ? { captcha: false, otp: false, landing: '/app/welcome' }
      : scene === 'timeout' || scene === 'progress' || scene === 'steps' || scene === 'login-locked' || scene === 'unlocked-progress' || scene === 'vault-locked'
        ? { captcha: false }
        : locking
          ? { wrongPasswordFor: ['login-pnb'] }
          : scene === 'maintenance'
            ? { maintenance: true }
            : {};
  const platform: RefreshPlatform = {
    device: 'Preview',
    adapters: [exampleAdapter, PREVIEW_LOCKING_BANK, PREVIEW_MAINTENANCE_BANK],
    createHost: (secrets) => {
      // vault-locked: the person locks the vault just as the second login is about to be filled,
      // so the screenshot shows that fill refused while the first login keeps reading.
      const lockBefore =
        scene === 'vault-locked' && pv ? (ref: SecretRef) => ref.bankLoginId !== logins[0].id && pv.vault.current?.lock() : undefined;
      const h = previewHost(clock, pages, logins, sc, pv ? lockAware(secrets, lockBefore) : undefined);
      if (scene === 'login-locked') {
        // A bank slow to answer the Log In tap, so the locked moment holds for the screenshot.
        const click = h.click.bind(h);
        h.click = async (selector, guard, signal) => {
          if (selector === '#login-btn') await clock.sleep(600_000, signal);
          return click(selector, guard, signal);
        };
      }
      onHost(h);
      return h;
    },
    BankPage: PreviewBankPage,
    ...(scene === 'otp-autofill'
      ? { smsAutofill: { listen: (signal: AbortSignal) => clock.sleep(3000, signal).then(() => PREVIEW_CODES.otp, () => null) } }
      : {}),
  };
  return {
    platform: scene === 'web' ? null : platform,
    store,
    sink,
    loadLogins: async () => logins,
    getUnlockedVault: pv ? vaultUnlocker(pv.client, { requestUnlock: () => pv.vault.current!.requestUnlock() }) : async () => stubVault,
    clock,
  };
}

const viewOf = (c: RefreshController) => (c.state.phase === 'running' || c.state.phase === 'finished' ? c.state.view : null);

function setInput(label: string, value: string) {
  const el = [...document.querySelectorAll('label')].find((l) => l.textContent === label);
  const input = el?.htmlFor ? (document.getElementById(el.htmlFor) as HTMLInputElement | null) : null;
  if (!input) return;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Drives a scene to its frame: start, answer what the scene answers, stop when it is reached. */
async function drive(scene: Scene, clock: FakeClock, ctl: () => RefreshController, rerender: () => void, pv: PreviewVault | null) {
  const c = () => ctl();
  const until = async (done: () => boolean, onStep?: () => void) => {
    for (let i = 0; i < 20_000; i++) {
      onStep?.();
      rerender();
      if (done()) return;
      if (!(await tick(clock))) await new Promise((r) => setTimeout(r, 20));
    }
  };
  const answer = (loginIds: string[], kinds: Array<'otp' | 'captcha'>) => () => {
    const p = viewOf(c())?.prompt;
    if (p && p.inApp && loginIds.includes(p.bankLoginId) && kinds.includes(p.kind as 'otp' | 'captcha')) {
      c().answer(p.stepId, p.kind === 'otp' ? PREVIEW_CODES.otp : PREVIEW_CODES.captcha);
    }
  };
  const wait = async (ms: number) => {
    const end = clock.now() + ms;
    await until(() => clock.now() >= end);
  };

  // The open dialog loads logins and the retry offer itself.
  await until(() => c().state.phase !== 'loading' && c().state.phase !== 'idle');
  if (scene === 'idle' || scene === 'offer' || scene === 'web') return;
  if (scene === 'blocked-offer') {
    document.querySelector('[data-testid^="block-"]')?.scrollIntoView({ block: 'center' });
    return;
  }
  if (scene === 'vault-locked') {
    pv!.unlocking ??= pv!.vault.current!.unlock(PREVIEW_PASSPHRASE, true);
    await pv!.unlocking;
  }
  void c().start(c().state.phase === 'ready' && (c().state as { offer: unknown }).offer ? 'retry' : 'full');

  const rows = () => viewOf(c())?.rows ?? [];
  const promptShown = () => !!document.querySelector('[role="dialog"] input[type="password"]');
  switch (scene) {
    case 'unlock':
      await until(promptShown);
      return;
    case 'unlocked-progress': {
      await until(promptShown);
      setInput('Vault passphrase', PREVIEW_PASSPHRASE);
      await new Promise((r) => setTimeout(r, 50));
      const btn = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === 'Unlock') as HTMLButtonElement | undefined;
      btn?.click();
      // Stop mid-run: the first login has logged in with its decrypted values and is reading.
      await until(() => rows()[0]?.steps.some((st) => st.kind === 'login' && st.status === 'done') === true, answer(['login-hdfc'], ['otp', 'captcha']));
      return;
    }
    case 'vault-locked':
      // Lock once the first login has logged in; it keeps reading, the next login is not filled.
      // The host locks the vault right before the second login's first fill (see makeDeps).
      await until(
        () => !!document.querySelector('[data-testid="vault-locked-run"]') && rows()[1]?.failure === 'vault_locked',
        answer(['login-hdfc'], ['otp', 'captcha']),
      );
      return;
    case 'progress':
    case 'steps':
      await until(() => document.querySelector('iframe')?.getAttribute('srcdoc')?.includes('accounts-table') === true, answer(['login-hdfc'], ['otp']));
      if (scene === 'steps') {
        ([...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === 'Steps') as HTMLButtonElement | undefined)?.click();
      }
      return;
    case 'login-locked':
      await until(() => viewOf(c())?.pageLocked === true);
      return;
    case 'captcha':
      await until(() => viewOf(c())?.prompt?.kind === 'captcha');
      await wait(28_000);
      return;
    case 'otp-manual':
      await until(() => viewOf(c())?.prompt?.kind === 'otp', answer(['login-hdfc'], ['captcha']));
      await wait(28_000);
      setInput('Or type the OTP', '482');
      return;
    case 'otp-autofill':
      await until(() => viewOf(c())?.prompt?.kind === 'otp', answer(['login-hdfc'], ['captcha']));
      await until(() => document.querySelector('[data-testid=sms-status]')?.textContent?.includes('Filled') === true);
      return;
    case 'login':
      await until(() => viewOf(c())?.prompt?.kind === 'login');
      await wait(15_000);
      return;
    case 'timeout':
      await until(() => rows()[0]?.timedOut === true && rows()[1]?.status !== 'waiting');
      return;
    case 'security':
    case 'summary':
      await until(() => c().state.phase === 'finished', answer(['login-pnb'], ['otp', 'captcha']));
      return;
    case 'summary-close':
      await until(() => c().state.phase === 'finished', answer(['login-hdfc', 'login-pnb'], ['otp', 'captcha']));
      return;
    case 'maintenance':
      await until(() => c().state.phase === 'finished', answer(['login-hdfc'], ['otp', 'captcha']));
      return;
    case 'blocked-summary':
      await until(() => c().state.phase === 'finished', answer(['login-hdfc'], ['otp', 'captcha']));
      rerender();
      await new Promise((r) => setTimeout(r, 50));
      document.querySelector('[data-testid^="block-"]')?.scrollIntoView({ block: 'center' });
  }
}

type PreviewProps = { pages: Record<string, FakePage>; scene: Scene; theme: PreviewTheme };

export function RefreshPreview(props: PreviewProps) {
  return VAULT_SCENES.includes(props.scene) ? <WithPreviewVault {...props} /> : <RefreshPreviewInner {...props} pv={null} />;
}

/** Seeds a synthetic vault key (locked) and mounts the real VaultProvider, as the app does. */
function WithPreviewVault(props: PreviewProps) {
  // FakeSupabase.client builds a new object per access; VaultProvider reloads (and locks) on a
  // new client, so take it once.
  const [db, setDb] = useState<SupabaseClient | null>(null);
  useEffect(() => {
    let live = true;
    const fake = new FakeSupabase(PREVIEW_USER);
    void createVault(PREVIEW_USER, PREVIEW_PASSPHRASE).then(async ({ record, vault }) => {
      vault.lock();
      await saveVaultKey(fake.client, { iterations: record.iterations, salt: record.salt, wrappedDek: record.wrappedDek, wrapIv: record.wrapIv });
      if (live) setDb(fake.client);
    });
    return () => {
      live = false;
    };
  }, []);
  if (!db) return null;
  return (
    <VaultProvider client={db} userId={PREVIEW_USER}>
      <VaultBridge {...props} client={db} />
    </VaultProvider>
  );
}

function VaultBridge(props: PreviewProps & { client: SupabaseClient }) {
  const vault = useVault();
  const ref = useRef<ReturnType<typeof useVault> | null>(null);
  ref.current = vault;
  const pv = useMemo<PreviewVault>(() => ({ client: props.client, vault: ref }), [props.client]);
  if (vault.status === 'loading' || vault.status === 'signed_out') return null;
  return <RefreshPreviewInner pages={props.pages} scene={props.scene} theme={props.theme} pv={pv} />;
}

function RefreshPreviewInner({ pages, scene, theme, pv }: PreviewProps & { pv: PreviewVault | null }) {
  const { t } = useTranslation();
  const clock = useMemo(() => new FakeClock(), []);
  const store = useMemo(() => new MemoryRefreshStore(), []);
  const sink = useMemo(() => new MemoryResultSink(), []);
  const [host, setHost] = useState<FakeHost | null>(null);
  const [version, setVersion] = useState(0);
  const [seeded, setSeeded] = useState(scene !== 'offer' && scene !== 'web' && scene !== 'blocked-offer');
  const deps = useMemo(() => makeDeps(scene, clock, store, sink, pages, setHost, pv), [scene, clock, store, sink, pages, pv]);
  const controller = useRefreshController(deps);
  const ctlRef = useRef(controller);
  ctlRef.current = controller;
  const [open, setOpen] = useState(true);

  // summary-close: the dashboard behind the dialog, on synthetic days, with the app's own hook.
  const [days, setDays] = useState<Record<string, DailyRecord>>(PREVIEW_DAYS);
  const [query, setQuery] = useState(`date=${PREVIEW_OPEN_DAY}`);
  const searchParams = useMemo(() => new URLSearchParams(query), [query]);
  const previewRouter = useMemo(() => ({ replace: (href: string) => setQuery(href.split('?')[1] ?? '') }), []);
  const reload = useCallback(async () => setDays((d) => withSaves(d, recordDateOf(clock), sink)), [clock, sink]);
  const onSummaryClosed = useNewestDayAfterRefresh({ recordDays: Object.keys(days), reload, editing: false, pathname: '/', searchParams, router: previewRouter });
  const dayShown = searchParams.get('date') ?? PREVIEW_OPEN_DAY;

  useEffect(() => {
    applyPreviewTheme(theme);
  }, [theme]);

  // offer, web and summary need a partly failed run already stored for today.
  useEffect(() => {
    if (seeded) return;
    let live = true;
    seedPartialRun(clock, store, pages, scene === 'blocked-offer').then(() => live && setSeeded(true));
    return () => {
      live = false;
    };
  }, [seeded, scene, clock, store, pages]);

  useEffect(() => {
    if (!seeded) return;
    let live = true;
    drive(scene, clock, () => ctlRef.current, () => live && setVersion((v) => v + 1), pv).then(() => {
      if (live) document.body.dataset.previewReady = scene;
    });
    return () => {
      live = false;
    };
  }, [seeded, scene, clock, pv]);

  return (
    <PageCtx.Provider value={{ host, pages, version }}>
      <div className="flex min-h-screen w-full flex-col bg-background">
        <header className="sticky top-0 z-10 flex h-16 items-center justify-between gap-4 border-b bg-background/80 px-4 backdrop-blur-sm md:px-6">
          <div className="flex items-center gap-2">
            <Wallet className="h-6 w-6 text-primary" />
            <h1 className="text-xl font-semibold text-foreground">{t('bankroll.balanceTracker')}</h1>
          </div>
          <div className="flex items-center gap-4">
            <RefreshIconButton badge={controller.badge} onClick={() => setOpen(true)} showLabel />
            <Button variant="outline">
              <LineChart className="mr-2 h-4 w-4" />
              <span className="hidden md:inline">{t('bankroll.trend')}</span>
            </Button>
            <Button variant="outline" className="hidden md:inline-flex">
              <Power className="mr-2 h-4 w-4" />
              {t('bankroll.logout')}
            </Button>
          </div>
        </header>
        <main className="p-4 md:p-8">
          {scene === 'summary-close' ? (
            <PreviewDay day={dayShown} record={days[dayShown]} />
          ) : (
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Home className="h-5 w-5" /> Preview: {scene}
                </CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-muted-foreground">Synthetic example-bank pages on the engine&apos;s fake host. Dev only.</CardContent>
            </Card>
          )}
        </main>
        <RefreshDialog
          open={open && seeded}
          onOpenChange={setOpen}
          controller={controller}
          platform={deps.platform}
          clock={clock}
          onAddByHand={() => setOpen(false)}
          onSummaryClosed={scene === 'summary-close' ? onSummaryClosed : undefined}
        />
      </div>
    </PageCtx.Provider>
  );
}

/** summary-close: the accounts of the preview logins, as the dashboard shows them. */
const PREVIEW_ACCOUNTS: Account[] = [
  { id: 'login-hdfc-acc-1234', holderName: 'User1', bankName: 'HDFC Bank', accountNumber: 'XXXX1234', balance: 52000, fds: [] },
  { id: 'login-hdfc-acc-5678', holderName: 'User1', bankName: 'HDFC Bank', accountNumber: 'XXXX5678', balance: 9100, fds: [] },
  { id: 'login-pnb-acc-1234', holderName: 'User3', bankName: 'Punjab National Bank', accountNumber: 'XXXX1234', balance: 18000, fds: [] },
  { id: 'login-pnb-acc-5678', holderName: 'User3', bankName: 'Punjab National Bank', accountNumber: 'XXXX5678', balance: 4200.5, fds: [] },
];
/** The day the dashboard has open when the refresh starts: an older one. */
const PREVIEW_OPEN_DAY = '2026-12-02';
const PREVIEW_DAYS: Record<string, DailyRecord> = Object.fromEntries(
  ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'].map((date, i) => [
    date,
    { date, accounts: PREVIEW_ACCOUNTS.map((a) => ({ ...a, balance: a.balance - (3 - i) * 250 })) },
  ]),
);

/** The reload after a refresh: the run's day, the last day with its saved balances applied. */
function withSaves(days: Record<string, DailyRecord>, day: string, sink: MemoryResultSink): Record<string, DailyRecord> {
  if (sink.saves.length === 0) return days;
  const last = Object.keys(days).filter((d) => d < day).sort().at(-1);
  const base = days[day]?.accounts ?? (last ? days[last].accounts : PREVIEW_ACCOUNTS);
  const accounts = base.map((a) => {
    const save = sink.saves.find((s) => s.accountId === a.id);
    return save?.balance === undefined ? a : { ...a, balance: save.balance, fds: save.fds ? save.fds.map((f, i) => ({ id: `${a.id}-fd-${i}`, principal: f.principal, maturityDate: f.maturityDate })) : a.fds };
  });
  return { ...days, [day]: { date: day, accounts } };
}

/** The dashboard's day card, as the app lays it out, for the day the URL names. */
function PreviewDay({ day, record }: { day: string; record: DailyRecord | undefined }) {
  return (
    <Card data-testid="preview-day" data-day={day}>
      <CardHeader>
        <CardTitle>
          <span className="text-xl font-semibold underline text-blue-600 dark:text-primary">{format(dayToDate(day), 'dd MMMM yyyy')}</span>
        </CardTitle>
      </CardHeader>
      <CardContent>{record ? <DailyView key={day} record={record} onEdit={() => undefined} onAccountUpdate={() => ({ ok: true })} /> : <p className="text-sm text-muted-foreground">No balances for this day.</p>}</CardContent>
    </Card>
  );
}
