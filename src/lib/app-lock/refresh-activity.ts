/**
 * Whether a bank refresh is in progress anywhere in the app: a run, or a bank page handed over to
 * finish by hand. The refresh launcher reports it (useReportRefreshBusy); the app lock reads it
 * to hold a due lock until the refresh ends. It only ever delays a lock; it never unlocks.
 */
import { useEffect, useId, useSyncExternalStore } from 'react';

const busy = new Set<string>();
const listeners = new Set<() => void>();

function emit() {
  for (const l of Array.from(listeners)) l();
}

export function setRefreshBusy(reporter: string, isBusy: boolean): void {
  const had = busy.has(reporter);
  if (isBusy === had) return;
  if (isBusy) busy.add(reporter);
  else busy.delete(reporter);
  emit();
}

export function isRefreshBusy(): boolean {
  return busy.size > 0;
}

export function subscribeRefreshBusy(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** For tests: forget every reporter. */
export function resetRefreshActivity(): void {
  busy.clear();
  emit();
}

/** Reports this component's refresh as busy or not; it stops counting when the component unmounts. */
export function useReportRefreshBusy(isBusy: boolean): void {
  const id = useId();
  useEffect(() => {
    setRefreshBusy(id, isBusy);
  }, [id, isBusy]);
  useEffect(() => () => setRefreshBusy(id, false), [id]);
}

export function useRefreshBusy(): boolean {
  return useSyncExternalStore(subscribeRefreshBusy, isRefreshBusy, () => false);
}
