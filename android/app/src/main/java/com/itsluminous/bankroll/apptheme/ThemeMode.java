package com.itsluminous.bankroll.apptheme;

import android.app.UiModeManager;
import android.content.Context;
import android.content.SharedPreferences;

import androidx.appcompat.app.AppCompatDelegate;

/**
 * The person's theme choice from the app's 3-dot menu (src/lib/theme.ts): "system", "light" or
 * "dark", as an AppCompat night mode for the activity. Stored on this device, so the next launch
 * opens in it before the page has run (the launch splash follows it on Android 12+ only, where
 * the system keeps the choice too; below that the splash follows the phone).
 */
public final class ThemeMode {
    static final String PREFS = "app_theme";
    static final String KEY = "mode";

    private ThemeMode() {
    }

    /** The AppCompat night mode for a mode name, or null for anything else. */
    public static Integer nightMode(String mode) {
        if ("system".equals(mode)) return AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM;
        if ("light".equals(mode)) return AppCompatDelegate.MODE_NIGHT_NO;
        if ("dark".equals(mode)) return AppCompatDelegate.MODE_NIGHT_YES;
        return null;
    }

    /**
     * The UiModeManager application night mode (Android 12+) for a mode name: AUTO, the system's
     * own, for "system" or anything else.
     */
    public static int applicationNightMode(String mode) {
        if ("light".equals(mode)) return UiModeManager.MODE_NIGHT_NO;
        if ("dark".equals(mode)) return UiModeManager.MODE_NIGHT_YES;
        return UiModeManager.MODE_NIGHT_AUTO;
    }

    /** The stored night mode; following the system when nothing (or nothing valid) is stored. */
    public static int stored(Context c) {
        Integer n = nightMode(c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "system"));
        return n != null ? n : AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM;
    }

    static void store(Context c, String mode) {
        SharedPreferences.Editor e = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
        if ("system".equals(mode)) e.remove(KEY);
        else e.putString(KEY, mode);
        e.apply();
    }
}
