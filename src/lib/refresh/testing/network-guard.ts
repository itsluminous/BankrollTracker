/**
 * Makes every network API throw for the duration of a test file, so no
 * refresh test can reach a bank or Supabase even by mistake.
 * Call blockNetwork() at the top of a test file.
 */
export class NetworkBlockedError extends Error {
  constructor(api: string) {
    super(`Network access is blocked in refresh tests (${api})`);
    this.name = 'NetworkBlockedError';
  }
}

export function blockNetwork(): void {
  const g = globalThis as Record<string, unknown>;
  const saved: Record<string, unknown> = {};
  const apis = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource'];

  beforeAll(() => {
    for (const api of apis) {
      saved[api] = g[api];
      g[api] = function blocked() {
        throw new NetworkBlockedError(api);
      };
    }
    if (typeof navigator !== 'undefined') {
      Object.defineProperty(navigator, 'sendBeacon', {
        configurable: true,
        value: () => {
          throw new NetworkBlockedError('sendBeacon');
        },
      });
    }
  });

  afterAll(() => {
    for (const api of apis) g[api] = saved[api];
  });
}
