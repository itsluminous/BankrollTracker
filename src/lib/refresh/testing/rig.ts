/**
 * Builds an engine over the example bank for tests: fake clock, fake host,
 * in-memory store and sink, scripted prompter, and an event recorder.
 */
import type { BankAdapter } from '../adapter';
import { exampleAdapter } from '../adapters/example';
import { FakeClock } from '../clock';
import { RefreshEngine, type EngineOptions, type RunInput } from '../engine';
import type { RefreshEvent } from '../events';
import { MemoryResultSink } from '../prompter';
import { MemoryRefreshStore } from '../storage';
import type { LoginTarget } from '../types';
import { exampleHost, exampleLogin, ScriptedPrompter, settle, type Answer, type ExampleScenario } from './scenario';

export interface Rig {
  clock: FakeClock;
  host: ReturnType<typeof exampleHost>;
  store: MemoryRefreshStore;
  sink: MemoryResultSink;
  prompter: ScriptedPrompter;
  engine: RefreshEngine;
  events: RefreshEvent[];
  logins: LoginTarget[];
  run(input?: Partial<RunInput>): ReturnType<RefreshEngine['run']>;
}

export interface RigOptions {
  scenario?: ExampleScenario;
  answers?: Answer[];
  logins?: LoginTarget[];
  adapter?: BankAdapter;
  options?: Partial<EngineOptions>;
  store?: MemoryRefreshStore;
  clock?: FakeClock;
}

let idSeq = 0;

export function rig(o: RigOptions = {}): Rig {
  const clock = o.clock ?? new FakeClock();
  const logins = o.logins ?? [exampleLogin()];
  const host = exampleHost(clock, o.scenario, logins.map((l) => l.id));
  const store = o.store ?? new MemoryRefreshStore();
  const sink = new MemoryResultSink();
  const prompter = new ScriptedPrompter(clock, [...(o.answers ?? [])]);
  const engine = new RefreshEngine(
    { host, adapters: [o.adapter ?? exampleAdapter], store, sink, prompter, clock, newId: () => `id-${++idSeq}` },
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
    logins,
    run: (input = {}) =>
      settle(
        clock,
        engine.run({ recordDate: '2026-12-05', mode: 'full', logins, onEvent: (e) => events.push(e), ...input }),
      ),
  };
}

export const stepCodes = (summary: { steps: Array<{ kind: string; accountLast4: string | null; status: string; errorCode: string | null }> }) =>
  summary.steps.map((s) => `${s.kind}${s.accountLast4 ? `:${s.accountLast4}` : ''}=${s.status}${s.errorCode ? `(${s.errorCode})` : ''}`);
