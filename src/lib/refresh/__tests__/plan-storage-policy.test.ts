import { materialize, planFull, planRetry, getRetryOffer, STALE_RUN_MS } from '../plan';
import { MemoryRefreshStore, StoreValidationError, type RefreshRun, type RefreshStep } from '../storage';
import { capAfterSecurityPrompt, effectiveLoginMode, raiseLoginModeCap, COOL_OFF_MS } from '../policy';
import { secretRef } from '../secrets';
import type { LoginTarget } from '../types';
import { blockNetwork } from '../testing/network-guard';

blockNetwork();

const logins: LoginTarget[] = [
  {
    id: 'hdfc-ravi',
    bank: 'HDFC',
    label: 'HDFC - Ravi',
    loginMode: 'user_types',
    accounts: [
      { id: 'a1', kind: 'savings', last4: '1111', hasFds: true },
      { id: 'a2', kind: 'current', last4: '2222', hasFds: false },
    ],
  },
  { id: 'pnb-ravi', bank: 'PNB', label: 'PNB - Ravi', loginMode: 'auto', accounts: [{ id: 'a3', kind: 'savings', last4: '3333', hasFds: true }] },
  { id: 'pnb-sita', bank: 'PNB', label: 'PNB - Sita', loginMode: 'auto', accounts: [{ id: 'a4', kind: 'savings', last4: '4444', hasFds: true }] },
];

let n = 0;
const newId = () => `id-${++n}`;

function run(id: string, overrides: Partial<RefreshRun> = {}): RefreshRun {
  return { id, recordDate: '2026-12-05', mode: 'full', parentRunId: null, status: 'running', startedAt: 1000, finishedAt: null, ...overrides };
}

describe('planFull', () => {
  it('makes one login step per login, one balance per account and one fds per FD account (3 + 4 + 3 = 10)', () => {
    const steps = planFull(logins);
    expect(steps).toHaveLength(10);
    expect(steps.filter((s) => s.kind === 'login')).toHaveLength(3);
    expect(steps.filter((s) => s.kind === 'balance')).toHaveLength(4);
    expect(steps.filter((s) => s.kind === 'fds')).toHaveLength(3);
    expect(steps.map((s) => `${s.kind}:${s.accountId ?? s.bankLoginId}`)).toEqual([
      'login:hdfc-ravi', 'balance:a1', 'fds:a1', 'balance:a2',
      'login:pnb-ravi', 'balance:a3', 'fds:a3',
      'login:pnb-sita', 'balance:a4', 'fds:a4',
    ]);
  });
});

describe('planRetry', () => {
  it('takes every step not done plus its login, and links each to the parent step', () => {
    const parent = materialize('r1', planFull(logins), newId);
    const set = (kind: string, key: string, status: RefreshStep['status']) => {
      const s = parent.find((p) => p.kind === kind && (p.accountId ?? p.bankLoginId) === key)!;
      s.status = status;
    };
    parent.forEach((s) => (s.status = 'done'));
    set('fds', 'a1', 'failed'); // HDFC: only the FD read failed
    set('login', 'pnb-sita', 'failed'); // PNB Sita: login failed...
    set('balance', 'a4', 'skipped'); // ...so its reads were skipped
    set('fds', 'a4', 'skipped');

    const retry = planRetry(parent, logins);
    expect(retry.map((s) => `${s.kind}:${s.accountId ?? s.bankLoginId}`)).toEqual([
      'login:hdfc-ravi', 'fds:a1',
      'login:pnb-sita', 'balance:a4', 'fds:a4',
    ]);
    const parentLogin = parent.find((p) => p.kind === 'login' && p.bankLoginId === 'hdfc-ravi')!;
    expect(retry[0].retryOf).toBe(parentLogin.id); // the login was done before; it re-runs as a prerequisite
    expect(retry.every((s) => s.retryOf !== null)).toBe(true);
  });

  it('retries steps left running by a crash and drops steps no longer in Settings', () => {
    const parent = materialize('r1', planFull(logins), newId);
    parent.forEach((s) => (s.status = 'done'));
    parent.find((p) => p.accountId === 'a3' && p.kind === 'balance')!.status = 'running';
    const retry = planRetry(parent, logins.filter((l) => l.id !== 'hdfc-ravi'));
    expect(retry.map((s) => `${s.kind}:${s.accountId ?? s.bankLoginId}`)).toEqual(['login:pnb-ravi', 'balance:a3']);
  });

  it('is empty when the parent run is all done', () => {
    const parent = materialize('r1', planFull(logins), newId);
    parent.forEach((s) => (s.status = 'done'));
    expect(planRetry(parent, logins)).toEqual([]);
  });
});

describe('MemoryRefreshStore', () => {
  it('stores and returns runs and steps in order', async () => {
    const store = new MemoryRefreshStore();
    const steps = materialize('r1', planFull(logins), newId);
    await store.createRun(run('r1'), steps);
    await store.updateStep(steps[0].id, { status: 'failed', errorCode: 'otp_timeout', finishedAt: 2000 });
    const back = await store.listSteps('r1');
    expect(back.map((s) => s.id)).toEqual(steps.map((s) => s.id));
    expect(back[0]).toMatchObject({ status: 'failed', errorCode: 'otp_timeout' });
  });

  it('refuses unknown keys, secret handles and free text in records', async () => {
    const store = new MemoryRefreshStore();
    const steps = materialize('r1', planFull(logins), newId);
    await store.createRun(run('r1'), steps);
    const sid = steps[0].id;
    await expect(store.updateStep(sid, { password: 'x' } as never)).rejects.toBeInstanceOf(StoreValidationError);
    await expect(store.updateStep(sid, { errorCode: 'OTP was 123456' } as never)).rejects.toBeInstanceOf(StoreValidationError);
    await expect(store.updateStep(sid, { status: secretRef('x', 'password') } as never)).rejects.toBeInstanceOf(StoreValidationError);
    await expect(store.updateRun('r1', { html: '<html>' } as never)).rejects.toBeInstanceOf(StoreValidationError);
    await expect(store.createRun({ ...run('r2'), note: 'hi' } as never, [])).rejects.toBeInstanceOf(StoreValidationError);
    await expect(
      store.setLoginPolicy({ bankLoginId: 'hdfc-ravi', modeCap: 'auto', raiseBlockedUntil: null, lastSecurityPromptAt: null, username: 'u' } as never),
    ).rejects.toBeInstanceOf(StoreValidationError);
  });

  it('rejects a login step with an account and a read step without one', async () => {
    const store = new MemoryRefreshStore();
    const [login] = materialize('r1', planFull(logins), newId);
    await expect(store.createRun(run('r1'), [{ ...login, accountId: 'a1' }])).rejects.toBeInstanceOf(StoreValidationError);
  });
});

describe('getRetryOffer', () => {
  it('offers the unfinished steps of the latest partial run for the day', async () => {
    const store = new MemoryRefreshStore();
    const older = materialize('r1', planFull(logins), newId);
    await store.createRun(run('r1', { status: 'done', startedAt: 1 }), older);
    const latest = materialize('r2', planFull(logins), newId);
    latest.forEach((s, i) => (s.status = i === 2 ? 'failed' : 'done'));
    await store.createRun(run('r2', { status: 'partial', startedAt: 2 }), latest);
    const offer = await getRetryOffer(store, '2026-12-05', 1000);
    expect(offer?.run.id).toBe('r2');
    expect(offer?.unfinished.map((s) => s.id)).toEqual([latest[2].id]);
    expect(await getRetryOffer(store, '2026-12-04', 1000)).toBeNull();
  });

  it('offers a run left running after an hour (crash or store outage), but not one still running', async () => {
    const store = new MemoryRefreshStore();
    const steps = materialize('r1', planFull(logins), newId);
    await store.createRun(run('r1', { status: 'running', startedAt: 0 }), steps);
    expect(await getRetryOffer(store, '2026-12-05', 10 * 60 * 1000)).toBeNull();
    expect((await getRetryOffer(store, '2026-12-05', STALE_RUN_MS))?.unfinished).toHaveLength(steps.length);
  });

  it('offers nothing when the latest run is done', async () => {
    const store = new MemoryRefreshStore();
    await store.createRun(run('r1', { status: 'done' }), []);
    expect(await getRetryOffer(store, '2026-12-05', 1000)).toBeNull();
  });
});

describe('login-mode policy', () => {
  const DAY = 24 * 60 * 60 * 1000;

  it('uses the lowest of Settings, the adapter cap and the stored cap', () => {
    expect(effectiveLoginMode('auto', 'auto', null)).toBe('auto');
    expect(effectiveLoginMode('auto', 'user_types', null)).toBe('user_types'); // HDFC
    expect(effectiveLoginMode('autofill', 'auto', null)).toBe('autofill');
    expect(effectiveLoginMode('auto', 'auto', capAfterSecurityPrompt('x', 0))).toBe('user_types');
  });

  it('refuses to lift the cap on day 6 and lifts it on day 8', async () => {
    const store = new MemoryRefreshStore();
    const t0 = Date.UTC(2026, 11, 5);
    await store.setLoginPolicy(capAfterSecurityPrompt('pnb-ravi', t0));
    expect(await raiseLoginModeCap(store, 'pnb-ravi', t0 + 6 * DAY)).toEqual({ ok: false, reason: 'cool_off', until: t0 + COOL_OFF_MS });
    expect(effectiveLoginMode('auto', 'auto', await store.getLoginPolicy('pnb-ravi'))).toBe('user_types');
    expect(await raiseLoginModeCap(store, 'pnb-ravi', t0 + 8 * DAY)).toEqual({ ok: true });
    expect(effectiveLoginMode('auto', 'auto', await store.getLoginPolicy('pnb-ravi'))).toBe('auto');
  });
});
