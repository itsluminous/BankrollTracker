package com.itsluminous.bankroll.screenawake;

import android.view.WindowManager;

/**
 * Whether the app's window keeps the screen on, through the window flag
 * FLAG_KEEP_SCREEN_ON (no permission, no wake lock). The flag only stops the
 * screen timeout: the power button still turns the screen off, and the flag
 * has no effect while the app is not in the foreground.
 *
 * Plain Java over a {@link Window}, so it is unit tested without Android.
 * Call it on the main thread.
 */
final class ScreenAwake {

    static final int FLAG = WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON;

    /** The activity's window, or nothing when there is none. */
    interface Window {
        void addFlags(int flags);

        void clearFlags(int flags);
    }

    private final Window window;
    private boolean on;

    ScreenAwake(Window window) {
        this.window = window;
    }

    /** Sets or clears the flag. Setting it on twice, or off twice, is harmless. */
    void set(boolean keepOn) {
        on = keepOn;
        if (keepOn) window.addFlags(FLAG);
        else window.clearFlags(FLAG);
    }

    /**
     * The app's page started loading (a reload, a full navigation): the
     * script that asked for the flag is gone, so the flag goes too.
     */
    void onPageStarted() {
        set(false);
    }

    /** The plugin is going away with its activity. */
    void onDestroy() {
        set(false);
    }

    boolean isOn() {
        return on;
    }
}
