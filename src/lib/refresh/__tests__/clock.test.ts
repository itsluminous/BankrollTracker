import { FakeClock, systemClock } from '../clock';

describe('FakeClock', () => {
  it('resolves sleeps only when time reaches them, in order', async () => {
    const clock = new FakeClock(0);
    const order: string[] = [];
    clock.sleep(300).then(() => order.push('300'));
    clock.sleep(100).then(() => order.push('100'));
    clock.advance(99);
    await Promise.resolve();
    expect(order).toEqual([]);
    clock.advance(1);
    await Promise.resolve();
    expect(order).toEqual(['100']);
    clock.advance(1000);
    await Promise.resolve();
    expect(order).toEqual(['100', '300']);
    expect(clock.now()).toBe(1100);
  });

  it('rejects an aborted sleep with AbortError and drops its timer', async () => {
    const clock = new FakeClock(0);
    const ac = new AbortController();
    const p = clock.sleep(5 * 60 * 1000, ac.signal);
    expect(clock.pendingTimers).toBe(1);
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(clock.pendingTimers).toBe(0);
  });

  it('advanceToNext jumps straight to a 5-minute timer', async () => {
    const clock = new FakeClock(1000);
    const p = clock.sleep(5 * 60 * 1000);
    expect(clock.advanceToNext()).toBe(true);
    await p;
    expect(clock.now()).toBe(1000 + 300_000);
    expect(clock.advanceToNext()).toBe(false);
  });
});

describe('systemClock', () => {
  it('rejects at once when the signal is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(systemClock.sleep(10_000, ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });
});
