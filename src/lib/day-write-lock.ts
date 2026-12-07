/**
 * One write to the daily records at a time, inside this app. The manual save
 * (persistManualDay) and the refresh sink each read the day and then call
 * upsert_daily_snapshot with rows computed from that read; holding this lock
 * across the read and the write keeps one from landing between the other's
 * read and write and being overwritten by stale rows. It does not cover
 * another device, which only a database-side rule could.
 *
 * A holder keeps the lock at most `holdMs` (a request that never answers must
 * not block every later save); after that the next writer goes ahead.
 */
export const DAY_WRITE_HOLD_MS = 30_000;

let tail: Promise<void> = Promise.resolve();

export function withDayWriteLock<T>(fn: () => Promise<T>, holdMs: number = DAY_WRITE_HOLD_MS): Promise<T> {
  const prior = tail;
  const run = prior.then(() => fn());
  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  tail = prior.then(
    () =>
      new Promise<void>((release) => {
        const timer = setTimeout(release, holdMs);
        void settled.then(() => {
          clearTimeout(timer);
          release();
        });
      }),
  );
  return run;
}
