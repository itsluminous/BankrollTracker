import { initialState, isLocked, reduce, type AppLockState } from '../machine';

const MIN = 60_000;
const unlocked: AppLockState = { status: 'unlocked', hiddenAt: null };
const shown = (now: number, timeoutMs = 5 * MIN, refreshBusy = false) => ({ type: 'shown' as const, now, timeoutMs, refreshBusy });

describe('app lock state machine', () => {
  it('starts locked on a cold start when the lock is on, and off when it is off', () => {
    expect(initialState(true)).toEqual({ status: 'locked', reason: 'cold-start' });
    expect(initialState(false)).toEqual({ status: 'disabled' });
    expect(isLocked(initialState(true))).toBe(true);
    expect(reduce(unlocked, { type: 'init', active: true })).toEqual({ status: 'locked', reason: 'cold-start' });
  });

  it('stays unlocked after a return within the timeout', () => {
    const away = reduce(unlocked, { type: 'hidden', now: 1_000 });
    expect(away).toEqual({ status: 'unlocked', hiddenAt: 1_000 });
    expect(reduce(away, shown(1_000 + 5 * MIN - 1))).toEqual(unlocked);
  });

  it('locks after a return at or past the timeout', () => {
    const away = reduce(unlocked, { type: 'hidden', now: 1_000 });
    expect(reduce(away, shown(1_000 + 5 * MIN))).toEqual({ status: 'locked', reason: 'timeout' });
    expect(reduce(away, shown(1_000 + 60 * MIN))).toEqual({ status: 'locked', reason: 'timeout' });
  });

  it('locks on any return with "Immediately"', () => {
    const away = reduce(unlocked, { type: 'hidden', now: 1_000 });
    expect(reduce(away, shown(1_000, 0))).toEqual({ status: 'locked', reason: 'timeout' });
  });

  it('counts from the first hide, not a later one', () => {
    let s = reduce(unlocked, { type: 'hidden', now: 1_000 });
    s = reduce(s, { type: 'hidden', now: 1_000 + 4 * MIN });
    expect(reduce(s, shown(1_000 + 5 * MIN))).toEqual({ status: 'locked', reason: 'timeout' });
  });

  it('locks when the clock went backwards while away (fails closed)', () => {
    const away = reduce(unlocked, { type: 'hidden', now: 10 * MIN });
    expect(reduce(away, shown(MIN))).toEqual({ status: 'locked', reason: 'timeout' });
  });

  it('a show without a hide changes nothing', () => {
    expect(reduce(unlocked, shown(99 * MIN, 0))).toEqual(unlocked);
  });

  it('holds a lock that falls due during a refresh, and shows it when the refresh ends', () => {
    const away = reduce(unlocked, { type: 'hidden', now: 0 });
    const held = reduce(away, shown(20 * MIN, 5 * MIN, true));
    expect(held).toEqual({ status: 'pending-lock' });
    expect(isLocked(held)).toBe(false);
    // Still held while the refresh goes on, through more trips to the background.
    expect(reduce(reduce(held, { type: 'hidden', now: 21 * MIN }), shown(40 * MIN, 5 * MIN, true))).toEqual(held);
    // Never unlocked from the pending state: only the prompt opens it.
    expect(reduce(held, { type: 'unlocked' })).toEqual(held);
    expect(reduce(held, { type: 'refresh-idle' })).toEqual({ status: 'locked', reason: 'timeout' });
  });

  it('a refresh within the timeout does not hold anything', () => {
    const away = reduce(unlocked, { type: 'hidden', now: 0 });
    expect(reduce(away, shown(MIN, 5 * MIN, true))).toEqual(unlocked);
    expect(reduce(unlocked, { type: 'refresh-idle' })).toEqual(unlocked);
  });

  it('only a successful unlock opens a locked app', () => {
    const locked: AppLockState = { status: 'locked', reason: 'timeout' };
    expect(reduce(locked, { type: 'hidden', now: 0 })).toEqual(locked);
    expect(reduce(locked, shown(99 * MIN))).toEqual(locked);
    expect(reduce(locked, { type: 'refresh-idle' })).toEqual(locked);
    expect(reduce(locked, { type: 'enabled' })).toEqual(locked);
    expect(reduce(locked, { type: 'unlocked' })).toEqual(unlocked);
  });

  it('turning it on from Settings starts unlocked; off disables', () => {
    expect(reduce({ status: 'disabled' }, { type: 'enabled' })).toEqual(unlocked);
    expect(reduce(unlocked, { type: 'disabled' })).toEqual({ status: 'disabled' });
    expect(reduce({ status: 'locked', reason: 'cold-start' }, { type: 'disabled' })).toEqual({ status: 'disabled' });
  });

  it('a disabled lock ignores time away', () => {
    const off: AppLockState = { status: 'disabled' };
    expect(reduce(reduce(off, { type: 'hidden', now: 0 }), shown(99 * MIN, 0))).toEqual(off);
    expect(reduce(off, { type: 'unlocked' })).toEqual(off);
    expect(reduce(off, { type: 'lock-now' })).toEqual(off);
  });

  it('lock-now locks an unlocked app and keeps a held lock locked', () => {
    expect(reduce(unlocked, { type: 'lock-now' })).toEqual({ status: 'locked', reason: 'timeout' });
    expect(reduce({ status: 'pending-lock' }, { type: 'lock-now' })).toEqual({ status: 'locked', reason: 'timeout' });
  });
});
