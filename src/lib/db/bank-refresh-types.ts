/**
 * Types for the bank refresh tables (supabase/migrations/20261205000000_bank_refresh.sql
 * and 20261205120000_paise_followup.sql).
 *
 * Row types mirror the database columns (snake_case, bytea as PostgREST's
 * "\x<hex>" text). App types are camelCase with bytea as Uint8Array.
 * Credential fields are ciphertext and IV only; the key version is a header
 * byte inside each ciphertext, so there is no key version field here.
 */

export type Bank = 'HDFC' | 'PNB';
export type LoginMode = 'user_types' | 'autofill' | 'auto';
export type BankAccountKind = 'savings' | 'current';
export type RefreshMode = 'full' | 'retry_failed';
export type RefreshRunStatus = 'running' | 'done' | 'partial' | 'cancelled';
export type RefreshStepKind = 'login' | 'balance' | 'fds';
export type RefreshStepStatus = 'pending' | 'running' | 'needs_user' | 'done' | 'failed' | 'skipped';
/** Where an accounts row's balance came from. Existing rows are 'manual'. */
export type AccountSource = 'manual' | 'refresh' | 'carried';

/** bytea as PostgREST sends and accepts it: "\x" followed by hex digits. */
export type ByteaHex = string;

// ---- Database rows ---------------------------------------------------------

export interface VaultKeyRow {
  user_id: string;
  kdf: 'pbkdf2-sha256';
  iterations: number;
  salt: ByteaHex;
  wrapped_dek: ByteaHex;
  wrap_iv: ByteaHex;
  created_at: string;
  rotated_at: string | null;
}

export interface BankLoginRow {
  id: string;
  bank: Bank;
  holder_name: string;
  username_ct: ByteaHex;
  username_iv: ByteaHex;
  password_ct: ByteaHex;
  password_iv: ByteaHex;
  login_mode: LoginMode;
  sort_order: number;
}

export interface BankAccountRow {
  id: string;
  bank_login_id: string;
  kind: BankAccountKind;
  account_last4: string;
  has_fds: boolean;
}

export interface RefreshRunRow {
  id: string;
  record_date: string;
  mode: RefreshMode;
  parent_run_id: string | null;
  device: string;
  status: RefreshRunStatus;
  started_at: string;
  finished_at: string | null;
}

export interface RefreshStepRow {
  id: string;
  run_id: string;
  /** Position in the run, 0-based. */
  step_order: number;
  /** The parent run's step this one retries, or null. */
  retry_of: string | null;
  bank_login_id: string;
  bank_account_id: string | null;
  kind: RefreshStepKind;
  status: RefreshStepStatus;
  error_code: string | null;
  started_at: string | null;
  finished_at: string | null;
}

/** Columns the migrations add to the existing accounts table. */
export interface AccountRefreshColumns {
  bank_account_id: string | null;
  source: AccountSource;
  refreshed_at: string | null;
  /** The balance in paise. `balance` (whole rupees) is kept in step by a trigger. */
  balance_paise: number;
}

/** Why a login was capped. A closed list in the database. */
export type LoginCapReason = 'security_prompt';

/** The per-login cap columns on bank_logins (the refresh engine's login policy). */
export interface BankLoginPolicyRow {
  id: string;
  login_mode_cap: LoginMode | null;
  login_cap_reason: LoginCapReason | null;
  login_cap_set_at: string | null;
  login_cap_blocked_until: string | null;
}

// ---- App-side shapes -------------------------------------------------------

export interface VaultKey {
  kdf: 'pbkdf2-sha256';
  iterations: number;
  salt: Uint8Array;
  wrappedDek: Uint8Array;
  wrapIv: Uint8Array;
  createdAt: string;
  rotatedAt: string | null;
}

export interface NewVaultKey {
  iterations?: number;
  salt: Uint8Array;
  wrappedDek: Uint8Array;
  wrapIv: Uint8Array;
}

export interface BankLogin {
  id: string;
  bank: Bank;
  holderName: string;
  usernameCt: Uint8Array;
  usernameIv: Uint8Array;
  passwordCt: Uint8Array;
  passwordIv: Uint8Array;
  loginMode: LoginMode;
  sortOrder: number;
}

/** A login to store. The caller encrypts first; plaintext never reaches this module. */
export interface NewBankLogin {
  /**
   * Client-made lowercase UUID. Needed when the ciphertext binds the row id
   * (src/lib/vault), because the id must be known before the insert.
   */
  id?: string;
  bank: Bank;
  holderName: string;
  usernameCt: Uint8Array;
  usernameIv: Uint8Array;
  passwordCt: Uint8Array;
  passwordIv: Uint8Array;
  loginMode?: LoginMode;
  sortOrder?: number;
}

/** Plain columns of a login that can change without the vault. */
export interface BankLoginUpdate {
  bank?: Bank;
  holderName?: string;
  loginMode?: LoginMode;
  sortOrder?: number;
}

/** One encrypted field: ciphertext (with its key-version header) and its IV. */
export interface CipherPair {
  ct: Uint8Array;
  iv: Uint8Array;
}

/** Replacement ciphertext for a login's username, password, or both. */
export interface BankLoginSecretsUpdate {
  username?: CipherPair;
  password?: CipherPair;
}

export interface NewBankAccount {
  kind: BankAccountKind;
  accountLast4: string;
  hasFds?: boolean;
}

export interface BankAccountUpdate {
  kind?: BankAccountKind;
  accountLast4?: string;
  hasFds?: boolean;
}

export interface BankAccount {
  id: string;
  bankLoginId: string;
  kind: BankAccountKind;
  accountLast4: string;
  hasFds: boolean;
}

export interface RefreshRun {
  id: string;
  recordDate: string;
  mode: RefreshMode;
  parentRunId: string | null;
  device: string;
  status: RefreshRunStatus;
  startedAt: string;
  finishedAt: string | null;
}

export interface NewRefreshRun {
  /** Optional caller-chosen uuid, so a client can know the id before the insert returns. */
  id?: string;
  recordDate: string;
  mode: RefreshMode;
  parentRunId?: string | null;
  device: string;
}

export interface RefreshStep {
  id: string;
  runId: string;
  stepOrder: number;
  retryOf: string | null;
  bankLoginId: string;
  bankAccountId: string | null;
  kind: RefreshStepKind;
  status: RefreshStepStatus;
  errorCode: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface NewRefreshStep {
  /** Optional caller-chosen uuid. */
  id?: string;
  runId: string;
  /** Position in the run, 0-based, unique within the run. */
  stepOrder: number;
  /** The parent run's step this one retries (same login, account and kind). */
  retryOf?: string | null;
  bankLoginId: string;
  bankAccountId?: string | null;
  kind: RefreshStepKind;
  status?: RefreshStepStatus;
  /** A step created already ended (for example skipped) carries its reason and finish time. */
  errorCode?: string | null;
  finishedAt?: string | null;
}

export interface RefreshRunUpdate {
  status?: RefreshRunStatus;
  finishedAt?: string | null;
}

export interface RefreshStepUpdate {
  status?: RefreshStepStatus;
  errorCode?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
}

/** Per-login cap as stored. Times are ISO strings; null cap means no cap. */
export interface BankLoginPolicy {
  bankLoginId: string;
  modeCap: LoginMode | null;
  reason: LoginCapReason | null;
  setAt: string | null;
  blockedUntil: string | null;
}

export interface SnapshotFd {
  /** Principal in paise (non-negative integer). Use rupeesToPaise for a rupee amount. */
  principalPaise: number;
  /** yyyy-MM-dd */
  maturityDate: string;
}

export interface SnapshotAccountInput {
  /** Links the row to a bank_accounts row; omit for an unlinked account. */
  bankAccountId?: string | null;
  holderName: string;
  bankName: string;
  accountNumber: string;
  /** Balance in paise (integer, negative when overdrawn). Use rupeesToPaise for a rupee amount. */
  balancePaise: number;
  /** Omit to keep the account's FDs for the day; [] removes them. */
  fds?: SnapshotFd[];
}

export interface UpsertSnapshotResult {
  dailyRecordId: string;
  accounts: Array<{ accountId: string; bankAccountId: string | null; source: AccountSource }>;
}
