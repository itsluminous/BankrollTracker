/**
 * The refresh credential resolver end to end: productionRefreshDeps with the
 * app's vault, the real vault code (WebCrypto), an in-memory Supabase
 * stand-in whose bank_logins rows hold SYNTHETIC credentials encrypted by
 * that vault, the real PNB and HDFC adapters on the engine's fake host, and
 * the refresh controller and dialog. Nothing contacts Supabase or a bank:
 * blockNetwork() fails any attempt.
 *
 * Uses only APIs that existed before the resolver was wired, so the same
 * file shows that the old wiring (lockedVault) could not fill a login.
 */
import * as React from 'react';
import { act, render, renderHook, screen } from '@testing-library/react';
import { FakeClock, MemoryResultSink, type LoginMode, type SecretRef, type SecretResolver } from '@/lib/refresh';
import { pnbAdapter } from '@/lib/refresh/adapters/pnb';
import { hdfcAdapter } from '@/lib/refresh/adapters/hdfc';
import { blockNetwork } from '@/lib/refresh/testing/network-guard';
import type { FakeHost } from '@/lib/refresh/testing/fake-host';
import { pnbHost, SEL as PNB_SEL } from '@/lib/refresh/testing/pnb-scenario';
import { hdfcHost, hdfcPerson, SEL as HDFC_SEL } from '@/lib/refresh/testing/hdfc-scenario';
import { SENTINEL } from '@/lib/refresh/testing/scenario';
import { POLICY_STORAGE_KEY } from '@/lib/refresh-ui/local-policy-store';
import { createVault, toBankLoginSecretColumns, type UnlockedVault } from '@/lib/vault';
import { UnlockedVault as UnlockedVaultClass } from '@/lib/vault/vault';
import { productionRefreshDeps } from '../production-deps';
import type { RefreshDeps, RefreshPlatform } from '../deps';
import { fakeSupabase, type FakeSupabase } from '../testing/fake-supabase';
import { TestBankPage } from '../testing/test-deps';
import { useRefreshController, type RefreshController } from '@/hooks/use-refresh-controller';
import '@/lib/i18n';
import { RefreshDialog } from '@/components/refresh/refresh-dialog';

blockNetwork();

const USER = '0f0e0d0c-0b0a-4908-8706-050403020100';
const PASSPHRASE = 'synthetic test vault passphrase';
const PNB_A = 'aaaaaaaa-1111-4111-8111-00000000000a';
const PNB_B = 'aaaaaaaa-1111-4111-8111-00000000000b';
const HDFC_A = 'aaaaaaaa-2222-4222-8222-00000000000a';
const OTHER = { username: 'SYNTH-OTHER-USER-41', password: 'SYNTH-OTHER-PASS-77' };

type Creds = { username: string; password: string };
type Resolved = { bankLoginId: string; field: string; value: string };

let vault: UnlockedVault;
let record: Awaited<ReturnType<typeof createVault>>['record'];

beforeAll(async () => {
  ({ vault, record } = await createVault(USER, PASSPHRASE));
});

/** A fresh unlocked vault on the same key record (lock() is final for a vault object). */
async function freshVault(): Promise<UnlockedVault> {
  const { unlockVault } = await import('@/lib/vault');
  return unlockVault(USER, record, PASSPHRASE);
}

async function seedLogin(sb: FakeSupabase, id: string, bank: 'PNB' | 'HDFC', creds: Creds, loginMode: LoginMode, sortOrder: number) {
  const u = await vault.encryptField(id, 'username', creds.username);
  const p = await vault.encryptField(id, 'password', creds.password);
  sb.tables.bank_logins.push({ id, bank, holder_name: `Holder ${sortOrder}`, ...toBankLoginSecretColumns(u, p), login_mode: loginMode, sort_order: sortOrder });
  const acc = (n: number, kind: string, last4: string, hasFds: boolean) => ({ id: `${id.slice(0, 24)}${String(sortOrder * 10 + n).padStart(12, '0')}`, bank_login_id: id, kind, account_last4: last4, has_fds: hasFds });
  if (bank === 'PNB') sb.tables.bank_accounts.push(acc(1, 'savings', '1234', true), acc(2, 'current', '5678', false));
  else sb.tables.bank_accounts.push(acc(1, 'savings', '1234', true), acc(2, 'savings', '5678', false), acc(3, 'current', '9012', false));
}

interface Rig {
  clock: FakeClock;
  sb: FakeSupabase;
  deps: RefreshDeps;
  hosts: FakeHost[];
  resolved: Resolved[];
  unlockCalls: number;
  sink: MemoryResultSink;
}

/**
 * Production deps. `createHost` gets the resolver the deps produced and the
 * fake host fills with exactly that one; a recording wrapper notes what each
 * fill received, for the assertions only.
 */
function rig(o: { bank: 'PNB' | 'HDFC'; unlock: () => Promise<UnlockedVault>; hdfcPerson?: boolean }): Rig {
  const clock = new FakeClock(Date.UTC(2026, 11, 5, 4, 0, 0));
  const sb = fakeSupabase(() => clock.now());
  const hosts: FakeHost[] = [];
  const resolved: Resolved[] = [];
  const sink = new MemoryResultSink();
  const r: Rig = { clock, sb, deps: undefined as unknown as RefreshDeps, hosts, resolved, unlockCalls: 0, sink };
  const platform: RefreshPlatform = {
    device: 'Test device',
    adapters: [o.bank === 'PNB' ? pnbAdapter : hdfcAdapter],
    createHost: (secrets: SecretResolver) => {
      const recording: SecretResolver = {
        async resolve(ref: SecretRef, signal?: AbortSignal) {
          resolving++;
          let value: string;
          try {
            value = await secrets.resolve(ref, signal);
          } finally {
            resolving--;
          }
          resolved.push({ bankLoginId: ref.bankLoginId, field: ref.field, value });
          return value;
        },
      };
      const ids = sb.tables.bank_logins.map((l) => l.id as string);
      const h = o.bank === 'PNB' ? pnbHost(clock, { secrets: recording, otp: false, popup: false }, ids) : hdfcHost(clock, { secrets: recording, proceedHere: false, otp: false, landing: 'dashboard' }, ids);
      if (o.hdfcPerson) hdfcPerson(clock, h, { typesCredentials: false, tapsSignIn: true, typesOtp: false });
      hosts.push(h);
      return h;
    },
    BankPage: TestBankPage,
  };
  const vaultOpt = {
    requestUnlock: async () => {
      r.unlockCalls++;
      return o.unlock();
    },
  };
  // `vault` is the new option; the old productionRefreshDeps ignored it and used lockedVault.
  // The fake clock drives the engine too (production uses the system clock).
  r.deps = { ...productionRefreshDeps({ client: sb.client, sink, platform, vault: vaultOpt } as Parameters<typeof productionRefreshDeps>[0]), clock };
  return r;
}

type R = { current: RefreshController };
const phase = (r: R) => r.current.state.phase;
const viewOf = (r: R) => (r.current.state.phase === 'running' || r.current.state.phase === 'finished' ? r.current.state.view : null);
const answerPrompts = (r: R) => () => {
  const p = viewOf(r)?.prompt;
  if (p && p.inApp) r.current.answer(p.stepId, p.kind === 'otp' ? SENTINEL.otp : SENTINEL.captcha);
};
const flush = () => new Promise((res) => setTimeout(res, 0));

/** Advances the fake clock until `until()`; waits real time when only WebCrypto is pending. */
let debugState: () => unknown = () => null;
/**
 * Resolves still in flight (the fake Supabase read and the real WebCrypto decrypt). The fake clock
 * must not jump past them: hdfcPerson polls the page on clock.sleep and would tap Sign in between the
 * username and password fills, which no real person can do in the milliseconds a decrypt takes.
 */
let resolving = 0;
async function drive(clock: FakeClock, until: () => boolean, onTick?: () => void): Promise<void> {
  let idle = 0;
  for (let i = 0; i < 20_000; i++) {
    await act(async () => {
      await flush();
    });
    onTick?.();
    if (until()) return;
    let advanced = false;
    await act(async () => {
      advanced = resolving === 0 && clock.advanceToNext();
      await flush();
    });
    if (advanced) {
      idle = 0;
      continue;
    }
    await act(async () => {
      await new Promise((res) => setTimeout(res, 5));
    });
    onTick?.();
    if (until()) return;
    if (++idle > 400) throw new Error(`drive: stuck with no timers: ${JSON.stringify(debugState())}`);
  }
  throw new Error('drive: too many steps');
}

async function startRun(r: Rig, hook: R, onTick?: () => void) {
  debugState = () => ({ phase: phase(hook), rows: viewOf(hook)?.rows.map((x) => [x.bankLoginId, x.steps.map((st) => [st.kind, st.status, st.errorCode])]), prompt: viewOf(hook)?.prompt, url: r.hosts[0]?.currentUrl });
  await act(() => hook.current.open());
  expect(hook.current.state).toMatchObject({ phase: 'ready' });
  act(() => {
    void hook.current.start('full');
  });
  await drive(r.clock, () => phase(hook) === 'finished' || (phase(hook) === 'ready' && hook.current.state.phase === 'ready' && hook.current.state.locked), () => {
    answerPrompts(hook)();
    onTick?.();
  });
}

const fillsOf = (hosts: FakeHost[]) =>
  hosts.flatMap((h) => h.log.filter((a): a is { op: 'fill'; url: string; selector: string; value: string } => a.op === 'fill'));

const loginStep = (hook: R, id: string) => viewOf(hook)?.summary?.steps.find((s) => s.bankLoginId === id && s.kind === 'login');

// The device's attempt ledger lives in localStorage: each test starts with none.
beforeEach(() => {
  window.localStorage.clear();
  resolving = 0;
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('refresh credentials from the vault (production deps)', () => {
  it('PNB auto: the run asks for the vault, decrypts each field at its fill, and logs in with the right values in the right fields', async () => {
    const r = rig({ bank: 'PNB', unlock: freshVault });
    await seedLogin(r.sb, PNB_A, 'PNB', { username: SENTINEL.username, password: SENTINEL.password }, 'auto', 0);
    const decrypt = jest.spyOn(UnlockedVaultClass.prototype, 'decryptField');
    const { result } = renderHook(() => useRefreshController(r.deps));
    await startRun(r, result);

    expect(phase(result)).toBe('finished');
    expect(r.unlockCalls).toBe(1);
    expect(loginStep(result, PNB_A)).toMatchObject({ status: 'done' });
    expect(viewOf(result)?.summary?.status).toBe('done');
    expect(r.sink.saves.map((s) => s.accountId).length).toBe(2);
    // Each fill got exactly its own field, decrypted once, at that fill.
    expect(r.resolved).toEqual([
      { bankLoginId: PNB_A, field: 'username', value: SENTINEL.username },
      { bankLoginId: PNB_A, field: 'password', value: SENTINEL.password },
    ]);
    expect(fillsOf(r.hosts).filter((f) => f.selector === PNB_SEL.userId || f.selector === PNB_SEL.password).map((f) => f.selector)).toEqual([PNB_SEL.userId, PNB_SEL.password]);
    expect(decrypt).toHaveBeenCalledTimes(2);
    expect(decrypt.mock.calls.map((c) => [c[0], c[1]])).toEqual([[PNB_A, 'username'], [PNB_A, 'password']]);

    // No plain value anywhere outside the bank page: controller state, run store, writes, localStorage, host log.
    const outside = JSON.stringify([result.current.state, result.current.logins, r.sb.tables.refresh_runs, r.sb.tables.refresh_steps, r.sb.writes, { ...window.localStorage }, r.hosts.map((h) => h.log)]);
    expect(outside).not.toContain(SENTINEL.username);
    expect(outside).not.toContain(SENTINEL.password);
  });

  it('user_types: no unlock is asked and nothing is decrypted; the person logs in on the page', async () => {
    const r = rig({ bank: 'PNB', unlock: freshVault });
    await seedLogin(r.sb, PNB_A, 'PNB', { username: SENTINEL.username, password: SENTINEL.password }, 'user_types', 0);
    const decrypt = jest.spyOn(UnlockedVaultClass.prototype, 'decryptField');
    const { result } = renderHook(() => useRefreshController(r.deps));
    await act(() => result.current.open());
    act(() => {
      void result.current.start('full');
    });
    let personStarted = false;
    await drive(r.clock, () => phase(result) === 'finished' || (result.current.state.phase === 'ready' && result.current.state.locked), () => {
      const h = r.hosts[0];
      if (h && !personStarted) {
        personStarted = true;
        // The person types the credentials and the CAPTCHA and taps, as in user_types.
        const on = (part: string) => new RegExp(`fx=[dm]-${part}`).test(h.currentUrl);
        const loop = () => void r.clock.sleep(2000).then(() => {
          if (on('landing')) h.userClick(PNB_SEL.retailLink);
          else if (on('userid')) {
            h.userType(PNB_SEL.userId, SENTINEL.username);
            h.userClick(PNB_SEL.userIdSubmit);
          } else if (on('password')) {
            h.userType(PNB_SEL.password, SENTINEL.password);
            h.userType(PNB_SEL.captcha, SENTINEL.captcha);
            h.userClick(PNB_SEL.loginSubmit);
          }
          loop();
        });
        loop();
      }
    });
    expect(phase(result)).toBe('finished');
    expect(r.unlockCalls).toBe(0);
    expect(decrypt).not.toHaveBeenCalled();
    expect(r.resolved).toEqual([]);
    expect(fillsOf(r.hosts).filter((f) => f.selector === PNB_SEL.userId || f.selector === PNB_SEL.password)).toEqual([]);
    expect(loginStep(result, PNB_A)).toMatchObject({ status: 'done' });
  });

  it.each([
    ['a changed ciphertext byte', (row: Record<string, unknown>) => {
      const hex = row.password_ct as string;
      const last = hex.slice(-2) === '00' ? '01' : '00';
      row.password_ct = hex.slice(0, -2) + last;
    }],
    ['another key version in the header', (row: Record<string, unknown>) => {
      const hex = row.password_ct as string;
      row.password_ct = `\\x02${hex.slice(4)}`;
    }],
    ["another login's ciphertext (AAD bound to the other row)", (row: Record<string, unknown>, other: Record<string, unknown>) => {
      row.password_ct = other.password_ct;
      row.password_iv = other.password_iv;
    }],
    ['the username ciphertext moved into the password column (AAD bound to the field)', (row: Record<string, unknown>) => {
      row.password_ct = row.username_ct;
      row.password_iv = row.username_iv;
    }],
  ])('%s: the login fails with credentials_unreadable, the password is never filled and nothing else is tried', async (_name, tamper) => {
    const r = rig({ bank: 'PNB', unlock: freshVault });
    await seedLogin(r.sb, PNB_A, 'PNB', { username: SENTINEL.username, password: SENTINEL.password }, 'auto', 0);
    await seedLogin(r.sb, PNB_B, 'PNB', OTHER, 'user_types', 1);
    const [rowA, rowB] = r.sb.tables.bank_logins;
    tamper(rowA, rowB);
    const { result } = renderHook(() => useRefreshController(r.deps));
    await startRun(r, result);
    expect(phase(result)).toBe('finished');
    expect(loginStep(result, PNB_A)).toMatchObject({ status: 'failed', errorCode: 'credentials_unreadable' });
    expect(r.resolved).toEqual([{ bankLoginId: PNB_A, field: 'username', value: SENTINEL.username }]);
    expect(fillsOf(r.hosts).some((f) => f.selector === PNB_SEL.password)).toBe(false);
    expect(JSON.stringify(r.resolved)).not.toContain(OTHER.password);
    const stored = r.sb.tables.refresh_steps.find((s) => s.bank_login_id === PNB_A && s.kind === 'login');
    expect(stored?.error_code).toBe('credentials_unreadable');
  });

  it('an unreadable password counts no submit on this device: later runs still try the login instead of blocking it', async () => {
    const r = rig({ bank: 'PNB', unlock: freshVault });
    await seedLogin(r.sb, PNB_A, 'PNB', { username: SENTINEL.username, password: SENTINEL.password }, 'auto', 0);
    const [rowA] = r.sb.tables.bank_logins;
    const hex = rowA.password_ct as string;
    rowA.password_ct = hex.slice(0, -2) + (hex.slice(-2) === '00' ? '01' : '00');
    // More runs than PNB's refused-submit limit allows: each would count one phantom submit otherwise.
    for (let run = 0; run < 4; run++) {
      const { result, unmount } = renderHook(() => useRefreshController(r.deps));
      await startRun(r, result);
      expect(phase(result)).toBe('finished');
      expect(loginStep(result, PNB_A)).toMatchObject({ status: 'failed', errorCode: 'credentials_unreadable' });
      unmount();
    }
    expect(fillsOf(r.hosts).some((f) => f.selector === PNB_SEL.password)).toBe(false);
    // This device's ledger holds no refused submit. Another device reading these failed steps from
    // history still counts each one (attempts.ts, fail closed): it cannot tell whether a password went in.
    const stored = JSON.parse(window.localStorage.getItem(POLICY_STORAGE_KEY) ?? '{}');
    expect(stored.attempts?.[PNB_A]?.refusedSubmits).toBe(0);
  });

  it('locking the vault mid-run stops every later fill, and the dialog says so', async () => {
    const r = rig({ bank: 'PNB', unlock: freshVault });
    await seedLogin(r.sb, PNB_A, 'PNB', { username: SENTINEL.username, password: SENTINEL.password }, 'auto', 0);
    await seedLogin(r.sb, PNB_B, 'PNB', { username: SENTINEL.username, password: SENTINEL.password }, 'auto', 1);
    let unlocked: UnlockedVault | null = null;
    r.deps = {
      ...productionRefreshDeps({
      client: r.sb.client,
      sink: r.sink,
      platform: r.deps.platform,
      vault: {
        requestUnlock: async () => {
          r.unlockCalls++;
          unlocked = await freshVault();
          return unlocked;
        },
      },
      } as Parameters<typeof productionRefreshDeps>[0]),
      clock: r.clock,
    };
    let ctl: RefreshController | null = null;
    function Harness() {
      const c = useRefreshController(r.deps);
      ctl = c;
      return <RefreshDialog open onOpenChange={() => undefined} controller={c} platform={r.deps.platform} clock={r.clock} onAddByHand={() => undefined} />;
    }
    render(<Harness />);
    const hook: R = { get current() { return ctl!; } };
    await drive(r.clock, () => phase(hook) === 'ready');
    act(() => {
      void hook.current.start('full');
    });
    let locked = false;
    await drive(r.clock, () => phase(hook) === 'finished', () => {
      answerPrompts(hook)();
      // Lock once login A has logged in (its balance steps then read without any fill).
      if (!locked && viewOf(hook)?.rows.find((row) => row.bankLoginId === PNB_A)?.steps.find((st) => st.kind === 'login')?.status === 'done') {
        locked = true;
        act(() => unlocked!.lock());
      }
    });
    expect(locked).toBe(true);
    expect(loginStep(hook, PNB_A)).toMatchObject({ status: 'done' });
    expect(loginStep(hook, PNB_B)).toMatchObject({ status: 'failed', errorCode: 'vault_locked' });
    expect(viewOf(hook)?.summary?.steps.filter((st) => st.bankLoginId === PNB_A).every((st) => st.status === 'done')).toBe(true);
    // Login A's reads went on after the lock; login B got no value at all.
    expect(r.resolved.filter((x) => x.bankLoginId === PNB_B)).toEqual([]);
    expect(fillsOf(r.hosts).filter((f) => f.selector === PNB_SEL.userId).length).toBe(1);
    expect(hook.current.vaultLocked).toBe(true);
    expect(screen.getByTestId('vault-locked-run')).toHaveTextContent(/vault was locked during this refresh/i);
  });

  it('two logins of the same bank each get only their own credentials', async () => {
    const r = rig({ bank: 'PNB', unlock: freshVault });
    await seedLogin(r.sb, PNB_A, 'PNB', { username: SENTINEL.username, password: SENTINEL.password }, 'auto', 0);
    await seedLogin(r.sb, PNB_B, 'PNB', OTHER, 'auto', 1);
    const { result } = renderHook(() => useRefreshController(r.deps));
    await startRun(r, result);
    expect(phase(result)).toBe('finished');
    expect(r.unlockCalls).toBe(1);
    expect(loginStep(result, PNB_A)).toMatchObject({ status: 'done' });
    // The synthetic PNB pages accept only the sentinel user, so B's own (other) user ID is refused there.
    expect(loginStep(result, PNB_B)?.status).toBe('failed');
    const a = r.resolved.filter((x) => x.bankLoginId === PNB_A);
    const b = r.resolved.filter((x) => x.bankLoginId === PNB_B);
    expect(a).toEqual([
      { bankLoginId: PNB_A, field: 'username', value: SENTINEL.username },
      { bankLoginId: PNB_A, field: 'password', value: SENTINEL.password },
    ]);
    expect(b.length).toBeGreaterThan(0);
    for (const x of b) expect(x.value).toBe(OTHER[x.field as 'username' | 'password']);
  });

  it('HDFC autofill: the app fills its username and password, the person taps Login', async () => {
    const r = rig({ bank: 'HDFC', unlock: freshVault, hdfcPerson: true });
    await seedLogin(r.sb, HDFC_A, 'HDFC', { username: SENTINEL.username, password: SENTINEL.password }, 'autofill', 0);
    const { result } = renderHook(() => useRefreshController(r.deps));
    await startRun(r, result);
    expect(phase(result)).toBe('finished');
    expect(loginStep(result, HDFC_A)).toMatchObject({ status: 'done' });
    expect(r.resolved).toEqual([
      { bankLoginId: HDFC_A, field: 'username', value: SENTINEL.username },
      { bankLoginId: HDFC_A, field: 'password', value: SENTINEL.password },
    ]);
    expect(fillsOf(r.hosts).filter((f) => f.selector === HDFC_SEL.username || f.selector === HDFC_SEL.password).map((f) => f.selector)).toEqual([HDFC_SEL.username, HDFC_SEL.password]);
  });

  it('closing the unlock prompt starts no run and decrypts nothing', async () => {
    const r = rig({ bank: 'PNB', unlock: async () => Promise.reject(new Error('cancelled')) });
    await seedLogin(r.sb, PNB_A, 'PNB', { username: SENTINEL.username, password: SENTINEL.password }, 'auto', 0);
    const decrypt = jest.spyOn(UnlockedVaultClass.prototype, 'decryptField');
    const { result } = renderHook(() => useRefreshController(r.deps));
    await startRun(r, result);
    expect(result.current.state).toMatchObject({ phase: 'ready', locked: true });
    expect(r.unlockCalls).toBe(1);
    expect(r.hosts).toHaveLength(0);
    expect(decrypt).not.toHaveBeenCalled();
  });
});
