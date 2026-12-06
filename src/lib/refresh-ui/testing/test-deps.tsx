/**
 * Test-only: refresh dependencies over the engine's example bank and fake
 * host, and a pump that advances a FakeClock inside React's act() until a
 * condition holds. Uses fs-backed fixtures, so it is for Jest only.
 */
import { act } from '@testing-library/react';
import { FakeClock, MemoryRefreshStore, MemoryResultSink, type LoginTarget, type RefreshStore, type SecretResolver } from '@/lib/refresh';
import { exampleAdapter } from '@/lib/refresh/adapters/example';
import { exampleHost, exampleLogin, type ExampleScenario } from '@/lib/refresh/testing/scenario';
import type { FakeHost } from '@/lib/refresh/testing/fake-host';
import type { BankPageProps, RefreshDeps } from '../deps';
import { createScreenHolder } from '../screen-awake';

export interface TestDeps extends RefreshDeps {
  clock: FakeClock;
  sink: MemoryResultSink;
  hosts: FakeHost[];
  vaultCalls: number;
  /** Every keep-screen-on value sent to the (fake) ScreenAwake plugin, in order. */
  screenCalls: boolean[];
}

let idSeq = 0;

export function TestBankPage({ interactive, origin }: BankPageProps) {
  return (
    <div data-testid="bank-page" data-interactive={String(interactive)}>
      {origin ?? 'no page'}
    </div>
  );
}

export function testDeps(o: {
  scenario?: ExampleScenario;
  logins?: LoginTarget[];
  web?: boolean;
  locked?: boolean;
  store?: RefreshStore;
  clock?: FakeClock;
  smsCode?: string;
} = {}): TestDeps {
  const clock = o.clock ?? new FakeClock();
  const logins = o.logins ?? [exampleLogin()];
  const sink = new MemoryResultSink();
  const vault: SecretResolver = { resolve: async () => 'unused: the example host has its own vault' };
  const screen = createScreenHolder(() => ({
    setKeepScreenOn: async ({ on }: { on: boolean }) => {
      deps.screenCalls.push(on);
    },
  }));
  const deps: TestDeps = {
    clock,
    sink,
    hosts: [],
    vaultCalls: 0,
    screenCalls: [],
    store: o.store ?? new MemoryRefreshStore(),
    loadLogins: async () => logins,
    getUnlockedVault: async () => {
      deps.vaultCalls++;
      return o.locked ? null : vault;
    },
    newId: () => `t-${++idSeq}`,
    platform: o.web
      ? null
      : {
          device: 'Test device',
          adapters: [exampleAdapter],
          createHost: () => {
            const h = exampleHost(clock, o.scenario, logins.map((l) => l.id));
            deps.hosts.push(h);
            return h;
          },
          BankPage: TestBankPage,
          holdScreenOn: () => screen.hold(),
          ...(o.smsCode
            ? {
                smsAutofill: {
                  listen: (signal: AbortSignal) =>
                    clock.sleep(3000, signal).then(
                      () => o.smsCode ?? null,
                      () => null,
                    ),
                },
              }
            : {}),
        },
  };
  return deps;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/**
 * Advances the fake clock timer by timer, flushing React updates, until
 * `until()` is true. `onTick` runs between steps (to answer a prompt, for example).
 */
export async function pump(clock: FakeClock, until: () => boolean, onTick?: () => void, maxSteps = 20_000): Promise<void> {
  for (let i = 0; i < maxSteps; i++) {
    await act(async () => {
      await flush();
    });
    onTick?.();
    if (until()) return;
    let advanced = false;
    await act(async () => {
      advanced = clock.advanceToNext();
      await flush();
    });
    if (!advanced) {
      await act(async () => {
        await flush();
      });
      onTick?.();
      if (until()) return;
      if (!clock.pendingTimers) throw new Error('pump: stuck with no pending timers');
    }
  }
  throw new Error('pump: too many steps');
}
