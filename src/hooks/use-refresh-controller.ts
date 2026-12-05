'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getRetryOffer,
  RefreshEngine,
  type LoginTarget,
  type RefreshRun,
  type RefreshStep,
  type SecretResolver,
} from '@/lib/refresh';
import { recordDateOf, type RefreshDeps } from '@/lib/refresh-ui/deps';
import { UiPrompter } from '@/lib/refresh-ui/ui-prompter';
import { reduceRunView, type RunView } from '@/lib/refresh-ui/view-state';

export type RefreshChoice = 'retry' | 'full';

export interface OfferInfo {
  runId: string;
  startedAt: number;
  unfinished: RefreshStep[];
}

export type ControllerState =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'load_failed' }
  | { phase: 'web'; lastRun: RefreshRun | null; unfinished: RefreshStep[]; loadFailed?: boolean }
  | { phase: 'no_logins' }
  | { phase: 'ready'; offer: OfferInfo | null; locked: boolean }
  | { phase: 'running'; view: RunView | null }
  | { phase: 'finished'; view: RunView; storeFailed: boolean }
  | { phase: 'start_failed' };

export type RefreshBadge = 'idle' | 'running' | 'needs_you' | 'partial';

export interface RefreshController {
  state: ControllerState;
  logins: LoginTarget[];
  badge: RefreshBadge;
  /** Loads logins and the retry offer (or, on the web, the last run). */
  open(): Promise<void>;
  start(choice: RefreshChoice): Promise<void>;
  /** From the summary: retries what the run just shown did not finish. */
  retryFailed(): Promise<void>;
  stop(): void;
  answer(stepId: string, value: string): boolean;
  skip(stepId: string): boolean;
  /** After a finished run, back to idle. Does nothing while a run is going. */
  reset(): void;
}

/**
 * Owns at most one engine run. The run keeps going when the dialog closes
 * (the header badge shows it); it stops on stop() or unmount.
 *
 * Credentials: the vault resolver from getUnlockedVault() is passed straight
 * to the host for one run and never put in React state.
 */
export function useRefreshController(deps: RefreshDeps): RefreshController {
  const [state, setState] = useState<ControllerState>({ phase: 'idle' });
  const [logins, setLogins] = useState<LoginTarget[]>([]);
  const [knownPartial, setKnownPartial] = useState(false);
  const prompter = useMemo(() => new UiPrompter(), []);
  const runningRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const loginsRef = useRef<LoginTarget[]>([]);
  // Each open() takes a number; reset() and a newer open() make older results stale.
  const loadSeqRef = useRef(0);
  const depsRef = useRef(deps);
  depsRef.current = deps;

  const safeSet = useCallback((s: ControllerState) => {
    if (mountedRef.current) setState(s);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  // For the header badge only: a failed read leaves the badge idle.
  useEffect(() => {
    let live = true;
    const d = depsRef.current;
    getRetryOffer(d.store, recordDateOf(d.clock), d.clock.now()).then(
      (offer) => live && setKnownPartial(offer !== null),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  const open = useCallback(async () => {
    if (runningRef.current) return;
    const d = depsRef.current;
    const seq = ++loadSeqRef.current;
    const live = () => seq === loadSeqRef.current && mountedRef.current;
    safeSet({ phase: 'loading' });
    const today = recordDateOf(d.clock);
    try {
      const list = await d.loadLogins();
      if (!live()) return;
      loginsRef.current = list;
      setLogins(list);
      if (!d.platform) {
        const lastRun = await d.store.latestRun(today);
        // A run still going on the phone has not failed anything yet.
        const unfinished =
          lastRun && lastRun.status !== 'running' ? (await d.store.listSteps(lastRun.id)).filter((s) => s.status !== 'done') : [];
        if (live()) safeSet({ phase: 'web', lastRun, unfinished });
        return;
      }
      if (list.length === 0) {
        safeSet({ phase: 'no_logins' });
        return;
      }
      const offer = await getRetryOffer(d.store, today, d.clock.now());
      if (!live()) return;
      setKnownPartial(offer !== null);
      safeSet({
        phase: 'ready',
        locked: false,
        offer: offer ? { runId: offer.run.id, startedAt: offer.run.startedAt, unfinished: offer.unfinished } : null,
      });
    } catch {
      if (!live()) return;
      // On the web, manual entry needs none of these reads: keep the panel.
      safeSet(d.platform ? { phase: 'load_failed' } : { phase: 'web', lastRun: null, unfinished: [], loadFailed: true });
    }
  }, [safeSet]);

  const run = useCallback(
    async (parentRunId: string | null, offerForLocked: OfferInfo | null) => {
      const d = depsRef.current;
      const platform = d.platform;
      if (!platform || runningRef.current) return;
      runningRef.current = true;
      try {
        let vault: SecretResolver | null;
        try {
          vault = await d.getUnlockedVault();
        } catch {
          vault = null;
        }
        if (!mountedRef.current) {
          // Unmounted while the vault was being unlocked: never start a run nobody can see or stop.
          vault = null;
          return;
        }
        if (!vault) {
          let offer = offerForLocked;
          if (offer && offer.unfinished.length === 0) {
            const steps = await d.store.listSteps(offer.runId).catch(() => [] as RefreshStep[]);
            offer = { ...offer, unfinished: steps.filter((st) => st.status !== 'done') };
          }
          safeSet({ phase: 'ready', offer, locked: true });
          return;
        }
        const ac = new AbortController();
        abortRef.current = ac;
        let view: RunView | null = null;
        safeSet({ phase: 'running', view: null });
        const engine = new RefreshEngine(
          {
            host: platform.createHost(vault),
            adapters: platform.adapters,
            store: d.store,
            sink: d.sink,
            prompter,
            clock: d.clock,
            newId: d.newId,
          },
          d.engineOptions,
        );
        vault = null;
        try {
          await engine.run({
            recordDate: recordDateOf(d.clock),
            mode: parentRunId ? 'retry_failed' : 'full',
            ...(parentRunId ? { parentRunId } : {}),
            logins: loginsRef.current,
            signal: ac.signal,
            onEvent: (e) => {
              view = reduceRunView(view, e);
              safeSet({ phase: 'running', view });
            },
          });
          const done: RunView = view!;
          if (mountedRef.current) setKnownPartial(done.summary?.status === 'partial' || done.summary?.status === 'cancelled');
          safeSet({ phase: 'finished', view: done, storeFailed: false });
        } catch {
          const v: RunView | null = view;
          if (v && (v as RunView).summary) {
            if (mountedRef.current) setKnownPartial(true);
            safeSet({ phase: 'finished', view: v, storeFailed: true });
          } else {
            safeSet({ phase: 'start_failed' });
          }
        } finally {
          abortRef.current = null;
        }
      } finally {
        runningRef.current = false;
      }
    },
    [prompter, safeSet],
  );

  const start = useCallback(
    async (choice: RefreshChoice) => {
      const offer = state.phase === 'ready' ? state.offer : null;
      await run(choice === 'retry' && offer ? offer.runId : null, offer);
    },
    [run, state],
  );

  const retryFailed = useCallback(async () => {
    if (state.phase !== 'finished' || !state.view.summary) return;
    const s = state.view.summary;
    if (s.retryableStepIds.length === 0) return;
    await run(s.runId, { runId: s.runId, startedAt: s.startedAt, unfinished: [] });
  }, [run, state]);

  const stop = useCallback(() => abortRef.current?.abort(), []);
  const answer = useCallback((stepId: string, value: string) => prompter.answer(stepId, value), [prompter]);
  const skip = useCallback((stepId: string) => prompter.skip(stepId), [prompter]);
  const reset = useCallback(() => {
    if (runningRef.current) return;
    loadSeqRef.current++;
    safeSet({ phase: 'idle' });
  }, [safeSet]);

  const badge: RefreshBadge =
    state.phase === 'running'
      ? state.view?.prompt
        ? 'needs_you'
        : 'running'
      : knownPartial
        ? 'partial'
        : 'idle';

  return { state, logins, badge, open, start, retryFailed, stop, answer, skip, reset };
}
