import { act, renderHook } from '@testing-library/react';
import { useDeferredReload } from '../use-deferred-reload';

describe('useDeferredReload', () => {
  it('reloads at once when not paused', () => {
    const reload = jest.fn(async () => {});
    const { result } = renderHook(() => useDeferredReload(reload, false));
    act(() => result.current());
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('holds reloads while the entry form is open and runs one when it closes', () => {
    const reload = jest.fn(async () => {});
    const { result, rerender } = renderHook(({ paused }) => useDeferredReload(reload, paused), { initialProps: { paused: true } });
    act(() => {
      result.current();
      result.current();
    });
    expect(reload).not.toHaveBeenCalled();
    rerender({ paused: false });
    expect(reload).toHaveBeenCalledTimes(1);
    rerender({ paused: true });
    rerender({ paused: false });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('keeps the same function across renders, so the refresh deps are not rebuilt', () => {
    const { result, rerender } = renderHook(({ paused }) => useDeferredReload(async () => {}, paused), { initialProps: { paused: false } });
    const first = result.current;
    rerender({ paused: true });
    expect(result.current).toBe(first);
  });
});
