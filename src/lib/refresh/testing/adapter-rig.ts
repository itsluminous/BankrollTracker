/**
 * An engine rig over any adapter and any FakeHost, for tests of banks other
 * than the example one. Same parts as rig.ts: fake clock, in-memory store and
 * sink, scripted prompter, event recorder. Nothing here contacts a site.
 */
import type { BankAdapter } from '../adapter';
import { FakeClock } from '../clock';
import { RefreshEngine, type EngineOptions, type RunInput } from '../engine';
import type { RefreshEvent } from '../events';
import { MemoryResultSink } from '../prompter';
import { MemoryRefreshStore } from '../storage';
import type { LoginTarget } from '../types';
import type { FakeHost } from './fake-host';
import { ScriptedPrompter, settle, type Answer } from './scenario';

export interface AdapterRig {
  clock: FakeClock;
  host: FakeHost;
  store: MemoryRefreshStore;
  sink: MemoryResultSink;
  prompter: ScriptedPrompter;
  engine: RefreshEngine;
  events: RefreshEvent[];
  run(input?: Partial<RunInput>): ReturnType<RefreshEngine['run']>;
}

export interface AdapterRigOptions {
  adapter: BankAdapter;
  /** Builds the host on the rig's clock. */
  host: (clock: FakeClock) => FakeHost;
  logins: LoginTarget[];
  answers?: Answer[];
  options?: Partial<EngineOptions>;
  clock?: FakeClock;
  store?: MemoryRefreshStore;
}

let idSeq = 0;

export function adapterRig(o: AdapterRigOptions): AdapterRig {
  const clock = o.clock ?? new FakeClock();
  const host = o.host(clock);
  const store = o.store ?? new MemoryRefreshStore();
  const sink = new MemoryResultSink();
  const prompter = new ScriptedPrompter(clock, [...(o.answers ?? [])]);
  const engine = new RefreshEngine(
    { host, adapters: [o.adapter], store, sink, prompter, clock, newId: () => `ar-${++idSeq}` },
    o.options,
  );
  const events: RefreshEvent[] = [];
  return {
    clock,
    host,
    store,
    sink,
    prompter,
    engine,
    events,
    run: (input = {}) =>
      settle(clock, engine.run({ recordDate: '2026-12-05', mode: 'full', logins: o.logins, onEvent: (e) => events.push(e), ...input })),
  };
}

/** Selectors the engine filled, in order. */
export const fills = (host: FakeHost): string[] =>
  host.log.filter((a) => a.op === 'fill').map((a) => (a as { selector: string }).selector);
