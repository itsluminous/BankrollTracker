/**
 * Data access for the bank refresh tables and upsert_daily_snapshot.
 *
 * Every function takes the caller's Supabase client, so it runs as the signed-
 * in user and RLS applies. Inserts never send user_id: the column defaults to
 * auth.uid() and RLS rejects any other value. Reads rely on RLS to return
 * only the caller's rows, so never pass a service-role client. Errors from
 * Supabase are thrown as-is (a constraint error's details can name the key);
 * this module's own validation errors never include the submitted values.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  BankAccount,
  BankAccountRow,
  BankLogin,
  BankLoginRow,
  NewBankLogin,
  NewRefreshRun,
  NewRefreshStep,
  NewVaultKey,
  RefreshRun,
  RefreshRunRow,
  RefreshRunUpdate,
  RefreshStep,
  RefreshStepRow,
  RefreshStepUpdate,
  SnapshotAccountInput,
  UpsertSnapshotResult,
  VaultKey,
  VaultKeyRow,
} from './bank-refresh-types';

export const MAX_SNAPSHOT_ACCOUNTS = 50;
export const MAX_SNAPSHOT_FDS = 100;
export const IV_BYTES = 12;
/** One key-version header byte plus the 16-byte AES-GCM tag. */
export const MIN_CIPHERTEXT_BYTES = 17;
/** Kept below the database's 256 KiB cap on the jsonb text of p_accounts. */
export const MAX_SNAPSHOT_PAYLOAD_BYTES = 200 * 1024;

export const VAULT_KEY_COLUMNS = 'user_id,kdf,iterations,salt,wrapped_dek,wrap_iv,created_at,rotated_at';
export const BANK_LOGIN_COLUMNS =
  'id,bank,holder_name,username_ct,username_iv,password_ct,password_iv,login_mode,sort_order';
export const BANK_ACCOUNT_COLUMNS = 'id,bank_login_id,kind,account_last4,has_fds';
export const REFRESH_RUN_COLUMNS = 'id,record_date,mode,parent_run_id,device,status,started_at,finished_at';
export const REFRESH_STEP_COLUMNS =
  'id,run_id,bank_login_id,bank_account_id,kind,status,error_code,started_at,finished_at';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERROR_CODE_RE = /^[a-z_]{1,40}$/;
const MAX_NAME_CHARS = 200;
const MAX_CIPHERTEXT_BYTES = 1024;

// ---- bytea -----------------------------------------------------------------

/** Encode bytes the way PostgREST accepts bytea: "\x" + hex. */
export function bytesToBytea(bytes: Uint8Array): string {
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return `\\x${hex}`;
}

/** Decode PostgREST's bytea text ("\x" + hex) into bytes. */
export function byteaToBytes(value: string): Uint8Array {
  if (!/^\\x(?:[0-9a-fA-F]{2})*$/.test(value)) {
    throw new Error('Expected bytea in \\x hex form');
  }
  const hex = value.slice(2);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// ---- validation ------------------------------------------------------------

export function isIsoDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (y < 1) return false;
  const dt = new Date(0);
  dt.setUTCFullYear(y, m - 1, d);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Trim spaces only, as Postgres btrim() does by default. */
function trimSpaces(value: string): string {
  return value.replace(/^ +| +$/g, '');
}

function nonEmpty(value: unknown): value is string {
  return typeof value === 'string' && trimSpaces(value).length > 0;
}

function nameOk(value: unknown): value is string {
  return nonEmpty(value) && [...trimSpaces(value)].length <= MAX_NAME_CHARS;
}

/** UTF-8 length of a string, without TextEncoder. */
function utf8Bytes(value: string): number {
  let n = 0;
  for (const ch of value) {
    const cp = ch.codePointAt(0) ?? 0;
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return n;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function checkCipher(name: string, ct: Uint8Array, iv: Uint8Array): void {
  if (!(ct instanceof Uint8Array) || ct.length < MIN_CIPHERTEXT_BYTES || ct.length > MAX_CIPHERTEXT_BYTES) {
    throw new Error(`${name} ciphertext must be ${MIN_CIPHERTEXT_BYTES} to ${MAX_CIPHERTEXT_BYTES} bytes`);
  }
  if (!(iv instanceof Uint8Array) || iv.length !== IV_BYTES) {
    throw new Error(`${name} IV must be ${IV_BYTES} bytes`);
  }
}

/** Same rules as upsert_daily_snapshot, checked before any network call. */
export function validateSnapshotInput(date: string, accounts: SnapshotAccountInput[]): void {
  if (!isIsoDate(date)) throw new Error('date must be a valid yyyy-MM-dd date');
  if (!Array.isArray(accounts) || accounts.length < 1 || accounts.length > MAX_SNAPSHOT_ACCOUNTS) {
    throw new Error(`accounts must hold 1 to ${MAX_SNAPSHOT_ACCOUNTS} entries`);
  }
  const seen = new Set<string>();
  accounts.forEach((acc, i) => {
    if (!nameOk(acc.holderName) || !nameOk(acc.bankName) || !nameOk(acc.accountNumber)) {
      throw new Error(`account ${i}: holderName, bankName and accountNumber need 1 to ${MAX_NAME_CHARS} characters`);
    }
    if (!Number.isSafeInteger(acc.balance)) {
      throw new Error(`account ${i}: balance must be an integer`);
    }
    if (acc.bankAccountId != null && !UUID_RE.test(acc.bankAccountId)) {
      throw new Error(`account ${i}: bankAccountId must be a uuid`);
    }
    const key = `m:${trimSpaces(acc.bankName).toLowerCase()}|${trimSpaces(acc.accountNumber)}`;
    const linkKey = acc.bankAccountId != null ? `id:${acc.bankAccountId.toLowerCase()}` : null;
    if (seen.has(key) || (linkKey !== null && seen.has(linkKey))) {
      throw new Error(`account ${i}: appears more than once`);
    }
    seen.add(key);
    if (linkKey !== null) seen.add(linkKey);
    if (acc.fds !== undefined) {
      if (!Array.isArray(acc.fds) || acc.fds.length > MAX_SNAPSHOT_FDS) {
        throw new Error(`account ${i}: fds must be an array of at most ${MAX_SNAPSHOT_FDS}`);
      }
      acc.fds.forEach((fd, j) => {
        if (!Number.isSafeInteger(fd.principal) || fd.principal < 0 || !isIsoDate(fd.maturityDate)) {
          throw new Error(`account ${i} fd ${j}: needs a non-negative integer principal and a yyyy-MM-dd maturityDate`);
        }
      });
    }
  });
}

// ---- mapping ---------------------------------------------------------------

function toVaultKey(row: VaultKeyRow): VaultKey {
  return {
    kdf: row.kdf,
    iterations: row.iterations,
    salt: byteaToBytes(row.salt),
    wrappedDek: byteaToBytes(row.wrapped_dek),
    wrapIv: byteaToBytes(row.wrap_iv),
    createdAt: row.created_at,
    rotatedAt: row.rotated_at,
  };
}

function toBankLogin(row: BankLoginRow): BankLogin {
  return {
    id: row.id,
    bank: row.bank,
    holderName: row.holder_name,
    usernameCt: byteaToBytes(row.username_ct),
    usernameIv: byteaToBytes(row.username_iv),
    passwordCt: byteaToBytes(row.password_ct),
    passwordIv: byteaToBytes(row.password_iv),
    loginMode: row.login_mode,
    sortOrder: row.sort_order,
  };
}

function toBankAccount(row: BankAccountRow): BankAccount {
  return {
    id: row.id,
    bankLoginId: row.bank_login_id,
    kind: row.kind,
    accountLast4: row.account_last4,
    hasFds: row.has_fds,
  };
}

function toRefreshRun(row: RefreshRunRow): RefreshRun {
  return {
    id: row.id,
    recordDate: row.record_date,
    mode: row.mode,
    parentRunId: row.parent_run_id,
    device: row.device,
    status: row.status,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function toRefreshStep(row: RefreshStepRow): RefreshStep {
  return {
    id: row.id,
    runId: row.run_id,
    bankLoginId: row.bank_login_id,
    bankAccountId: row.bank_account_id,
    kind: row.kind,
    status: row.status,
    errorCode: row.error_code,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

// ---- upsert_daily_snapshot -------------------------------------------------

/**
 * Save the given accounts for one day in one transaction. Accounts not listed
 * are untouched. An account without `fds` keeps its FDs; `fds: []` clears them.
 */
export async function upsertDailySnapshot(
  client: SupabaseClient,
  date: string,
  accounts: SnapshotAccountInput[],
): Promise<UpsertSnapshotResult> {
  validateSnapshotInput(date, accounts);

  const p_accounts = accounts.map((acc) => {
    const item: Record<string, unknown> = {
      bank_account_id: acc.bankAccountId ?? null,
      // Sent as given; the database trims spaces the same way for every caller.
      holder_name: acc.holderName,
      bank_name: acc.bankName,
      account_number: acc.accountNumber,
      balance: acc.balance,
    };
    if (acc.fds !== undefined) {
      item.fds = acc.fds.map((fd) => ({ principal: fd.principal, maturity_date: fd.maturityDate }));
    }
    return item;
  });

  if (utf8Bytes(JSON.stringify(p_accounts)) > MAX_SNAPSHOT_PAYLOAD_BYTES) {
    throw new Error(`accounts payload is larger than ${MAX_SNAPSHOT_PAYLOAD_BYTES} bytes`);
  }

  const { data, error } = await client.rpc('upsert_daily_snapshot', { p_date: date, p_accounts });
  if (error) throw error;
  if (!data) throw new Error('upsert_daily_snapshot returned no result');

  const result = data as {
    daily_record_id: string;
    accounts: Array<{ account_id: string; bank_account_id: string | null; source: UpsertSnapshotResult['accounts'][number]['source'] }>;
  };
  return {
    dailyRecordId: result.daily_record_id,
    accounts: result.accounts.map((a) => ({
      accountId: a.account_id,
      bankAccountId: a.bank_account_id,
      source: a.source,
    })),
  };
}

// ---- vault_keys ------------------------------------------------------------

/** The caller's wrapped data key, or null if the vault is not set up. */
export async function getVaultKey(client: SupabaseClient): Promise<VaultKey | null> {
  const { data, error } = await client.from('vault_keys').select(VAULT_KEY_COLUMNS).maybeSingle();
  if (error) throw error;
  return data ? toVaultKey(data as VaultKeyRow) : null;
}

/** Store the caller's first vault key. Rotation is not handled here. */
export async function saveVaultKey(client: SupabaseClient, key: NewVaultKey): Promise<VaultKey> {
  if (!(key.salt instanceof Uint8Array) || key.salt.length < 16 || key.salt.length > 64) {
    throw new Error('salt must be 16 to 64 bytes');
  }
  if (!(key.wrappedDek instanceof Uint8Array) || key.wrappedDek.length < MIN_CIPHERTEXT_BYTES || key.wrappedDek.length > 256) {
    throw new Error(`wrapped key must be ${MIN_CIPHERTEXT_BYTES} to 256 bytes`);
  }
  if (!(key.wrapIv instanceof Uint8Array) || key.wrapIv.length !== IV_BYTES) {
    throw new Error(`wrapped key IV must be ${IV_BYTES} bytes`);
  }
  if (key.iterations !== undefined && (!Number.isInteger(key.iterations) || key.iterations < 600000)) {
    throw new Error('iterations must be at least 600000');
  }
  const payload: Record<string, unknown> = {
    salt: bytesToBytea(key.salt),
    wrapped_dek: bytesToBytea(key.wrappedDek),
    wrap_iv: bytesToBytea(key.wrapIv),
  };
  if (key.iterations !== undefined) payload.iterations = key.iterations;
  const { data, error } = await client.from('vault_keys').insert(payload).select(VAULT_KEY_COLUMNS).single();
  if (error) throw error;
  return toVaultKey(data as VaultKeyRow);
}

// ---- bank_logins / bank_accounts -------------------------------------------

export async function listBankLogins(client: SupabaseClient): Promise<BankLogin[]> {
  const { data, error } = await client
    .from('bank_logins')
    .select(BANK_LOGIN_COLUMNS)
    .order('sort_order', { ascending: true });
  if (error) throw error;
  return ((data ?? []) as BankLoginRow[]).map(toBankLogin);
}

export async function insertBankLogin(client: SupabaseClient, login: NewBankLogin): Promise<BankLogin> {
  if (login.bank !== 'HDFC' && login.bank !== 'PNB') throw new Error('bank must be HDFC or PNB');
  if (!nameOk(login.holderName)) throw new Error(`holderName needs 1 to ${MAX_NAME_CHARS} characters`);
  checkCipher('username', login.usernameCt, login.usernameIv);
  checkCipher('password', login.passwordCt, login.passwordIv);
  if (sameBytes(login.usernameIv, login.passwordIv)) throw new Error('username and password must use different IVs');
  const payload: Record<string, unknown> = {
    bank: login.bank,
    holder_name: trimSpaces(login.holderName),
    username_ct: bytesToBytea(login.usernameCt),
    username_iv: bytesToBytea(login.usernameIv),
    password_ct: bytesToBytea(login.passwordCt),
    password_iv: bytesToBytea(login.passwordIv),
  };
  if (login.loginMode !== undefined) payload.login_mode = login.loginMode;
  if (login.sortOrder !== undefined) payload.sort_order = login.sortOrder;
  const { data, error } = await client.from('bank_logins').insert(payload).select(BANK_LOGIN_COLUMNS).single();
  if (error) throw error;
  return toBankLogin(data as BankLoginRow);
}

export async function listBankAccounts(client: SupabaseClient): Promise<BankAccount[]> {
  const { data, error } = await client.from('bank_accounts').select(BANK_ACCOUNT_COLUMNS);
  if (error) throw error;
  return ((data ?? []) as BankAccountRow[]).map(toBankAccount);
}

// ---- refresh_runs / refresh_steps ------------------------------------------

export async function createRefreshRun(client: SupabaseClient, run: NewRefreshRun): Promise<RefreshRun> {
  if (!isIsoDate(run.recordDate)) throw new Error('recordDate must be a valid yyyy-MM-dd date');
  const deviceChars = typeof run.device === 'string' ? [...run.device].length : 0;
  if (deviceChars < 1 || deviceChars > 100) throw new Error('device must be 1 to 100 characters');
  const hasParent = run.parentRunId != null;
  if ((run.mode === 'retry_failed') !== hasParent) {
    throw new Error('a retry_failed run needs parentRunId, and a full run must not have one');
  }
  if (run.id !== undefined && !UUID_RE.test(run.id)) throw new Error('id must be a uuid');
  const insert: Record<string, unknown> = {
    record_date: run.recordDate,
    mode: run.mode,
    parent_run_id: run.parentRunId ?? null,
    device: run.device,
  };
  if (run.id !== undefined) insert.id = run.id;
  const { data, error } = await client
    .from('refresh_runs')
    .insert(insert)
    .select(REFRESH_RUN_COLUMNS)
    .single();
  if (error) throw error;
  return toRefreshRun(data as RefreshRunRow);
}

/** The most recently started run for a day, or null. */
export async function getLatestRunForDate(client: SupabaseClient, recordDate: string): Promise<RefreshRun | null> {
  if (!isIsoDate(recordDate)) throw new Error('recordDate must be a valid yyyy-MM-dd date');
  const { data, error } = await client
    .from('refresh_runs')
    .select(REFRESH_RUN_COLUMNS)
    .eq('record_date', recordDate)
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data ? toRefreshRun(data as RefreshRunRow) : null;
}

/** One run by id, or null when it does not exist or is not the caller's (RLS). */
export async function getRefreshRun(client: SupabaseClient, runId: string): Promise<RefreshRun | null> {
  if (!UUID_RE.test(runId)) throw new Error('runId must be a uuid');
  const { data, error } = await client
    .from('refresh_runs')
    .select(REFRESH_RUN_COLUMNS)
    .eq('id', runId)
    .maybeSingle();
  if (error) throw error;
  return data ? toRefreshRun(data as RefreshRunRow) : null;
}

const RUN_STATUSES = ['running', 'done', 'partial', 'cancelled'];

export async function updateRefreshRun(
  client: SupabaseClient,
  runId: string,
  update: RefreshRunUpdate,
): Promise<RefreshRun> {
  if (!UUID_RE.test(runId)) throw new Error('runId must be a uuid');
  const payload: Record<string, unknown> = {};
  if (update.status !== undefined) {
    if (!RUN_STATUSES.includes(update.status)) throw new Error('status is not a run status');
    payload.status = update.status;
  }
  if (update.finishedAt !== undefined) payload.finished_at = update.finishedAt;
  if (Object.keys(payload).length === 0) throw new Error('nothing to update');
  const { data, error } = await client
    .from('refresh_runs')
    .update(payload)
    .eq('id', runId)
    .select(REFRESH_RUN_COLUMNS)
    .single();
  if (error) throw error;
  return toRefreshRun(data as RefreshRunRow);
}

/** The steps of one run, in insertion order (the table has no order column). */
export async function listRefreshSteps(client: SupabaseClient, runId: string): Promise<RefreshStep[]> {
  if (!UUID_RE.test(runId)) throw new Error('runId must be a uuid');
  const { data, error } = await client.from('refresh_steps').select(REFRESH_STEP_COLUMNS).eq('run_id', runId);
  if (error) throw error;
  return ((data ?? []) as RefreshStepRow[]).map(toRefreshStep);
}

export async function insertRefreshSteps(client: SupabaseClient, steps: NewRefreshStep[]): Promise<RefreshStep[]> {
  if (steps.length === 0) return [];
  const rows = steps.map((s) => {
    if ((s.kind === 'login') !== (s.bankAccountId == null)) {
      throw new Error('a login step has no bankAccountId; balance and fds steps need one');
    }
    if (s.id !== undefined && !UUID_RE.test(s.id)) throw new Error('id must be a uuid');
    const row: Record<string, unknown> = {
      run_id: s.runId,
      bank_login_id: s.bankLoginId,
      bank_account_id: s.bankAccountId ?? null,
      kind: s.kind,
    };
    if (s.status !== undefined) row.status = s.status;
    if (s.id !== undefined) row.id = s.id;
    return row;
  });
  const { data, error } = await client.from('refresh_steps').insert(rows).select(REFRESH_STEP_COLUMNS);
  if (error) throw error;
  return ((data ?? []) as RefreshStepRow[]).map(toRefreshStep);
}

export async function updateRefreshStep(
  client: SupabaseClient,
  stepId: string,
  update: RefreshStepUpdate,
): Promise<RefreshStep> {
  if (update.errorCode != null && !ERROR_CODE_RE.test(update.errorCode)) {
    throw new Error('errorCode must be a short lowercase code such as otp_timeout');
  }
  const payload: Record<string, unknown> = {};
  if (update.status !== undefined) payload.status = update.status;
  if (update.errorCode !== undefined) payload.error_code = update.errorCode;
  if (update.startedAt !== undefined) payload.started_at = update.startedAt;
  if (update.finishedAt !== undefined) payload.finished_at = update.finishedAt;
  if (Object.keys(payload).length === 0) throw new Error('nothing to update');
  const { data, error } = await client
    .from('refresh_steps')
    .update(payload)
    .eq('id', stepId)
    .select(REFRESH_STEP_COLUMNS)
    .single();
  if (error) throw error;
  return toRefreshStep(data as RefreshStepRow);
}
