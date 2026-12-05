import type { SupabaseClient } from '@supabase/supabase-js';
import {
  BANK_LOGIN_COLUMNS,
  byteaToBytes,
  bytesToBytea,
  createRefreshRun,
  getLatestRunForDate,
  getVaultKey,
  insertBankLogin,
  insertRefreshSteps,
  listBankAccounts,
  listBankLogins,
  saveVaultKey,
  updateRefreshStep,
  upsertDailySnapshot,
} from '../bank-refresh-repo';
import type { SnapshotAccountInput } from '../bank-refresh-types';

type Call = { method: string; args: unknown[] };
type Result = { data: unknown; error: unknown };

/**
 * A stand-in for the Supabase client that records every call. Query builders
 * are chainable and resolve to `result` when awaited.
 */
function fakeClient(result: Result) {
  const calls: Call[] = [];
  const builder: object = new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop === 'symbol') return undefined;
        if (prop === 'then') {
          return (resolve: (r: Result) => unknown, reject: (e: unknown) => unknown) =>
            Promise.resolve(result).then(resolve, reject);
        }
        return (...args: unknown[]) => {
          calls.push({ method: prop, args });
          return builder;
        };
      },
    },
  );
  const client = {
    from: (table: string) => {
      calls.push({ method: 'from', args: [table] });
      return builder;
    },
    rpc: async (name: string, args: unknown) => {
      calls.push({ method: 'rpc', args: [name, args] });
      return result;
    },
  };
  return { client: client as unknown as SupabaseClient, calls };
}

const bytes = (n: number, fill: number) => new Uint8Array(n).fill(fill);

const account = (over: Partial<SnapshotAccountInput> = {}): SnapshotAccountInput => ({
  holderName: 'Synthetic Holder',
  bankName: 'TESTBANK',
  accountNumber: '00001111',
  balancePaise: 150000,
  ...over,
});

describe('bytea helpers', () => {
  it('round-trips bytes through the \\x hex form', () => {
    const b = new Uint8Array([0, 1, 15, 16, 171, 255]);
    const hex = bytesToBytea(b);
    expect(hex).toBe('\\x00010f10abff');
    expect(Array.from(byteaToBytes(hex))).toEqual(Array.from(b));
    expect(byteaToBytes('\\x').length).toBe(0);
  });

  it('decodes upper-case hex', () => {
    expect(Array.from(byteaToBytes('\\xABFF'))).toEqual([171, 255]);
  });

  it('rejects text that is not \\x hex', () => {
    expect(() => byteaToBytes('00ff')).toThrow();
    expect(() => byteaToBytes('\\x0')).toThrow();
    expect(() => byteaToBytes('\\xzz')).toThrow();
  });
});

describe('upsertDailySnapshot', () => {
  const okResult = {
    data: {
      daily_record_id: 'rec-1',
      accounts: [{ account_id: 'acc-1', bank_account_id: null, source: 'refresh' }],
    },
    error: null,
  };

  it('calls the RPC with snake_case arguments and maps the result', async () => {
    const { client, calls } = fakeClient(okResult);
    const result = await upsertDailySnapshot(client, '2026-12-05', [
      account({ bankAccountId: '11111111-2222-4333-8444-555555555555', fds: [{ principalPaise: 70000, maturityDate: '2027-06-01' }] }),
    ]);
    expect(calls).toEqual([
      {
        method: 'rpc',
        args: [
          'upsert_daily_snapshot',
          {
            p_date: '2026-12-05',
            p_accounts: [
              {
                bank_account_id: '11111111-2222-4333-8444-555555555555',
                holder_name: 'Synthetic Holder',
                bank_name: 'TESTBANK',
                account_number: '00001111',
                balance_paise: 150000,
                fds: [{ principal_paise: 70000, maturity_date: '2027-06-01' }],
              },
            ],
          },
        ],
      },
    ]);
    expect(result).toEqual({
      dailyRecordId: 'rec-1',
      accounts: [{ accountId: 'acc-1', bankAccountId: null, source: 'refresh' }],
    });
  });

  it('omits the fds key when fds is absent, and sends [] when it is empty', async () => {
    const { client, calls } = fakeClient(okResult);
    await upsertDailySnapshot(client, '2026-12-05', [account(), account({ accountNumber: '2', fds: [] })]);
    const [, args] = calls[0].args as [string, { p_accounts: Array<Record<string, unknown>> }];
    expect('fds' in args.p_accounts[0]).toBe(false);
    expect(args.p_accounts[1].fds).toEqual([]);
    expect(args.p_accounts[0].bank_account_id).toBeNull();
  });

  it.each([
    ['a malformed date', '05-12-2026', [account()]],
    ['an impossible date', '2026-02-30', [account()]],
    ['year zero', '0000-01-01', [account()]],
    ['an empty list', '2026-12-05', []],
    ['more than 50 accounts', '2026-12-05', Array.from({ length: 51 }, () => account())],
    ['a fractional paise balance', '2026-12-05', [account({ balancePaise: 12.5 })]],
    ['a missing bank name', '2026-12-05', [account({ bankName: '  ' })]],
    ['a holder name over 200 characters', '2026-12-05', [account({ holderName: 'x'.repeat(201) })]],
    ['a bad bankAccountId', '2026-12-05', [account({ bankAccountId: 'not-a-uuid' })]],
    ['a bad FD date', '2026-12-05', [account({ fds: [{ principalPaise: 1, maturityDate: '2027-13-01' }] })]],
    ['a negative FD principal', '2026-12-05', [account({ fds: [{ principalPaise: -1, maturityDate: '2027-01-01' }] })]],
    ['the same account twice', '2026-12-05', [account(), account({ bankName: 'testbank', balancePaise: 1 })]],
    [
      'the same link twice',
      '2026-12-05',
      [
        account({ bankAccountId: '11111111-2222-4333-8444-555555555555' }),
        account({ bankAccountId: '11111111-2222-4333-8444-555555555555', accountNumber: '2' }),
      ],
    ],
  ])('rejects %s before any call', async (_label, date, accounts) => {
    const { client, calls } = fakeClient(okResult);
    await expect(upsertDailySnapshot(client, date as string, accounts as SnapshotAccountInput[])).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it('accepts a date before 1970', async () => {
    const { client, calls } = fakeClient(okResult);
    await upsertDailySnapshot(client, '0099-03-01', [account()]);
    expect(calls).toHaveLength(1);
  });

  it('rejects a payload over the size cap before any call', async () => {
    const { client, calls } = fakeClient(okResult);
    const fds = Array.from({ length: 100 }, () => ({ principalPaise: 1, maturityDate: '2027-01-01' }));
    const big = Array.from({ length: 50 }, (_, i) =>
      account({ accountNumber: String(i), holderName: '\u0939'.repeat(200), fds }),
    );
    await expect(upsertDailySnapshot(client, '2026-12-05', big)).rejects.toThrow('larger than');
    expect(calls).toHaveLength(0);
  });

  it('trims only spaces, as the database does', async () => {
    const { client, calls } = fakeClient(okResult);
    await expect(upsertDailySnapshot(client, '2026-12-05', [account({ bankName: '\t' })])).resolves.toBeDefined();
    await expect(
      upsertDailySnapshot(client, '2026-12-05', [account(), account({ accountNumber: '00001111\u00a0' })]),
    ).resolves.toBeDefined();
    expect(calls).toHaveLength(2);
  });

  it('does not echo submitted values in validation errors', async () => {
    const { client } = fakeClient(okResult);
    await expect(
      upsertDailySnapshot(client, '2026-12-05', [account({ accountNumber: '9876543210', balancePaise: 1.5 })]),
    ).rejects.toThrow(expect.objectContaining({ message: expect.not.stringContaining('9876543210') }));
  });

  it('throws when the RPC returns no result', async () => {
    const { client } = fakeClient({ data: null, error: null });
    await expect(upsertDailySnapshot(client, '2026-12-05', [account()])).rejects.toThrow('no result');
  });

  it('throws the Supabase error', async () => {
    const err = { message: 'boom', code: '22023' };
    const { client } = fakeClient({ data: null, error: err });
    await expect(upsertDailySnapshot(client, '2026-12-05', [account()])).rejects.toBe(err);
  });
});

describe('bank logins', () => {
  const row = {
    id: 'login-1',
    bank: 'PNB',
    holder_name: 'Synthetic Holder',
    username_ct: bytesToBytea(bytes(20, 1)),
    username_iv: bytesToBytea(bytes(12, 2)),
    password_ct: bytesToBytea(bytes(20, 3)),
    password_iv: bytesToBytea(bytes(12, 4)),
    login_mode: 'user_types',
    sort_order: 0,
  };

  it('lists logins selecting only the expected columns', async () => {
    const { client, calls } = fakeClient({ data: [row], error: null });
    const logins = await listBankLogins(client);
    expect(calls[0]).toEqual({ method: 'from', args: ['bank_logins'] });
    expect(calls[1]).toEqual({ method: 'select', args: [BANK_LOGIN_COLUMNS] });
    expect(BANK_LOGIN_COLUMNS.split(',').sort()).toEqual(
      [
        'id', 'bank', 'holder_name', 'username_ct', 'username_iv', 'password_ct',
        'password_iv', 'login_mode', 'sort_order',
      ].sort(),
    );
    expect(logins[0].passwordCt).toEqual(bytes(20, 3));
    expect(logins[0].usernameIv).toEqual(bytes(12, 2));
  });

  it('inserts ciphertext as bytea and never sends user_id', async () => {
    const { client, calls } = fakeClient({ data: row, error: null });
    await insertBankLogin(client, {
      bank: 'PNB',
      holderName: 'Synthetic Holder',
      usernameCt: bytes(20, 1),
      usernameIv: bytes(12, 2),
      passwordCt: bytes(20, 3),
      passwordIv: bytes(12, 4),
    });
    const insert = calls.find((c) => c.method === 'insert');
    const payload = insert?.args[0] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('user_id');
    expect(payload.password_ct).toBe(bytesToBytea(bytes(20, 3)));
    expect(Object.keys(payload).some((k) => /^(username|password)$/.test(k))).toBe(false);
  });

  it.each([
    ['a short IV', { passwordIv: bytes(8, 4) }],
    ['a long IV', { passwordIv: bytes(16, 4) }],
    ['an empty holder name', { holderName: ' ' }],
    ['a short ciphertext', { usernameCt: bytes(16, 1) }],
    ['the same IV for username and password', { passwordIv: bytes(12, 2) }],
    ['an oversized ciphertext', { passwordCt: bytes(1025, 3) }],
    ['an unknown bank', { bank: 'SBI' as unknown as 'PNB' }],
  ])('rejects %s before any call', async (_label, over) => {
    const { client, calls } = fakeClient({ data: row, error: null });
    await expect(
      insertBankLogin(client, {
        bank: 'PNB',
        holderName: 'Synthetic Holder',
        usernameCt: bytes(20, 1),
        usernameIv: bytes(12, 2),
        passwordCt: bytes(20, 3),
        passwordIv: bytes(12, 4),
        ...over,
      }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});

describe('bank accounts', () => {
  it('lists bank accounts and maps them', async () => {
    const { client, calls } = fakeClient({
      data: [{ id: 'ba1', bank_login_id: 'l1', kind: 'savings', account_last4: '1111', has_fds: true }],
      error: null,
    });
    expect(await listBankAccounts(client)).toEqual([
      { id: 'ba1', bankLoginId: 'l1', kind: 'savings', accountLast4: '1111', hasFds: true },
    ]);
    expect(calls[0]).toEqual({ method: 'from', args: ['bank_accounts'] });
  });

  it('throws the Supabase error', async () => {
    const err = { message: 'denied' };
    const { client } = fakeClient({ data: null, error: err });
    await expect(listBankAccounts(client)).rejects.toBe(err);
  });
});

describe('vault key', () => {
  const row = {
    user_id: 'u1',
    kdf: 'pbkdf2-sha256',
    iterations: 600000,
    salt: bytesToBytea(bytes(16, 9)),
    wrapped_dek: bytesToBytea(bytes(49, 8)),
    wrap_iv: bytesToBytea(bytes(12, 7)),
    created_at: '2026-12-05T00:00:00Z',
    rotated_at: null,
  };

  it('returns null when no vault key exists', async () => {
    const { client, calls } = fakeClient({ data: null, error: null });
    expect(await getVaultKey(client)).toBeNull();
    expect(calls.map((c) => c.method)).toEqual(['from', 'select', 'maybeSingle']);
  });

  it('saves without user_id and decodes the stored key', async () => {
    const { client, calls } = fakeClient({ data: row, error: null });
    const key = await saveVaultKey(client, { salt: bytes(16, 9), wrappedDek: bytes(49, 8), wrapIv: bytes(12, 7) });
    const payload = calls.find((c) => c.method === 'insert')?.args[0] as Record<string, unknown>;
    expect(payload).not.toHaveProperty('user_id');
    expect(key.wrappedDek).toEqual(bytes(49, 8));
  });

  it.each([
    ['a short salt', { salt: bytes(8, 9) }],
    ['a short wrapped key', { wrappedDek: bytes(16, 8) }],
    ['a wrong-size IV', { wrapIv: bytes(16, 7) }],
  ])('refuses %s before any call', async (_label, over) => {
    const { client, calls } = fakeClient({ data: row, error: null });
    await expect(
      saveVaultKey(client, { salt: bytes(16, 9), wrappedDek: bytes(49, 8), wrapIv: bytes(12, 7), ...over }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it('refuses fewer than 600000 iterations', async () => {
    const { client, calls } = fakeClient({ data: row, error: null });
    await expect(
      saveVaultKey(client, { salt: bytes(16, 9), wrappedDek: bytes(49, 8), wrapIv: bytes(12, 7), iterations: 1000 }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});

describe('refresh runs and steps', () => {
  const runRow = {
    id: 'run-1',
    record_date: '2026-12-05',
    mode: 'retry_failed',
    parent_run_id: 'run-0',
    device: 'android:test',
    status: 'running',
    started_at: '2026-12-05T01:00:00Z',
    finished_at: null,
  };

  it('creates a retry run with its parent and no user_id', async () => {
    const { client, calls } = fakeClient({ data: runRow, error: null });
    const run = await createRefreshRun(client, {
      recordDate: '2026-12-05',
      mode: 'retry_failed',
      parentRunId: 'run-0',
      device: 'android:test',
    });
    expect(calls.find((c) => c.method === 'insert')?.args[0]).toEqual({
      record_date: '2026-12-05',
      mode: 'retry_failed',
      parent_run_id: 'run-0',
      device: 'android:test',
    });
    expect(run.parentRunId).toBe('run-0');
  });

  it('refuses a retry run without a parent and a full run with one', async () => {
    const { client, calls } = fakeClient({ data: runRow, error: null });
    await expect(createRefreshRun(client, { recordDate: '2026-12-05', mode: 'retry_failed', device: 'x' })).rejects.toThrow();
    await expect(
      createRefreshRun(client, { recordDate: '2026-12-05', mode: 'full', parentRunId: 'run-0', device: 'x' }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it('counts device characters as the database does', async () => {
    const { client, calls } = fakeClient({ data: runRow, error: null });
    await createRefreshRun(client, { recordDate: '2026-12-05', mode: 'full', device: '\u{1F4F1}'.repeat(100) });
    expect(calls.find((c) => c.method === 'insert')).toBeDefined();
  });

  it('refuses an empty or over-long device name', async () => {
    const { client, calls } = fakeClient({ data: runRow, error: null });
    await expect(createRefreshRun(client, { recordDate: '2026-12-05', mode: 'full', device: '' })).rejects.toThrow();
    await expect(
      createRefreshRun(client, { recordDate: '2026-12-05', mode: 'full', device: 'x'.repeat(101) }),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it('throws the Supabase error from a run insert', async () => {
    const err = { message: 'denied' };
    const { client } = fakeClient({ data: null, error: err });
    await expect(createRefreshRun(client, { recordDate: '2026-12-05', mode: 'full', device: 'x' })).rejects.toBe(err);
  });

  it('reads the latest run for a day', async () => {
    const { client, calls } = fakeClient({ data: runRow, error: null });
    const run = await getLatestRunForDate(client, '2026-12-05');
    expect(calls.map((c) => c.method)).toEqual(['from', 'select', 'eq', 'order', 'order', 'limit', 'maybeSingle']);
    expect(calls[2].args).toEqual(['record_date', '2026-12-05']);
    expect(calls[3].args).toEqual(['started_at', { ascending: false }]);
    // Same tie-break as listRefreshRuns, so latestRun(d) is listRuns(d, 1)[0].
    expect(calls[4].args).toEqual(['id', { ascending: false }]);
    expect(run?.mode).toBe('retry_failed');
  });

  it('inserts steps, requiring an account for balance and fds steps only', async () => {
    const { client, calls } = fakeClient({ data: [], error: null });
    await insertRefreshSteps(client, [
      { runId: 'run-1', stepOrder: 0, bankLoginId: 'l1', kind: 'login' },
      { runId: 'run-1', stepOrder: 1, bankLoginId: 'l1', bankAccountId: 'a1', kind: 'balance' },
    ]);
    const rows = calls.find((c) => c.method === 'insert')?.args[0] as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => !('user_id' in r))).toBe(true);
    expect(rows.map((r) => [r.step_order, r.retry_of])).toEqual([[0, null], [1, null]]);
    await expect(insertRefreshSteps(client, [{ runId: 'r', stepOrder: 0, bankLoginId: 'l', kind: 'balance' }])).rejects.toThrow();
    await expect(
      insertRefreshSteps(client, [{ runId: 'r', stepOrder: 0, bankLoginId: 'l', bankAccountId: 'a', kind: 'login' }]),
    ).rejects.toThrow();
    for (const stepOrder of [-1, 1.5, 10000]) {
      await expect(insertRefreshSteps(client, [{ runId: 'r', stepOrder, bankLoginId: 'l', kind: 'login' }])).rejects.toThrow('stepOrder');
    }
    await expect(
      insertRefreshSteps(client, [{ runId: 'r', stepOrder: 0, bankLoginId: 'l', kind: 'login', retryOf: 'not-a-uuid' }]),
    ).rejects.toThrow('retryOf');
  });

  it('updates a step and refuses an error code that is not a short code', async () => {
    const stepRow = {
      id: 's1', run_id: 'run-1', bank_login_id: 'l1', bank_account_id: null, kind: 'login',
      status: 'failed', error_code: 'otp_timeout', started_at: null, finished_at: null,
    };
    const { client, calls } = fakeClient({ data: stepRow, error: null });
    const step = await updateRefreshStep(client, 's1', { status: 'failed', errorCode: 'otp_timeout' });
    expect(calls.find((c) => c.method === 'update')?.args[0]).toEqual({ status: 'failed', error_code: 'otp_timeout' });
    expect(calls.find((c) => c.method === 'eq')?.args).toEqual(['id', 's1']);
    expect(step.errorCode).toBe('otp_timeout');
    await updateRefreshStep(client, 's1', { startedAt: 't0', finishedAt: 't1' });
    expect(calls.filter((c) => c.method === 'update').pop()?.args[0]).toEqual({ started_at: 't0', finished_at: 't1' });
    await expect(updateRefreshStep(client, 's1', { errorCode: '<html>Login page</html>' })).rejects.toThrow();
    await expect(updateRefreshStep(client, 's1', {})).rejects.toThrow();
  });
});
