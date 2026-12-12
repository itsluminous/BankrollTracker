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
  Bank,
  BankAccount,
  BankAccountKind,
  BankAccountRow,
  BankAccountUpdate,
  BankLogin,
  BankLoginPolicy,
  BankLoginPolicyRow,
  BankLoginRow,
  BankLoginSecretsUpdate,
  BankLoginUpdate,
  LoginMode,
  NewBankAccount,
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
  'id,run_id,step_order,retry_of,bank_login_id,bank_account_id,kind,status,error_code,started_at,finished_at';
export const BANK_LOGIN_POLICY_COLUMNS = 'id,login_mode_cap,login_cap_reason,login_cap_set_at,login_cap_blocked_until';
/** The database refuses a step position outside 0..9999. */
export const MAX_STEP_ORDER = 9999;
/**
 * Largest rupee amount (in either direction) whose paise this module converts.
 * Below it a double still tells every paisa apart, so the conversion is exact.
 */
export const MAX_EXACT_RUPEES = 999_999_999_999.99;
/** SQLSTATE the database raises when a login cap is raised inside its cool-off. */
export const LOGIN_CAP_COOL_OFF_SQLSTATE = 'BR001';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERROR_CODE_RE = /^[a-z_]{1,40}$/;
const MAX_NAME_CHARS = 200;
const MAX_CIPHERTEXT_BYTES = 1024;
/** Client-made row ids: canonical lowercase UUIDs, as the vault binds them. */
const LOWER_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LAST4_RE = /^[0-9]{4}$/;
export const MAX_ACCOUNTS_PER_LOGIN = 20;

/** Thrown when the database refuses to raise a login cap (or end its cool-off) early. */
export class LoginCapCoolOffError extends Error {
  constructor() {
    super('The login cap cannot be raised until its cool-off ends.');
    this.name = 'LoginCapCoolOffError';
    Object.setPrototypeOf(this, LoginCapCoolOffError.prototype);
  }
}

/** Thrown when a vault key changed since it was read (another device rotated it). */
export class VaultKeyConflictError extends Error {
  constructor() {
    super('The vault key changed since it was read.');
    this.name = 'VaultKeyConflictError';
    Object.setPrototypeOf(this, VaultKeyConflictError.prototype);
  }
}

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

// ---- amounts -----------------------------------------------------------------

/**
 * A rupee amount as read from a bank page (123456.78, -2500) to integer
 * paise, exactly. Throws when the value is not a whole number of paise (more
 * than two decimals, NaN, Infinity) or is beyond MAX_EXACT_RUPEES, instead of
 * rounding: a rounded amount would be stored as if it were exact.
 */
export function rupeesToPaise(rupees: number): number {
  if (typeof rupees !== 'number' || !Number.isFinite(rupees) || Math.abs(rupees) > MAX_EXACT_RUPEES) {
    throw new Error(`amount must be a finite number of rupees with whole paise, at most ${MAX_EXACT_RUPEES}`);
  }
  const paise = Math.round(rupees * 100);
  // Exact only if the nearest double to paise/100 is the amount itself.
  if (paise / 100 !== rupees) throw new Error('amount must be a whole number of paise (at most 2 decimals)');
  return paise === 0 ? 0 : paise;
}

/** Integer paise to rupees for display; exact for every amount rupeesToPaise accepts. */
export function paiseToRupees(paise: number): number {
  if (!Number.isSafeInteger(paise)) throw new Error('paise must be a safe integer');
  return paise === 0 ? 0 : paise / 100;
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

function checkId(name: string, id: unknown): void {
  if (typeof id !== 'string' || !LOWER_UUID_RE.test(id)) throw new Error(`${name} must be a lowercase uuid`);
}

function checkBank(bank: unknown): asserts bank is Bank {
  if (bank !== 'HDFC' && bank !== 'PNB') throw new Error('bank must be HDFC or PNB');
}

function checkLoginExtras(loginMode: LoginMode | undefined, sortOrder: number | undefined): void {
  if (loginMode !== undefined && loginMode !== 'user_types' && loginMode !== 'autofill' && loginMode !== 'auto') {
    throw new Error('loginMode must be user_types, autofill or auto');
  }
  if (sortOrder !== undefined && (!Number.isSafeInteger(sortOrder) || sortOrder < -1_000_000 || sortOrder > 1_000_000)) {
    throw new Error('sortOrder must be a small integer');
  }
}

function checkKind(kind: unknown, i: number): asserts kind is BankAccountKind {
  if (kind !== 'savings' && kind !== 'current') throw new Error(`account ${i}: kind must be savings or current`);
}

function checkLast4(last4: unknown, i: number): void {
  if (typeof last4 !== 'string' || !LAST4_RE.test(last4)) throw new Error(`account ${i}: accountLast4 must be 4 digits`);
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
    if (!Number.isSafeInteger(acc.balancePaise)) {
      throw new Error(`account ${i}: balancePaise must be an integer number of paise`);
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
        if (!Number.isSafeInteger(fd.principalPaise) || fd.principalPaise < 0 || !isIsoDate(fd.maturityDate)) {
          throw new Error(`account ${i} fd ${j}: needs a non-negative integer principalPaise and a yyyy-MM-dd maturityDate`);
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
    stepOrder: row.step_order,
    retryOf: row.retry_of ?? null,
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
 * Writes daily_records (creating the day if missing), accounts and
 * fixed_deposits; never bank_accounts.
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
      balance_paise: acc.balancePaise,
    };
    if (acc.fds !== undefined) {
      item.fds = acc.fds.map((fd) => ({ principal_paise: fd.principalPaise, maturity_date: fd.maturityDate }));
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

function vaultKeyPayload(key: NewVaultKey): Record<string, unknown> {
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
  return payload;
}

/** Store the caller's first vault key. Use updateVaultKey to rotate it. */
export async function saveVaultKey(client: SupabaseClient, key: NewVaultKey): Promise<VaultKey> {
  const payload = vaultKeyPayload(key);
  const { data, error } = await client.from('vault_keys').insert(payload).select(VAULT_KEY_COLUMNS).single();
  if (error) throw error;
  return toVaultKey(data as VaultKeyRow);
}

/**
 * Replace the caller's vault key (passphrase change). Compare-and-swap: the
 * update only applies while the stored wrapped key still equals
 * `expectedWrappedDek`, so a rotation made on another device is never
 * overwritten. Throws VaultKeyConflictError when nothing matched.
 */
export async function updateVaultKey(
  client: SupabaseClient,
  expectedWrappedDek: Uint8Array,
  key: NewVaultKey,
): Promise<VaultKey> {
  if (!(expectedWrappedDek instanceof Uint8Array) || expectedWrappedDek.length < MIN_CIPHERTEXT_BYTES) {
    throw new Error('expected wrapped key is malformed');
  }
  const payload = vaultKeyPayload(key);
  payload.rotated_at = new Date().toISOString();
  const { data, error } = await client
    .from('vault_keys')
    .update(payload)
    .eq('wrapped_dek', bytesToBytea(expectedWrappedDek))
    .select(VAULT_KEY_COLUMNS);
  if (error) throw error;
  const rows = (data ?? []) as VaultKeyRow[];
  if (rows.length !== 1) throw new VaultKeyConflictError();
  return toVaultKey(rows[0]);
}

/**
 * Delete the caller's vault key (forgotten-passphrase reset). Delete the
 * bank logins first: once the key is gone their ciphertext can never be read.
 * The filter is only there because the API refuses an unfiltered delete; RLS
 * limits it to the caller's own row. Deleting a missing key is not an error.
 */
export async function deleteVaultKey(client: SupabaseClient): Promise<void> {
  const { error } = await client.from('vault_keys').delete().not('user_id', 'is', null);
  if (error) throw error;
}

// ---- bank_logins / bank_accounts -------------------------------------------
// bank_accounts lists the accounts set up under a bank login in Settings, the
// refresh targets. It holds no balances: those are the per-day accounts rows,
// linked by accounts.bank_account_id, which is set to null when a bank_accounts
// row is deleted. See DB_Setup.sql.

export async function listBankLogins(client: SupabaseClient): Promise<BankLogin[]> {
  const { data, error } = await client
    .from('bank_logins')
    .select(BANK_LOGIN_COLUMNS)
    .order('sort_order', { ascending: true });
  if (error) throw error;
  return ((data ?? []) as BankLoginRow[]).map(toBankLogin);
}

/** One encrypted field of one bank login, with the row's login mode, as stored (RLS limits it to the signed-in user). */
export interface BankLoginSecretField {
  id: string;
  loginMode: LoginMode;
  ct: Uint8Array;
  iv: Uint8Array;
}

/**
 * Reads only the ciphertext and IV of one field of one bank login, plus its
 * login mode. Null when no such row is visible or its bytes are not bytea
 * text (nothing usable to decrypt). Throws on a read error.
 */
export async function getBankLoginSecretField(
  client: SupabaseClient,
  id: string,
  field: 'username' | 'password',
): Promise<BankLoginSecretField | null> {
  const cols = field === 'username' ? 'id,login_mode,username_ct,username_iv' : 'id,login_mode,password_ct,password_iv';
  const { data, error } = await client.from('bank_logins').select(cols).eq('id', id).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as unknown as Record<string, string>;
  if (row.id !== id) return null;
  let ct: Uint8Array;
  let iv: Uint8Array;
  try {
    ct = byteaToBytes(row[`${field}_ct`]);
    iv = byteaToBytes(row[`${field}_iv`]);
  } catch {
    return null;
  }
  return { id: row.id, loginMode: row.login_mode as LoginMode, ct, iv };
}

export async function insertBankLogin(client: SupabaseClient, login: NewBankLogin): Promise<BankLogin> {
  checkBank(login.bank);
  if (!nameOk(login.holderName)) throw new Error(`holderName needs 1 to ${MAX_NAME_CHARS} characters`);
  checkCipher('username', login.usernameCt, login.usernameIv);
  checkCipher('password', login.passwordCt, login.passwordIv);
  if (sameBytes(login.usernameIv, login.passwordIv)) throw new Error('username and password must use different IVs');
  checkLoginExtras(login.loginMode, login.sortOrder);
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
  if (login.id !== undefined) {
    checkId('id', login.id);
    payload.id = login.id;
  }
  const { data, error } = await client.from('bank_logins').insert(payload).select(BANK_LOGIN_COLUMNS).single();
  if (error) throw error;
  return toBankLogin(data as BankLoginRow);
}

export async function listBankAccounts(client: SupabaseClient): Promise<BankAccount[]> {
  const { data, error } = await client.from('bank_accounts').select(BANK_ACCOUNT_COLUMNS);
  if (error) throw error;
  return ((data ?? []) as BankAccountRow[]).map(toBankAccount);
}

/** Change a login's plain columns. Secrets go through updateBankLoginSecrets. */
export async function updateBankLogin(client: SupabaseClient, id: string, update: BankLoginUpdate): Promise<BankLogin> {
  checkId('id', id);
  const payload: Record<string, unknown> = {};
  if (update.bank !== undefined) {
    checkBank(update.bank);
    payload.bank = update.bank;
  }
  if (update.holderName !== undefined) {
    if (!nameOk(update.holderName)) throw new Error(`holderName needs 1 to ${MAX_NAME_CHARS} characters`);
    payload.holder_name = trimSpaces(update.holderName);
  }
  checkLoginExtras(update.loginMode, update.sortOrder);
  if (update.loginMode !== undefined) payload.login_mode = update.loginMode;
  if (update.sortOrder !== undefined) payload.sort_order = update.sortOrder;
  if (Object.keys(payload).length === 0) throw new Error('nothing to update');
  return updateLoginRow(client, id, payload);
}

/**
 * Replace a login's encrypted username, password, or both. The caller
 * encrypts first; plaintext never reaches this module. Only the given
 * columns change, so a password change leaves the username untouched.
 */
export async function updateBankLoginSecrets(
  client: SupabaseClient,
  id: string,
  update: BankLoginSecretsUpdate,
): Promise<BankLogin> {
  checkId('id', id);
  const payload: Record<string, unknown> = {};
  if (update.username) {
    checkCipher('username', update.username.ct, update.username.iv);
    payload.username_ct = bytesToBytea(update.username.ct);
    payload.username_iv = bytesToBytea(update.username.iv);
  }
  if (update.password) {
    checkCipher('password', update.password.ct, update.password.iv);
    payload.password_ct = bytesToBytea(update.password.ct);
    payload.password_iv = bytesToBytea(update.password.iv);
  }
  if (update.username && update.password && sameBytes(update.username.iv, update.password.iv)) {
    throw new Error('username and password must use different IVs');
  }
  if (Object.keys(payload).length === 0) throw new Error('nothing to update');
  return updateLoginRow(client, id, payload);
}

async function updateLoginRow(client: SupabaseClient, id: string, payload: Record<string, unknown>): Promise<BankLogin> {
  const { data, error } = await client
    .from('bank_logins')
    .update(payload)
    .eq('id', id)
    .select(BANK_LOGIN_COLUMNS)
    .single();
  if (error) throw error;
  return toBankLogin(data as BankLoginRow);
}

/**
 * Delete one login. The database deletes its bank_accounts and refresh_steps
 * and unlinks that day's balances (accounts.bank_account_id set null); the
 * balances stay. Returns false when no row matched (already deleted).
 */
export async function deleteBankLogin(client: SupabaseClient, id: string): Promise<boolean> {
  checkId('id', id);
  const { data, error } = await client.from('bank_logins').delete().eq('id', id).select('id');
  if (error) throw error;
  return ((data ?? []) as unknown[]).length > 0;
}

/**
 * Delete every login of the caller (forgotten-passphrase reset). Same
 * cascade as deleteBankLogin; balances stay, unlinked. The filter is only
 * there because the API refuses an unfiltered delete; RLS limits it to the
 * caller's rows. Returns how many logins were deleted.
 */
export async function deleteAllBankLogins(client: SupabaseClient): Promise<number> {
  const { data, error } = await client.from('bank_logins').delete().not('id', 'is', null).select('id');
  if (error) throw error;
  return ((data ?? []) as unknown[]).length;
}

/** Add accounts to a login. */
export async function insertBankAccounts(
  client: SupabaseClient,
  bankLoginId: string,
  accounts: NewBankAccount[],
): Promise<BankAccount[]> {
  checkId('bankLoginId', bankLoginId);
  if (!Array.isArray(accounts) || accounts.length > MAX_ACCOUNTS_PER_LOGIN) {
    throw new Error(`accounts must hold at most ${MAX_ACCOUNTS_PER_LOGIN} entries`);
  }
  if (accounts.length === 0) return [];
  const rows = accounts.map((a, i) => {
    checkKind(a.kind, i);
    checkLast4(a.accountLast4, i);
    if (a.hasFds !== undefined && typeof a.hasFds !== 'boolean') throw new Error(`account ${i}: hasFds must be a boolean`);
    return { bank_login_id: bankLoginId, kind: a.kind, account_last4: a.accountLast4, has_fds: a.hasFds ?? false };
  });
  const { data, error } = await client.from('bank_accounts').insert(rows).select(BANK_ACCOUNT_COLUMNS);
  if (error) throw error;
  return ((data ?? []) as BankAccountRow[]).map(toBankAccount);
}

export async function updateBankAccount(
  client: SupabaseClient,
  id: string,
  update: BankAccountUpdate,
): Promise<BankAccount> {
  checkId('id', id);
  const payload: Record<string, unknown> = {};
  if (update.kind !== undefined) {
    checkKind(update.kind, 0);
    payload.kind = update.kind;
  }
  if (update.accountLast4 !== undefined) {
    checkLast4(update.accountLast4, 0);
    payload.account_last4 = update.accountLast4;
  }
  if (update.hasFds !== undefined) {
    if (typeof update.hasFds !== 'boolean') throw new Error('hasFds must be a boolean');
    payload.has_fds = update.hasFds;
  }
  if (Object.keys(payload).length === 0) throw new Error('nothing to update');
  const { data, error } = await client
    .from('bank_accounts')
    .update(payload)
    .eq('id', id)
    .select(BANK_ACCOUNT_COLUMNS)
    .single();
  if (error) throw error;
  return toBankAccount(data as BankAccountRow);
}

/** Delete one account; that day's balance rows stay, unlinked. */
export async function deleteBankAccount(client: SupabaseClient, id: string): Promise<boolean> {
  checkId('id', id);
  const { data, error } = await client.from('bank_accounts').delete().eq('id', id).select('id');
  if (error) throw error;
  return ((data ?? []) as unknown[]).length > 0;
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
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data ? toRefreshRun(data as RefreshRunRow) : null;
}

/** Most runs listRefreshRuns returns at once. */
export const MAX_LISTED_RUNS = 100;

/**
 * A day's runs, newest first (ties by id), at most `limit`. Only the caller's
 * own runs: the owner-only RLS policy on refresh_runs scopes the select.
 */
export async function listRefreshRuns(client: SupabaseClient, recordDate: string, limit: number): Promise<RefreshRun[]> {
  if (!isIsoDate(recordDate)) throw new Error('recordDate must be a valid yyyy-MM-dd date');
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LISTED_RUNS) {
    throw new Error(`limit must be an integer from 1 to ${MAX_LISTED_RUNS}`);
  }
  const { data, error } = await client
    .from('refresh_runs')
    .select(REFRESH_RUN_COLUMNS)
    .eq('record_date', recordDate)
    .order('started_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return ((data ?? []) as RefreshRunRow[]).map(toRefreshRun);
}

/**
 * Runs from `sinceDate` on that did not end done (partial, cancelled, or left running), newest
 * first, at most `limit`: the web's Refresh logs list. Owner-only by RLS, as every refresh_runs read.
 */
export async function listUnfinishedRefreshRuns(client: SupabaseClient, sinceDate: string, limit: number): Promise<RefreshRun[]> {
  if (!isIsoDate(sinceDate)) throw new Error('sinceDate must be a valid yyyy-MM-dd date');
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LISTED_RUNS) {
    throw new Error(`limit must be an integer from 1 to ${MAX_LISTED_RUNS}`);
  }
  const { data, error } = await client
    .from('refresh_runs')
    .select(REFRESH_RUN_COLUMNS)
    .gte('record_date', sinceDate)
    .neq('status', 'done')
    .order('started_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return ((data ?? []) as RefreshRunRow[]).map(toRefreshRun);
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

/** The steps of one run, in run order (step_order). */
export async function listRefreshSteps(client: SupabaseClient, runId: string): Promise<RefreshStep[]> {
  if (!UUID_RE.test(runId)) throw new Error('runId must be a uuid');
  const { data, error } = await client
    .from('refresh_steps')
    .select(REFRESH_STEP_COLUMNS)
    .eq('run_id', runId)
    .order('step_order', { ascending: true });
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
    if (!Number.isInteger(s.stepOrder) || s.stepOrder < 0 || s.stepOrder > MAX_STEP_ORDER) {
      throw new Error(`stepOrder must be an integer from 0 to ${MAX_STEP_ORDER}`);
    }
    if (s.retryOf != null && !UUID_RE.test(s.retryOf)) throw new Error('retryOf must be a uuid');
    if (s.errorCode != null && !ERROR_CODE_RE.test(s.errorCode)) {
      throw new Error('errorCode must be a short lowercase code such as otp_timeout');
    }
    if (s.finishedAt != null && !Number.isFinite(Date.parse(s.finishedAt))) throw new Error('finishedAt must be an ISO timestamp');
    if ((s.errorCode != null || s.finishedAt != null) && !['done', 'failed', 'skipped'].includes(s.status ?? 'pending')) {
      throw new Error('errorCode and finishedAt are for a step created already ended (done, failed or skipped)');
    }
    const row: Record<string, unknown> = {
      run_id: s.runId,
      step_order: s.stepOrder,
      retry_of: s.retryOf ?? null,
      bank_login_id: s.bankLoginId,
      bank_account_id: s.bankAccountId ?? null,
      kind: s.kind,
    };
    if (s.status !== undefined) row.status = s.status;
    if (s.errorCode != null) row.error_code = s.errorCode;
    if (s.finishedAt != null) row.finished_at = s.finishedAt;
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

// ---- bank_logins: login cap ------------------------------------------------

function toBankLoginPolicy(row: BankLoginPolicyRow): BankLoginPolicy {
  return {
    bankLoginId: row.id,
    modeCap: row.login_mode_cap ?? null,
    reason: row.login_cap_reason ?? null,
    setAt: row.login_cap_set_at ?? null,
    blockedUntil: row.login_cap_blocked_until ?? null,
  };
}

const LOGIN_MODES: readonly (LoginMode | null)[] = ['user_types', 'autofill', 'auto', null];

function checkPolicy(policy: Omit<BankLoginPolicy, 'bankLoginId'>): void {
  if (!LOGIN_MODES.includes(policy.modeCap)) throw new Error('modeCap must be user_types, autofill, auto or null');
  if (policy.reason !== null && policy.reason !== 'security_prompt') throw new Error('reason must be security_prompt or null');
  if ((policy.reason === null) !== (policy.setAt === null)) throw new Error('reason and setAt go together');
  for (const t of [policy.setAt, policy.blockedUntil]) {
    if (t !== null && !Number.isFinite(Date.parse(t))) throw new Error('times must be ISO timestamps');
  }
}

/** One login's cap, or null when the login does not exist or is not the caller's (RLS). */
export async function getBankLoginPolicy(client: SupabaseClient, bankLoginId: string): Promise<BankLoginPolicy | null> {
  checkId('bankLoginId', bankLoginId);
  const { data, error } = await client
    .from('bank_logins')
    .select(BANK_LOGIN_POLICY_COLUMNS)
    .eq('id', bankLoginId)
    .maybeSingle();
  if (error) throw error;
  return data ? toBankLoginPolicy(data as BankLoginPolicyRow) : null;
}

function isCoolOffRefusal(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === LOGIN_CAP_COOL_OFF_SQLSTATE;
}

/**
 * Write one login's cap. The database lets any caller lower a cap or lengthen
 * its cool-off, and refuses a raise (a higher mode, no cap, or a shorter
 * cool-off) while the cool-off runs: that refusal is thrown as
 * LoginCapCoolOffError. Other errors are thrown as-is.
 */
export async function setBankLoginPolicy(
  client: SupabaseClient,
  bankLoginId: string,
  policy: Omit<BankLoginPolicy, 'bankLoginId'>,
): Promise<BankLoginPolicy> {
  checkId('bankLoginId', bankLoginId);
  checkPolicy(policy);
  const { data, error } = await client
    .from('bank_logins')
    .update({
      login_mode_cap: policy.modeCap,
      login_cap_reason: policy.reason,
      login_cap_set_at: policy.setAt,
      login_cap_blocked_until: policy.blockedUntil,
    })
    .eq('id', bankLoginId)
    .select(BANK_LOGIN_POLICY_COLUMNS)
    .single();
  if (error) throw isCoolOffRefusal(error) ? new LoginCapCoolOffError() : error;
  return toBankLoginPolicy(data as BankLoginPolicyRow);
}
