package com.itsluminous.bankroll.apptheme;

import android.app.Activity;
import android.app.UiModeManager;
import android.content.Context;
import android.os.Build;

import androidx.appcompat.app.AppCompatActivity;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * setMode({mode: "system" | "light" | "dark"}): the activity follows the page's theme choice, so
 * the window behind the page, the status and navigation bars and the next launch match it. The
 * activity handles uiMode itself (AndroidManifest configChanges), so the change reaches
 * MainActivity.onConfigurationChanged instead of restarting it and ending a running refresh.
 */
@CapacitorPlugin(name = "AppTheme")
public class AppThemePlugin extends Plugin {

    static final String BAD_ARGUMENT = "BAD_ARGUMENT";
    static final String CLOSED = "CLOSED";

    @PluginMethod
    public void setMode(PluginCall call) {
        String mode = call.getString("mode");
        Integer night = ThemeMode.nightMode(mode);
        if (night == null) {
            call.reject(BAD_ARGUMENT, BAD_ARGUMENT);
            return;
        }
        Activity a = getActivity();
        if (!(a instanceof AppCompatActivity)) {
            call.reject(CLOSED, CLOSED);
            return;
        }
        a.runOnUiThread(() -> {
            ThemeMode.store(a, mode);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                // Persisted by the system for this app, so the launch splash follows the choice too.
                UiModeManager ui = (UiModeManager) a.getSystemService(Context.UI_MODE_SERVICE);
                if (ui != null) ui.setApplicationNightMode(ThemeMode.applicationNightMode(mode));
            }
            AppCompatActivity app = (AppCompatActivity) a;
            if (app.getDelegate().getLocalNightMode() != night) app.getDelegate().setLocalNightMode(night);
            call.resolve();
        });
    }
}
