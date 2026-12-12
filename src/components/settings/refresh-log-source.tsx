"use client";

import * as React from 'react';
import { isRefreshAvailable } from '@/lib/refresh/hosts';
import { databaseLogSource, deviceLogSource, type RefreshLogSource } from '@/lib/diagnostics/source';
import { appRefreshLogStore } from '@/lib/diagnostics/store';
import { createLogSharer, type LogSharer } from '@/lib/diagnostics/share';
import type { LogRecord } from '@/lib/diagnostics/record';
import { useDataClient } from '@/components/vault/vault-context';

/** Tests and the dev preview give their own source and sharer; the app leaves these unset. */
export const RefreshLogSourceContext = React.createContext<RefreshLogSource | null>(null);
export const LogSharerContext = React.createContext<LogSharer | null>(null);

/** The phone's own logs in the Android app, the database's step lists in a browser. */
export function useRefreshLogSource(): RefreshLogSource | null {
  const given = React.useContext(RefreshLogSourceContext);
  const { client } = useDataClient();
  return React.useMemo(() => {
    if (given) return given;
    if (isRefreshAvailable()) {
      const store = appRefreshLogStore();
      return store ? deviceLogSource(store) : null;
    }
    return client ? databaseLogSource(client) : null;
  }, [given, client]);
}

export function useLogSharer(): LogSharer {
  const given = React.useContext(LogSharerContext);
  return React.useMemo(() => given ?? createLogSharer(), [given]);
}

export type LogsState = { status: 'loading' } | { status: 'failed' } | { status: 'ready'; records: LogRecord[] };

/** The unfinished runs of the last 10 days, loaded once per source. */
export function useRefreshLogs(): { state: LogsState; source: RefreshLogSource | null; reload: () => void } {
  const source = useRefreshLogSource();
  const [state, setState] = React.useState<LogsState>({ status: 'loading' });
  const [epoch, setEpoch] = React.useState(0);
  React.useEffect(() => {
    if (!source) return;
    let live = true;
    setState({ status: 'loading' });
    source.list().then(
      (records) => live && setState({ status: 'ready', records }),
      () => live && setState({ status: 'failed' }),
    );
    return () => {
      live = false;
    };
  }, [source, epoch]);
  return { state, source, reload: () => setEpoch((n) => n + 1) };
}
