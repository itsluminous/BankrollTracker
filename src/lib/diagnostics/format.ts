/**
 * The shared text of a refresh log. Plain text, so it pastes into a chat. formatLog first passes
 * its input through sanitizeRecord (record.ts), the same check a stored record gets when it is
 * read back, so the text holds nothing the allowlist does not name whoever calls it.
 */
import en from '../../locales/en/translation.json';
import { ERROR_CODES } from '@/lib/refresh/types';
import { actionText, errorCode, NET_ERRORS, pageText, version } from './allowlist';
import { LOG_FORMAT, sanitizeRecord, type LogEntry, type LogRecord, type LogStep } from './record';

/** Fixed English reasons (the app's own strings, which name no person, account or amount). */
const REASONS: Readonly<Record<string, string>> = (() => {
  const src = (en as { refresh?: { error?: Record<string, unknown> } }).refresh?.error ?? {};
  const out: Record<string, string> = {};
  for (const code of ERROR_CODES) {
    const text = src[code];
    // A reason is used only when it has no placeholder and no digit run that could be a value.
    if (typeof text === 'string' && !/[{}]/.test(text) && !/\d{4,}/.test(text)) out[code] = text;
  }
  return out;
})();

/** The line that closes every log, saying what it never holds. */
export const NOT_INCLUDED =
  'Not included: names, usernames or customer IDs, account numbers, balances or amounts, passwords, OTPs, CAPTCHAs, cookies, URL queries, page text or HTML, screenshots.';

const pad = (n: number) => String(n).padStart(2, '0');

/** Local time of day, HH:MM:SS. */
export function clockTime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '--:--:--';
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** A duration, 39s or 6m 39s or 1h 02m. */
export function duration(from: number | null, to: number | null): string {
  if (from === null || to === null || !Number.isFinite(from) || !Number.isFinite(to) || to < from) return '?';
  const s = Math.round((to - from) / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${pad(s % 60)}s`;
  return `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
}

/** The device's UTC offset at `ms`, for example UTC+05:30. */
export function utcOffset(ms: number): string {
  const off = -new Date(ms).getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const a = Math.abs(off);
  return `UTC${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

function span(from: number | null, to: number | null): string {
  return `${clockTime(from)} → ${clockTime(to)} (${duration(from, to)})`;
}

function entryLine(e: LogEntry): string {
  const at = clockTime(e.at);
  switch (e.t) {
    case 'page': {
      if (e.page === null) return `     ${at} page   still loading`;
      const page = pageText(e.page) ?? '?';
      return `     ${at} page   ${page} · view ${e.view ?? '?'}${e.notice ? ` · notice ${e.notice}` : ''}${e.loading ? ' · still loading' : ''}`;
    }
    case 'action':
      return `     ${at} action ${actionText(e.text)}`;
    case 'wait': {
      const out =
        e.met === true
          ? `met after ${duration(e.at, e.endAt)}`
          : e.met === false
            ? `timed out after ${duration(e.at, e.endAt)}`
            : e.endAt !== null
              ? `ended after ${duration(e.at, e.endAt)}`
              : 'still waiting';
      return `     ${at} wait   ${e.kind} · limit ${e.limitS}s · ${out}`;
    }
    case 'native':
      return `     ${at} native ${e.code}`;
    case 'net':
      return `     ${at} net    main-frame error ${NET_ERRORS[e.code] ?? 'UNKNOWN'}`;
    case 'blocked':
      return `     ${at} nav    left the bank's site, refused${e.maintenance ? ' (maintenance page)' : ''}`;
    case 'renderer':
      return `     ${at} native bank page renderer stopped`;
    case 'person':
      return `     ${at} person ${e.kind} ${e.outcome}`;
  }
}

function stepLine(s: LogStep): string[] {
  const who = s.account !== null ? ` (account ${s.account}${s.accountKind ? ` ${s.accountKind}` : ''})` : '';
  const code = errorCode(s.errorCode);
  const when = s.startedAt !== null ? span(s.startedAt, s.finishedAt) : 'not started';
  const out = [`  #${s.order} ${s.kind}${who} · ${s.status}${code ? ` · ${code}` : ''} · ${when}`];
  if (code && s.status === 'failed' && REASONS[code]) out.push(`     "${REASONS[code]}"`);
  return out;
}

/** The whole log as it is shown in the preview and shared, byte for byte. */
export function formatLog(input: LogRecord): string {
  const r = sanitizeRecord(input);
  if (!r) return `Balance Tracker refresh log (format ${LOG_FORMAT})\nThis log could not be read.`;
  const out: string[] = [];
  out.push(`Balance Tracker refresh log (format ${LOG_FORMAT})`);
  const e = r.env;
  const v = version(e.version);
  out.push(`${v ? `App ${v}${e.build ? ` (build ${e.build})` : ''}` : 'App version not known'} · ${e.platform}`);
  if (e.android || e.sdk || e.webview || e.layout) {
    const parts: string[] = [];
    if (e.android || e.sdk) parts.push(`Android ${version(e.android) ?? '?'}${e.sdk ? ` (API ${e.sdk})` : ''}`);
    if (e.webview) parts.push(`WebView ${version(e.webview) ?? '?'}`);
    // A size of 1000 px or more is told as "large", so the log holds no 4-digit number but ids, dates, times and versions.
    const size = e.width && e.height ? (e.width < 1000 && e.height < 1000 ? ` ${e.width}x${e.height}` : ' large') : '';
    if (e.layout) parts.push(`${e.layout}${size}${e.orientation ? ` ${e.orientation}` : ''}`);
    out.push(parts.join(' · '));
  }
  if (e.online !== undefined || e.effectiveType) {
    out.push(`Network at the end: ${e.online === true ? 'online' : e.online === false ? 'offline' : '?'}${e.effectiveType ? ` · ${e.effectiveType}` : ''}`);
  }
  out.push(`Times are this device's local time (${utcOffset(r.run.startedAt)}).`);
  out.push('');
  out.push(`Run ${r.run.id} · ${r.run.recordDate} · ${r.run.mode} · ${r.run.status}`);
  if (r.run.parentRunId) out.push(`Retry of ${r.run.parentRunId}`);
  out.push(span(r.run.startedAt, r.run.finishedAt));
  if (r.stepsOnly) out.push('Steps only: this log was built from the database, which keeps no trace of the pages.');
  if (r.dropped > 0) out.push(`${r.dropped > 999 ? 'Over 999' : r.dropped} older trace lines were dropped to keep the log small.`);

  const steps = [...r.steps].sort((a, b) => a.order - b.order);
  let lastLogin: number | null = null;
  for (const s of steps) {
    if (s.login !== lastLogin) {
      lastLogin = s.login;
      const l = r.logins[s.login - 1];
      out.push('');
      out.push(`Login ${s.login} · ${l?.bank ?? '?'} · mode ${l?.modeUsed ?? '?'} (set ${l?.modeSet ?? '?'})`);
    }
    out.push(...stepLine(s));
    for (const x of r.entries) if (x.step === s.order) out.push(entryLine(x));
  }
  out.push('');
  out.push(NOT_INCLUDED);
  return out.join('\n');
}

/** How a run did, for the list: stopped, failed (nothing done) or partly done. */
export type RunOutcome = 'stopped' | 'failed' | 'partial' | 'interrupted';

export function runOutcome(r: LogRecord): RunOutcome {
  if (r.run.status === 'cancelled') return 'stopped';
  if (r.run.status === 'running') return 'interrupted';
  return r.steps.some((s) => s.status === 'done') ? 'partial' : 'failed';
}

/** The first failed step's error code, for the list's one-line reason. */
export function firstFailure(r: LogRecord): string | null {
  const s = [...r.steps].sort((a, b) => a.order - b.order).find((x) => x.status === 'failed' && x.errorCode);
  return s?.errorCode ?? null;
}

/** Banks of the run in login order, without repeats. */
export function runBanks(r: LogRecord): string[] {
  return [...new Set(r.logins.map((l) => l.bank ?? '?'))];
}

/** A file name for Download, from the run's start: refresh-log-2026-12-12-0914.txt. */
export function logFileName(r: LogRecord): string {
  const d = new Date(r.run.startedAt);
  return `refresh-log-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.txt`;
}
