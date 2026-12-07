package com.itsluminous.bankroll.screenawake;

import android.app.Activity;
import android.webkit.WebView;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Keeps the screen on while a refresh runs: setKeepScreenOn({on}) sets or
 * clears FLAG_KEEP_SCREEN_ON on the activity's window. The app's script
 * turns it on when a run starts and off when the run ends; the flag is also
 * cleared when the app's page loads again (its script, and so the run, is
 * gone) and when the plugin is destroyed. No permission is needed.
 */
@CapacitorPlugin(name = "ScreenAwake")
public class ScreenAwakePlugin extends Plugin {

    static final String BAD_ARGUMENT = "BAD_ARGUMENT";
    static final String CLOSED = "CLOSED";

    // Built with the plugin, so the bridge thread always sees it; the window is looked up at each call.
    private final ScreenAwake screen = new ScreenAwake(new ScreenAwake.Window() {
        @Override
        public void addFlags(int flags) {
            Activity a = getActivity();
            if (a != null && a.getWindow() != null) a.getWindow().addFlags(flags);
        }

        @Override
        public void clearFlags(int flags) {
            Activity a = getActivity();
            if (a != null && a.getWindow() != null) a.getWindow().clearFlags(flags);
        }
    });
    private boolean listening;

    /**
     * The page listener is added here, not in load(): load() runs while the
     * bridge is being built, and the builder then replaces the bridge's
     * listener list, dropping anything added in load() (Capacitor's own
     * SystemBars plugin adds its listener here for the same reason). Added
     * once; onStart runs again after every return to the app.
     */
    @Override
    protected void handleOnStart() {
        if (listening) return;
        listening = true;
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView webView) {
                screen.onPageStarted();
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        screen.onDestroy();
    }

    @PluginMethod
    public void setKeepScreenOn(PluginCall call) {
        Boolean on = call.getBoolean("on");
        if (on == null) {
            call.reject(BAD_ARGUMENT, BAD_ARGUMENT);
            return;
        }
        Activity a = getActivity();
        if (a == null) {
            call.reject(CLOSED, CLOSED);
            return;
        }
        a.runOnUiThread(() -> {
            screen.set(on);
            call.resolve();
        });
    }
}
