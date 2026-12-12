/**
 * Where refresh logs are kept: the app WebView's localStorage, one key per run (the app keeps its
 * other on-device settings there too). Limits (DESIGN.md section 3): 10 days, 20 runs, and per run
 * 400 entries and 64 KB; the oldest entries of a run go first, then the oldest runs. Records are
 * checked by sanitizeRecord on every read, and a key that does not hold a valid record is removed.
 */
import { LOG_FORMAT, MAX_ENTRIES, sanitizeRecord, type LogRecord } from './record';

export const LOG_KEY_PREFIX = 'bankroll.refreshLog.v1.';
export const MAX_LOG_DAYS = 10;
export const MAX_LOG_RUNS = 20;
export const MAX_LOG_ENTRIES = MAX_ENTRIES;
export const MAX_LOG_BYTES = 64 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The part of the Web Storage API the store uses (localStorage, or a map in tests). */
export interface KeyValueStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function byteLength(s: string): number {
  return typeof TextEncoder === 'function' ? new TextEncoder().encode(s).length : s.length * 3;
}

/** Runs being recorded now in this app: never pruned, and not counted toward the 20 kept. */
const recording = new Set<string>();
export function setRecording(runId: string, on: boolean): void {
  if (on) recording.add(runId);
  else recording.delete(runId);
}
export function isRecording(runId: string): boolean {
  return recording.has(runId);
}

/**
 * Drops `count` entries, oldest first, from steps that ended done; only when those run out, the
 * oldest of the rest. So the lines under a step that failed are the last to go.
 */
export function dropOldest(record: LogRecord, count: number): LogRecord {
  if (count <= 0) return record;
  const done = new Set(record.steps.filter((s) => s.status === 'done').map((s) => s.order));
  const drop = new Set<number>();
  for (let i = 0; i < record.entries.length && drop.size < count; i++) if (done.has(record.entries[i].step)) drop.add(i);
  for (let i = 0; i < record.entries.length && drop.size < count; i++) drop.add(i);
  return { ...record, entries: record.entries.filter((_, i) => !drop.has(i)), dropped: record.dropped + drop.size };
}

/** The record cut to the per-run limits: at most 400 entries and 64 KB (dropOldest decides which go). */
export function withinLimits(record: LogRecord): { record: LogRecord; json: string } {
  let r = dropOldest(record, record.entries.length - MAX_LOG_ENTRIES);
  let json = JSON.stringify(r);
  while (byteLength(json) > MAX_LOG_BYTES && r.entries.length > 0) {
    // Drop about a tenth at a time, so a large record needs few passes.
    r = dropOldest(r, Math.max(1, Math.ceil(r.entries.length / 10)));
    json = JSON.stringify(r);
  }
  return { record: r, json };
}

/** A storage-full error (QuotaExceededError; Firefox's NS_ERROR_DOM_QUOTA_REACHED). */
function isQuotaError(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const { name, code } = e as { name?: unknown; code?: unknown };
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22 || code === 1014;
}

export class RefreshLogStore {
  constructor(
    private readonly storage: KeyValueStorage,
    private readonly now: () => number = Date.now,
  ) {}

  /** The storage keys of every kept log. */
  keys(): string[] {
    const out: string[] = [];
    try {
      for (let i = 0; i < this.storage.length; i++) {
        const k = this.storage.key(i);
        if (k && k.startsWith(LOG_KEY_PREFIX)) out.push(k);
      }
    } catch {
      // Storage that cannot be listed holds no log we can show.
    }
    return out;
  }

  /**
   * Every kept record, newest first, after pruning: records past 10 days or beyond the newest 20
   * are removed, and so is any key that does not hold a valid record. A run being recorded now is
   * never removed and does not count toward the 20.
   */
  list(): LogRecord[] {
    const cutoff = this.now() - MAX_LOG_DAYS * DAY_MS;
    const kept: LogRecord[] = [];
    for (const k of this.keys()) {
      let rec: LogRecord | null = null;
      try {
        const raw = this.storage.getItem(k);
        rec = raw ? sanitizeRecord(JSON.parse(raw)) : null;
      } catch {
        rec = null;
      }
      if (rec && isRecording(rec.run.id) && k === LOG_KEY_PREFIX + rec.run.id) {
        kept.push(rec);
        continue;
      }
      if (!rec || k !== LOG_KEY_PREFIX + rec.run.id || rec.run.startedAt < cutoff) {
        this.remove(k);
        continue;
      }
      kept.push(rec);
    }
    kept.sort((a, b) => b.run.startedAt - a.run.startedAt);
    let ended = 0;
    return kept.filter((r) => {
      if (isRecording(r.run.id)) return true;
      if (++ended <= MAX_LOG_RUNS) return true;
      this.remove(LOG_KEY_PREFIX + r.run.id);
      return false;
    });
  }

  get(runId: string): LogRecord | null {
    return this.list().find((r) => r.run.id === runId) ?? null;
  }

  /**
   * Stores the record within its limits. When storage is full, older runs make room. Pruning runs
   * when a run's key is first written and when the run has ended, not on every save. Never throws.
   */
  save(record: LogRecord): void {
    if (record.v !== LOG_FORMAT) return;
    try {
      const { json } = withinLimits(record);
      const key = LOG_KEY_PREFIX + record.run.id;
      const isNew = this.storage.getItem(key) === null;
      for (let attempt = 0; attempt < MAX_LOG_RUNS; attempt++) {
        try {
          this.storage.setItem(key, json);
          break;
        } catch (e) {
          // Only a full store is worth making room in; any other failure is given up on.
          if (!isQuotaError(e)) return;
          const others = this.list().filter((r) => r.run.id !== record.run.id && !isRecording(r.run.id));
          const oldest = others[others.length - 1];
          if (!oldest) return;
          this.remove(LOG_KEY_PREFIX + oldest.run.id);
        }
      }
      if (isNew || record.run.status !== 'running') this.list();
    } catch {
      // The log must never stop a refresh.
    }
  }

  delete(runId: string): void {
    this.remove(LOG_KEY_PREFIX + runId);
  }

  private remove(key: string): void {
    try {
      this.storage.removeItem(key);
    } catch {
      // Nothing more can be done.
    }
  }
}

/** Who the kept logs belong to: the signed-in user's id when they were written. */
export const LOG_OWNER_KEY = 'bankroll.refreshLogOwner.v1';

/** Removes every kept log and the owner mark. */
export function clearLogs(storage: KeyValueStorage): void {
  try {
    for (const k of new RefreshLogStore(storage).keys()) storage.removeItem(k);
    storage.removeItem(LOG_OWNER_KEY);
  } catch {
    // Without storage there are no logs to clear.
  }
}

/**
 * Keeps the device's logs to one user. Called with the signed-in user's id once it is known: when
 * it is not the user the logs were written for, their logs go before any is shown. A missing user
 * changes nothing (an expired session read offline also reports none); signing out calls clearLogs.
 */
export function bindLogsToUser(storage: KeyValueStorage, userId: string): void {
  try {
    const owner = storage.getItem(LOG_OWNER_KEY);
    if (owner === userId) return;
    if (owner !== null || new RefreshLogStore(storage).keys().length > 0) clearLogs(storage);
    storage.setItem(LOG_OWNER_KEY, userId);
  } catch {
    // Without storage there are no logs to keep apart.
  }
}

/** clearLogs on this app's localStorage, after the person signed out. Never throws. */
export function clearDeviceLogs(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) clearLogs(window.localStorage);
  } catch {
    // No storage, no logs.
  }
}

/** The app's store, or null where there is no localStorage (server render, a locked-down browser). */
export function appRefreshLogStore(): RefreshLogStore | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return new RefreshLogStore(window.localStorage);
  } catch {
    return null;
  }
}
