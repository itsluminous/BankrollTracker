import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createVault } from '@/lib/vault';
import { insertBankAccounts, insertBankLogin, saveVaultKey } from '@/lib/db/bank-refresh-repo';
import { FakeSupabase } from '@/lib/db/testing/fake-supabase';
import { VaultProvider } from '@/components/vault/vault-provider';
import { AppLockContext, type AppLockContextValue } from '@/components/app-lock/app-lock-context';
import { formatLog } from '@/lib/diagnostics/format';
import { createLogSharer, type LogSharer } from '@/lib/diagnostics/share';
import { databaseLogSource, deviceLogSource, type RefreshLogSource } from '@/lib/diagnostics/source';
import { sampleStore } from '@/lib/diagnostics/testing/samples';
import { SettingsHub } from '../settings-hub';
import { RefreshLogsView } from '../refresh-logs-view';
import { LogSharerContext, RefreshLogSourceContext } from '../refresh-log-source';
import { SettingsPage } from '../settings-page';
import { settingsBack } from '../settings-back';

jest.setTimeout(30_000);
jest.mock('next/link', () => {
  const Link = ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  );
  return { __esModule: true, default: Link };
});

const USER = '11111111-2222-4333-8444-555555555555';
const PASS = 'synthetic vault passphrase one';

async function seeded(withLogins = true) {
  const db = new FakeSupabase(USER);
  const { record, vault } = await createVault(USER, PASS);
  await saveVaultKey(db.client, { iterations: record.iterations, salt: record.salt, wrappedDek: record.wrappedDek, wrapIv: record.wrapIv });
  if (withLogins) {
    for (const [id, bank, holder] of [
      ['aaaaaaaa-1111-4222-8333-000000000001', 'HDFC', 'User1'],
      ['aaaaaaaa-1111-4222-8333-000000000002', 'HDFC', 'User2'],
      ['aaaaaaaa-1111-4222-8333-000000000003', 'PNB', 'User3'],
    ] as const) {
      const u = await vault.encryptField(id, 'username', 'synthetic-user');
      const p = await vault.encryptField(id, 'password', 'synthetic-pw');
      await insertBankLogin(db.client, { id, bank, holderName: holder, usernameCt: u.ct, usernameIv: u.iv, passwordCt: p.ct, passwordIv: p.iv, loginMode: 'auto' });
    }
    await insertBankAccounts(db.client, 'aaaaaaaa-1111-4222-8333-000000000001', [{ kind: 'savings', accountLast4: '1234', hasFds: true }]);
  }
  return db;
}

const LOCK_ON: AppLockContextValue = {
  native: true,
  settings: { enabled: true, timeoutMs: 300_000, desktop: false },
  active: true,
  status: 'unlocked',
  availability: { available: true },
  setLockOn: async () => 'ok',
  setTimeoutMs: () => true,
};

function fakeSharer(native: boolean, webShare = !native): LogSharer & { copy: jest.Mock; share: jest.Mock; downloadText: jest.Mock } {
  return {
    native,
    webShare,
    download: !native,
    copy: jest.fn(async () => true),
    share: jest.fn(async () => 'done' as const),
    downloadText: jest.fn(() => true),
  };
}

function renderWith(db: FakeSupabase, ui: React.ReactNode, o: { source?: RefreshLogSource | null; sharer?: LogSharer; lock?: AppLockContextValue | null } = {}) {
  return render(
    <AppLockContext.Provider value={o.lock === undefined ? LOCK_ON : o.lock}>
      <RefreshLogSourceContext.Provider value={o.source ?? null}>
        <LogSharerContext.Provider value={o.sharer ?? fakeSharer(true)}>
          <VaultProvider client={db.client} userId={USER}>
            {ui}
          </VaultProvider>
        </LogSharerContext.Provider>
      </RefreshLogSourceContext.Provider>
    </AppLockContext.Provider>,
  );
}

describe('Settings: one list of four rows', () => {
  it('shows the four pages with their status lines, each a link to its own page', async () => {
    const db = await seeded();
    const { store } = sampleStore();
    renderWith(db, <SettingsHub />, { source: deviceLogSource(store) });
    const rows = ['bank-logins', 'app-lock', 'vault', 'refresh-logs'].map((r) => screen.getByTestId(`settings-row-${r}`));
    expect(rows.map((r) => r.getAttribute('href'))).toEqual(['/settings/bank-logins', '/settings/app-lock', '/settings/vault', '/settings/refresh-logs']);
    await waitFor(() => expect(rows[0].textContent).toContain('settings.hub.logins'));
    expect(rows[1].textContent).toContain('settings.hub.lockOn');
    await waitFor(() => expect(rows[2].textContent).toContain('settings.hub.vaultPassphrase'));
    await waitFor(() => expect(rows[3].textContent).toContain('settings.hub.logs'));
    // The hub reads the logins' banks only: no username is decrypted and no holder name is shown.
    expect(document.body.textContent).not.toContain('User1');
    // Its own back arrow goes to the dashboard.
    expect(screen.getByRole('link', { name: 'settings.back' })).toHaveAttribute('href', '/');
  });

  it('says when there is nothing: no logins, lock off, every refresh finished', async () => {
    const db = await seeded(false);
    renderWith(db, <SettingsHub />, { source: { kind: 'device', list: async () => [] }, lock: null });
    await waitFor(() => expect(screen.getByTestId('settings-row-bank-logins').textContent).toContain('settings.hub.noLogins'));
    expect(screen.getByTestId('settings-row-app-lock').textContent).toContain('settings.hub.lockOff');
    await waitFor(() => expect(screen.getByTestId('settings-row-refresh-logs').textContent).toContain('settings.hub.logsNone'));
  });
});

describe('a Settings page back arrow', () => {
  beforeEach(() => window.sessionStorage.clear());

  it('goes back in history when the page was opened from the Settings list, so Android Back never returns to it', async () => {
    const db = await seeded(false);
    window.history.pushState({}, '', '/settings');
    const hub = renderWith(db, <SettingsHub />);
    fireEvent.click(screen.getByTestId('settings-row-vault'));
    hub.unmount();
    window.history.pushState({}, '', '/settings/vault');
    const back = jest.spyOn(window.history, 'back').mockImplementation(() => undefined);
    renderWith(db, <SettingsPage title="Vault" path="/settings/vault">x</SettingsPage>);
    const arrow = screen.getByRole('link', { name: 'settings.backToSettings' });
    expect(arrow).toHaveAttribute('href', '/settings');
    fireEvent.click(arrow);
    expect(back).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem('bankroll.settings.openedFrom')).toBeNull();
    back.mockRestore();
  });

  it('works for a second page opened after coming back to the list (list > page > back > other page > arrow)', async () => {
    const db = await seeded(false);
    window.history.pushState({}, '', '/settings');
    const back = jest.spyOn(window.history, 'back').mockImplementation(() => undefined);
    for (const [row, page] of [['settings-row-vault', '/settings/vault'], ['settings-row-app-lock', '/settings/app-lock']] as const) {
      const hub = renderWith(db, <SettingsHub />);
      fireEvent.click(screen.getByTestId(row));
      hub.unmount();
      const sub = renderWith(db, <SettingsPage title="Page" path={page}>x</SettingsPage>);
      fireEvent.click(screen.getByRole('link', { name: 'settings.backToSettings' }));
      sub.unmount();
    }
    expect(back).toHaveBeenCalledTimes(2);
    back.mockRestore();
  });

  it('opens Settings as a link when the page was opened some other way', async () => {
    const db = await seeded(false);
    const back = jest.spyOn(window.history, 'back').mockImplementation(() => undefined);
    renderWith(db, <SettingsPage title="Vault" path="/settings/vault">x</SettingsPage>);
    fireEvent.click(screen.getByRole('link', { name: 'settings.backToSettings' }));
    expect(back).not.toHaveBeenCalled();
    back.mockRestore();
  });

  it('opens Settings as a link when the mark is for another page (stale, or a reload of a different page)', async () => {
    const db = await seeded(false);
    window.sessionStorage.setItem('bankroll.settings.openedFrom', JSON.stringify({ from: '/settings', to: '/settings/app-lock' }));
    const back = jest.spyOn(window.history, 'back').mockImplementation(() => undefined);
    renderWith(db, <SettingsPage title="Vault" path="/settings/vault">x</SettingsPage>);
    fireEvent.click(screen.getByRole('link', { name: 'settings.backToSettings' }));
    expect(back).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem('bankroll.settings.openedFrom')).toBeNull();
    back.mockRestore();
  });
});

describe('Refresh logs page', () => {
  it('lists the runs that did not finish, newest first, with their status', async () => {
    const db = await seeded(false);
    const { store, records } = sampleStore();
    renderWith(db, <RefreshLogsView />, { source: deviceLogSource(store) });
    const rows = await screen.findAllByTestId(/^refresh-log-[0-9a-f-]+$/);
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(records.map((r) => `refresh-log-${r.run.id}`));
    expect(rows.map((r) => within(r).getByText(/^refreshLogs\.status\./).textContent)).toEqual([
      'refreshLogs.status.stopped',
      'refreshLogs.status.failed',
      'refreshLogs.status.partial',
    ]);
    expect(screen.getByText('refreshLogs.introDevice')).toBeInTheDocument();
    expect(screen.getByText('refreshLogs.footnote')).toBeInTheDocument();
  });

  it('Share shows the exact text first; on Android it offers Copy and the share sheet, no download', async () => {
    const db = await seeded(false);
    const { store, records } = sampleStore();
    const sharer = fakeSharer(true);
    renderWith(db, <RefreshLogsView />, { source: deviceLogSource(store), sharer });
    const first = await screen.findByTestId(`refresh-log-${records[0].run.id}`);
    expect(sharer.share).not.toHaveBeenCalled();
    fireEvent.click(within(first).getByRole('button'));
    const dialog = await screen.findByRole('dialog');
    const expected = formatLog(records[0]);
    expect(within(dialog).getByTestId('refresh-log-text').textContent).toBe(expected);
    expect(within(dialog).queryByRole('button', { name: /refreshLogs.download/ })).toBeNull();
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: /refreshLogs.copy/ })));
    expect(sharer.copy).toHaveBeenCalledWith(expected);
    expect(await within(dialog).findByText('refreshLogs.copied')).toBeInTheDocument();
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: /^refreshLogs.share$/ })));
    expect(sharer.share).toHaveBeenCalledWith(expect.stringContaining('refreshLogs.previewTitle'), expected);
  });

  it('on the web it offers Copy and Download, and Share only where the browser has it', async () => {
    const db = await seeded(false);
    const { store, records } = sampleStore();
    const sharer = fakeSharer(false, false);
    renderWith(db, <RefreshLogsView />, { source: deviceLogSource(store), sharer });
    fireEvent.click(within(await screen.findByTestId(`refresh-log-${records[1].run.id}`)).getByRole('button'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).queryByRole('button', { name: /^refreshLogs.share$/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: /refreshLogs.download/ }));
    expect(sharer.downloadText).toHaveBeenCalledWith(expect.stringMatching(/^refresh-log-\d{4}-\d{2}-\d{2}-\d{4}\.txt$/), formatLog(records[1]));
  });

  it('says there is nothing to share when every refresh finished', async () => {
    const db = await seeded(false);
    renderWith(db, <RefreshLogsView />, { source: { kind: 'device', list: async () => [] } });
    expect(await screen.findByText('refreshLogs.empty')).toBeInTheDocument();
  });

  it('shows a fixed error with retry when the logs cannot be read', async () => {
    const db = await seeded(false);
    let fail = true;
    const source: RefreshLogSource = { kind: 'device', list: async () => (fail ? Promise.reject(new Error('detail')) : []) };
    renderWith(db, <RefreshLogsView />, { source });
    expect(await screen.findByText('refreshLogs.loadFailed')).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: /settings.retry/ }));
    expect(await screen.findByText('refreshLogs.empty')).toBeInTheDocument();
  });

  it('on the web lists the database step lists of unfinished runs only', async () => {
    const db = await seeded();
    const now = Date.now();
    const day = (n: number) => new Date(now - n * 86_400_000).toISOString().slice(0, 10);
    const run = (id: string, recordDate: string, status: string) => ({
      id,
      user_id: USER,
      record_date: recordDate,
      mode: 'full',
      parent_run_id: null,
      device: 'Android app',
      status,
      started_at: `${recordDate}T03:00:00.000Z`,
      finished_at: `${recordDate}T03:05:00.000Z`,
    });
    db.tables.refresh_runs = [
      run('bbbbbbbb-0000-4000-8000-000000000001', day(1), 'partial'),
      run('bbbbbbbb-0000-4000-8000-000000000002', day(2), 'done'),
      run('bbbbbbbb-0000-4000-8000-000000000003', day(20), 'partial'),
      // A run going on the phone right now is not listed as unfinished.
      { ...run('bbbbbbbb-0000-4000-8000-000000000004', day(0), 'running'), started_at: new Date(now - 60_000).toISOString(), finished_at: null },
    ];
    db.tables.refresh_steps.push({
      id: 'cccccccc-0000-4000-8000-000000000001',
      user_id: USER,
      run_id: 'bbbbbbbb-0000-4000-8000-000000000001',
      step_order: 0,
      retry_of: null,
      bank_login_id: 'aaaaaaaa-1111-4222-8333-000000000003',
      bank_account_id: null,
      kind: 'login',
      status: 'failed',
      error_code: 'bank_maintenance',
      started_at: `${day(1)}T03:00:01.000Z`,
      finished_at: `${day(1)}T03:00:09.000Z`,
    });
    const sharer = fakeSharer(false, true);
    renderWith(db, <RefreshLogsView />, { source: databaseLogSource(db.client), sharer });
    const rows = await screen.findAllByTestId(/^refresh-log-[0-9a-f-]+$/);
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(['refresh-log-bbbbbbbb-0000-4000-8000-000000000001']);
    expect(rows[0].textContent).toContain('PNB');
    expect(rows[0].textContent).toContain('refreshLogs.stepsOnly');
    expect(screen.getByText('refreshLogs.introWeb')).toBeInTheDocument();
    fireEvent.click(within(rows[0]).getByRole('button'));
    const text = within(await screen.findByRole('dialog')).getByTestId('refresh-log-text').textContent ?? '';
    expect(text).toContain('Web app');
    expect(text).toContain('Steps only');
    expect(text).toContain('Login 1 · PNB · mode ? (set auto)');
    expect(text).toContain('#0 login · failed · bank_maintenance');
    expect(text).not.toContain('User3');
    expect(screen.getByRole('button', { name: /^refreshLogs.share$/ })).toBeInTheDocument();
  });
});

describe('share mechanisms', () => {
  it('Android: the share sheet gets exactly the previewed text', async () => {
    const shareText = jest.fn(async () => undefined);
    const s = createLogSharer({ native: true, plugin: { shareText, info: async () => ({}) } });
    expect(s.download).toBe(false);
    expect(await s.share('Refresh log', 'TEXT')).toBe('done');
    expect(shareText).toHaveBeenCalledWith({ text: 'TEXT', title: 'Refresh log' });
  });

  it('web: Web Share only where the browser has it', async () => {
    const nav = navigator as Navigator & { share?: unknown };
    expect(createLogSharer({ native: false }).webShare).toBe(typeof nav.share === 'function');
    const share = jest.fn(async () => undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    const s = createLogSharer({ native: false });
    expect(s.webShare).toBe(true);
    expect(await s.share('t', 'TEXT')).toBe('done');
    expect(share).toHaveBeenCalledWith({ title: 't', text: 'TEXT' });
    delete (navigator as { share?: unknown }).share;
  });
});

describe('Android Back on a Settings page (settings-back.ts)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('goes back when nothing covers the page', () => {
    expect(settingsBack()).toBe('back');
  });

  it('closes an open dialog instead of leaving the page', () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('data-state', 'open');
    document.body.appendChild(dialog);
    const keys: string[] = [];
    document.addEventListener('keydown', (e) => keys.push(e.key), { once: true });
    expect(settingsBack()).toBe('closed');
    expect(keys).toEqual(['Escape']);
  });

  it('hands on while the app lock covers the page, even with a dialog open behind it', () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('data-state', 'open');
    const lock = document.createElement('div');
    lock.setAttribute('data-app-lock-layer', '');
    document.body.append(dialog, lock);
    expect(settingsBack()).toBe('pass');
  });
});
