package com.itsluminous.bankroll.applock;

import android.app.Activity;
import android.app.Dialog;
import android.content.Context;
import android.view.Window;
import android.view.WindowManager;

/**
 * FLAG_SECURE for the app's windows while the app lock is on: Android then shows a blank preview
 * in recent apps and blocks screenshots and screen recording. The bank login windows of a refresh
 * are views inside the activity's window, so the activity's flag covers them; a dialog a bank page
 * raises is a window of its own and copies the flag ({@link #copyTo}).
 *
 * The setting is mirrored here from the page (AppLockPlugin.setSecureWindow), so MainActivity can
 * set the flag before the first frame of a cold start, before the page has run.
 */
public final class SecureWindow {
    static final String PREFS = "app_lock";
    static final String KEY = "app_lock_enabled";

    private SecureWindow() {
    }

    /** Whether the app lock was on when the page last said so. */
    public static boolean stored(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY, false);
    }

    /** Written synchronously, so a crash or kill right after the switch still launches secure. */
    static boolean store(Context c, boolean enabled) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY, enabled).commit();
    }

    /** Sets or clears FLAG_SECURE on a window. Call on the UI thread. */
    public static void apply(Window w, boolean enabled) {
        if (w == null) return;
        if (enabled) w.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        else w.clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }

    /** Whether the activity's window carries FLAG_SECURE now. */
    public static boolean isSecure(Activity a) {
        Window w = a == null ? null : a.getWindow();
        return w != null && (w.getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0;
    }

    /** A dialog over the activity takes the activity's FLAG_SECURE. Call before show(). */
    public static void copyTo(Activity a, Dialog d) {
        if (d == null) return;
        apply(d.getWindow(), isSecure(a));
    }
}
