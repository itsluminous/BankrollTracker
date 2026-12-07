/**
 * Keeps the phone's screen on while a refresh runs, through the app's own
 * ScreenAwake Capacitor plugin (android/app/src/main/java/com/itsluminous/bankroll/
 * screenawake). It sets the window flag FLAG_KEEP_SCREEN_ON, which needs no
 * permission and stops only the screen timeout: the power button still turns
 * the screen off.
 *
 * Holds are counted, so the flag stays on while any hold is live and is
 * cleared when the last one is released. A release is idempotent: calling it
 * twice (the run ending after the component unmounted, for example) never
 * clears another run's hold.
 */
import { registerPlugin } from '@capacitor/core';

export interface ScreenAwakePlugin {
  setKeepScreenOn(o: { on: boolean }): Promise<void>;
}

let plugin: ScreenAwakePlugin | null = null;

/** The native plugin, registered on first use. */
export function getScreenAwakePlugin(): ScreenAwakePlugin {
  plugin ??= registerPlugin<ScreenAwakePlugin>('ScreenAwake');
  return plugin;
}

/** Releases one hold. Calling it again does nothing. */
export type ReleaseScreenHold = () => void;

export interface ScreenHolder {
  /** Keeps the screen on until the returned release is called. Never throws. */
  hold(): ReleaseScreenHold;
}

const ignore = () => undefined;

export function createScreenHolder(getPlugin: () => ScreenAwakePlugin): ScreenHolder {
  let holds = 0;
  const set = (on: boolean) => {
    try {
      getPlugin().setKeepScreenOn({ on }).catch(ignore);
    } catch {
      // A missing plugin only means the screen may time out, as before.
    }
  };
  return {
    hold() {
      holds++;
      if (holds === 1) set(true);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds--;
        if (holds === 0) set(false);
      };
    },
  };
}
