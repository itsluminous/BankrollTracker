/**
 * The refresh log's allowlist (share-failed-run-logs DESIGN.md section 2). Every value the log
 * holds passes one of these validators: an enum, an integer range, a UUID, date or version pattern,
 * the path rule, or a fixed phrase. Anything else becomes "?" (or "page control" for an action).
 * Nothing here iterates an object's keys, so a field added to an event later is never logged until
 * it is named here.
 */
import { ERROR_CODES, type ErrorCode } from '@/lib/refresh/types';
import { hdfcAdapter } from '@/lib/refresh/adapters/hdfc';
import { pnbAdapter } from '@/lib/refresh/adapters/pnb';
import { MAX_PATH_SEGMENTS, OTHER_SITE, PATH_WORDS } from '@/lib/refresh/page-path';

/** The adapters whose pages and labels the log may name. */
const ADAPTERS = [hdfcAdapter, pnbAdapter] as const;

export const BANKS: readonly string[] = ADAPTERS.map((a) => a.bank);
/** Hosts of the adapters' origins: the only hosts a logged page may name. */
export const BANK_HOSTS: readonly string[] = ADAPTERS.flatMap((a) => a.origins.map((o) => new URL(o).host));

export const STEP_KINDS = ['login', 'balance', 'fds'] as const;
export const STEP_STATUSES = ['pending', 'running', 'needs_user', 'done', 'failed', 'skipped'] as const;
export const RUN_STATUSES = ['running', 'done', 'partial', 'cancelled'] as const;
export const RUN_MODES = ['full', 'retry_failed'] as const;
export const LOGIN_MODES = ['user_types', 'autofill', 'auto'] as const;
export const ACCOUNT_KINDS = ['savings', 'current'] as const;
export const VIEWS = ['login', 'otp', 'captcha', 'home', 'accounts', 'fds', 'fd_detail', 'security_prompt', 'unknown'] as const;
export const NOTICES = ['wrong_otp', 'wrong_captcha', 'bad_credentials', 'locked', 'code_resent'] as const;
export const WAIT_KINDS = ['idle', 'url', 'selector', 'filled'] as const;
export const PERSON_KINDS = ['login', 'otp', 'captcha'] as const;
export const PERSON_OUTCOMES = ['asked', 'answered', 'page_moved_on', 'timeout', 'skipped', 'cancelled'] as const;
export const PLATFORMS = ['Android app', 'Web app'] as const;
export const LAYOUTS = ['mobile', 'desktop'] as const;
export const ORIENTATIONS = ['portrait', 'landscape'] as const;
export const EFFECTIVE_TYPES = ['slow-2g', '2g', '3g', '4g'] as const;
/** The fixed codes of host rejections (NativeErrorCode and the engine's own error classes). */
export const NATIVE_CODES = [
  'PAGE_CHANGED',
  'OUT_OF_SCOPE',
  'NOT_FOUND',
  'NOT_ACTIONABLE',
  'BAD_SELECTOR',
  'BAD_ARGUMENT',
  'NO_WINDOW',
  'NOT_VISIBLE',
  'TOO_LARGE',
  'CAPTURE_FAILED',
  'SCRIPT_ERROR',
  'BUSY',
  'CLOSED',
  'NOT_LOCKED',
  'ISOLATION_UNAVAILABLE',
  'SESSION_FAILED',
  'PAGE_DIALOG',
  'BANK_MAINTENANCE',
  'UNKNOWN',
] as const;
/** android.webkit.WebViewClient ERROR_* constants by value (the names, never the description). */
export const NET_ERRORS: Readonly<Record<number, string>> = {
  [-1]: 'UNKNOWN',
  [-2]: 'HOST_LOOKUP',
  [-3]: 'UNSUPPORTED_AUTH_SCHEME',
  [-4]: 'AUTHENTICATION',
  [-5]: 'PROXY_AUTHENTICATION',
  [-6]: 'CONNECT',
  [-7]: 'IO',
  [-8]: 'TIMEOUT',
  [-9]: 'REDIRECT_LOOP',
  [-10]: 'UNSUPPORTED_SCHEME',
  [-11]: 'FAILED_SSL_HANDSHAKE',
  [-12]: 'BAD_URL',
  [-13]: 'FILE',
  [-14]: 'FILE_NOT_FOUND',
  [-15]: 'TOO_MANY_REQUESTS',
  [-16]: 'UNSAFE_RESOURCE',
};

/**
 * The labels the adapters give their actions, in code (hdfc.ts, pnb.ts). A click, open or wait is
 * logged with its label only when the label is one of these; a label from anywhere else, which
 * could carry page text, becomes "page control". A test keeps this list equal to the adapters'.
 */
export const ADAPTER_LABELS: readonly string[] = [
  'Account Summary',
  'Accounts',
  'Back',
  'Confirm logout',
  'Do It Later',
  'FD/RD',
  'Fixed Deposit',
  'Fixed Deposits',
  'Get OTP',
  'HDFC',
  'HDFC page',
  'HDFC popup',
  'Logout',
  'Manage Accounts',
  'Menu',
  'Next page',
  'OK',
  'Open deposit',
  'Proceed Here',
  'SMS option',
  'the page',
];

/** The engine's own fixed action phrases (engine.ts act()); a test keeps them in step. */
export const ENGINE_PHRASES: readonly string[] = [
  'Wait for the password field',
  'Fill username',
  'Fill password',
  'Fill OTP',
  'Fill CAPTCHA',
  'Submit login',
  'Submit OTP',
  'Submit CAPTCHA',
  'Switch to the new bank tab',
  'Return to the bank tab',
  ...ADAPTERS.flatMap((a) => [`Open ${a.displayName} login page`, `Wait for ${a.displayName}'s page to load`]),
];

export function oneOf<T extends string>(v: unknown, list: readonly T[]): T | null {
  return typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : null;
}

export function intIn(v: unknown, lo: number, hi: number): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : null;
}

/** A time in ms since the epoch, from 2020 to 2100. */
export function epochMs(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1_577_836_800_000 && v <= 4_102_444_800_000 ? v : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function uuid(v: unknown): string | null {
  return typeof v === 'string' && UUID.test(v) ? v : null;
}

const VERSION = /^\d{1,4}(\.\d{1,4}){0,3}$/;
export function version(v: unknown): string | null {
  return typeof v === 'string' && VERSION.test(v) ? v : null;
}

export function isoDate(v: unknown): string | null {
  return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

export function errorCode(v: unknown): ErrorCode | null {
  return oneOf(v, ERROR_CODES);
}

/**
 * A page as the engine reported it (pagePath, the path rule), checked again: the host must be one
 * of the adapters' or a fixed placeholder, and every segment must be a listed path word or *.
 * A stored record edited by hand can therefore not smuggle any other text into the log.
 */
export function pageText(v: unknown): string | null {
  if (v === 'about:blank' || v === '(other scheme)' || v === '(not a URL)' || v === OTHER_SITE) return v;
  if (typeof v !== 'string' || v.length > 400) return null;
  const i = v.indexOf(' /');
  if (i < 0 || !BANK_HOSTS.includes(v.slice(0, i))) return null;
  const segs = v.slice(i + 2).split('/');
  if (segs.length > MAX_PATH_SEGMENTS) return null;
  return segs.every((s) => s === '' || s === '*' || PATH_WORDS.includes(s)) ? v : null;
}

const ACTION = /^(Click "(.*)"|Open (.*)|Wait for (.*))$/;
/** What actionText makes of an unknown label; kept as is, so reducing twice gives the same text. */
const REDUCED_ACTIONS = ['page control', 'Click page control', 'Open page control', 'Wait for page control'];

/**
 * An action as the log shows it: one of the engine's phrases, or a click, open or wait whose label
 * is in ADAPTER_LABELS. Any other label becomes "page control", so no text from a bank page or a
 * hostile adapter label reaches the log.
 */
export function actionText(v: unknown): string {
  if (typeof v !== 'string') return 'page control';
  if (ENGINE_PHRASES.includes(v) || REDUCED_ACTIONS.includes(v)) return v;
  const m = ACTION.exec(v);
  if (!m) return 'page control';
  const label = m[2] ?? m[3] ?? m[4];
  if (label !== undefined && ADAPTER_LABELS.includes(label)) return v;
  return `${v.startsWith('Click') ? 'Click' : v.startsWith('Open') ? 'Open' : 'Wait for'} page control`;
}
