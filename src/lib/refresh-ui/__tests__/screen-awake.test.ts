import { createScreenHolder, type ScreenAwakePlugin } from '../screen-awake';
import { createAndroidRefreshPlatform } from '../android-platform';
import type { BankWebViewPlugin } from '@/lib/refresh/hosts';

const flush = () => new Promise((r) => setTimeout(r, 0));

function recorder() {
  const calls: boolean[] = [];
  const plugin: ScreenAwakePlugin = {
    setKeepScreenOn: async ({ on }) => {
      calls.push(on);
    },
  };
  return { calls, plugin };
}

describe('createScreenHolder', () => {
  it('turns the screen flag on with the first hold and off with the last release', () => {
    const { calls, plugin } = recorder();
    const holder = createScreenHolder(() => plugin);
    const a = holder.hold();
    const b = holder.hold();
    expect(calls).toEqual([true]);
    a();
    expect(calls).toEqual([true]);
    b();
    expect(calls).toEqual([true, false]);
  });

  it('a second release of the same hold does not clear another hold', () => {
    const { calls, plugin } = recorder();
    const holder = createScreenHolder(() => plugin);
    const a = holder.hold();
    a();
    const b = holder.hold();
    a();
    expect(calls).toEqual([true, false, true]);
    b();
    b();
    expect(calls).toEqual([true, false, true, false]);
  });

  it('never throws when the plugin is missing or rejects', async () => {
    const throwing = createScreenHolder(() => {
      throw new Error('not registered');
    });
    expect(() => throwing.hold()()).not.toThrow();
    const unimplemented = createScreenHolder(() => ({}) as ScreenAwakePlugin);
    expect(() => unimplemented.hold()()).not.toThrow();
    const rejecting = createScreenHolder(() => ({ setKeepScreenOn: () => Promise.reject(new Error('UNIMPLEMENTED')) }));
    expect(() => rejecting.hold()()).not.toThrow();
    await flush();
  });
});

describe('the Android platform', () => {
  it('holds the screen on through the ScreenAwake plugin', () => {
    const { calls, plugin } = recorder();
    const platform = createAndroidRefreshPlatform({ plugin: {} as BankWebViewPlugin, screenAwake: plugin });
    const release = platform.holdScreenOn!();
    expect(calls).toEqual([true]);
    release();
    release();
    expect(calls).toEqual([true, false]);
  });
});
