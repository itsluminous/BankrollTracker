/**
 * One write to the daily records at a time, inside this app. The manual save
 * (persistManualDay) and the refresh sink each read the day and then call
 * upsert_daily_snapshot with rows computed from that read; holding this lock
 * across the read and the write keeps one from landing between the other's
 * read and write and being overwritten by stale rows. It does not cover
 * another device, which only a database-side rule could.
 */
let tail: Promise<unknown> = Promise.resolve();

export function withDayWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = tail.then(() => fn());
  tail = run.catch(() => undefined);
  return run;
}
