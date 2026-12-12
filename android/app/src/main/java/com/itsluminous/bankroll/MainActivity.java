package com.itsluminous.bankroll;

import android.content.Intent;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.webkit.WebView;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.PluginHandle;

import com.itsluminous.bankroll.applock.AppLockPlugin;
import com.itsluminous.bankroll.applock.SecureWindow;
import com.itsluminous.bankroll.applinks.AppLinksPlugin;
import com.itsluminous.bankroll.apptheme.AppThemePlugin;
import com.itsluminous.bankroll.apptheme.ThemeMode;
import com.itsluminous.bankroll.bankwebview.BankWebViewPlugin;
import com.itsluminous.bankroll.screenawake.ScreenAwakePlugin;

public class MainActivity extends BridgeActivity {
    /** Saved-state key of an in-app link the page has not taken yet (AppLinksPlugin). */
    private static final String PENDING_LINK = "appLinks.pending";

    private int nightMode;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugins must be registered before the bridge is created.
        registerPlugin(BankWebViewPlugin.class);
        registerPlugin(ScreenAwakePlugin.class);
        registerPlugin(AppThemePlugin.class);
        registerPlugin(AppLockPlugin.class);
        registerPlugin(AppLinksPlugin.class);
        // With the app lock on, the window is secure from the first frame: recent apps show a blank
        // preview and screenshots are blocked, for the app and the bank windows of a refresh alike.
        SecureWindow.apply(getWindow(), SecureWindow.stored(this));
        // The theme chosen in the app's menu (system, light or dark), before anything is drawn.
        getDelegate().setLocalNightMode(ThemeMode.stored(this));
        // Capacitor hands getIntent() to the plugins on every onCreate (BridgeActivity.load). When
        // the activity is re-created (a font-size change, the process restored after it was killed in
        // the background) that is the old launch intent: its link was already handled, so it must not
        // be applied, or sent to the browser, again. A link still waiting (behind the lock or the
        // sign-in) is carried in the saved state instead and put back below.
        if (savedInstanceState != null) setIntent(new Intent(Intent.ACTION_MAIN));
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) {
            AppLinksPlugin links = appLinks();
            String waiting = savedInstanceState.getString(PENDING_LINK);
            if (links != null && waiting != null) links.restorePending(waiting);
        }
        nightMode = nightMode(getResources().getConfiguration());
        WebView web = bridge != null ? bridge.getWebView() : null;
        if (web != null) neverDarkenAlgorithmically(web);
        applyThemeColours();
    }

    @Override
    public void onSaveInstanceState(@NonNull Bundle outState) {
        super.onSaveInstanceState(outState);
        AppLinksPlugin links = appLinks();
        String waiting = links != null ? links.peekPending() : null;
        if (waiting != null) outState.putString(PENDING_LINK, waiting);
    }

    private AppLinksPlugin appLinks() {
        if (bridge == null) return null;
        PluginHandle handle = bridge.getPlugin("AppLinks");
        return handle != null && handle.getInstance() instanceof AppLinksPlugin ? (AppLinksPlugin) handle.getInstance() : null;
    }

    /**
     * The activity handles uiMode itself (AndroidManifest configChanges), so turning the phone's dark
     * theme on or off, or a choice in the app's menu (AppThemePlugin), does not restart it (a restart
     * would end a running bank refresh). The theme is re-read so the WebView's prefers-color-scheme,
     * the window and the bars follow the change.
     */
    @Override
    public void onConfigurationChanged(@NonNull Configuration newConfig) {
        int night = nightMode(newConfig);
        boolean changed = night != nightMode;
        nightMode = night;
        if (changed && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) getTheme().rebase();
        super.onConfigurationChanged(newConfig);
        if (changed) {
            // A change from the app's own menu (AppCompat's local night mode) reaches only the
            // activity; the WebView re-reads prefers-color-scheme on its own configuration change.
            WebView web = bridge != null ? bridge.getWebView() : null;
            if (web != null) web.dispatchConfigurationChanged(getResources().getConfiguration());
        }
        // Every time, not only when the night mode changed: Capacitor's SystemBars re-applies the
        // style it resolved at launch on any configuration change (rotation included).
        applyThemeColours();
    }

    /**
     * The app has its own dark theme (prefers-color-scheme): Android must never invert its colours.
     * A WebView older than the ALGORITHMIC_DARKENING API uses the legacy force-dark setting instead;
     * there the page's own dark theme (it declares color-scheme: light dark) is kept and no
     * user-agent darkening is applied.
     */
    @SuppressWarnings("deprecation")
    private static void neverDarkenAlgorithmically(WebView web) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(web.getSettings(), false);
        } else if (WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK_STRATEGY)) {
            WebSettingsCompat.setForceDarkStrategy(web.getSettings(), WebSettingsCompat.DARK_STRATEGY_WEB_THEME_DARKENING_ONLY);
        }
    }

    private static int nightMode(Configuration c) {
        return c.uiMode & Configuration.UI_MODE_NIGHT_MASK;
    }

    /**
     * The app's background colour (values / values-night) behind the page and under the bars
     * (navigation_bar: see values-v26), and bar icons that read on it. Run after Capacitor's
     * SystemBars plugin re-applies its own, possibly stale, style on a configuration change.
     */
    @SuppressWarnings("deprecation") // status/navigation bar colours: ignored on Android 15+, used below it
    private void applyThemeColours() {
        int bg = ContextCompat.getColor(this, R.color.app_background);
        Window w = getWindow();
        w.getDecorView().setBackgroundColor(bg);
        w.setStatusBarColor(bg);
        w.setNavigationBarColor(ContextCompat.getColor(this, R.color.navigation_bar));
        boolean light = getResources().getBoolean(R.bool.light_system_bars);
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(w, w.getDecorView());
        bars.setAppearanceLightStatusBars(light);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) bars.setAppearanceLightNavigationBars(light);
        WebView web = bridge != null ? bridge.getWebView() : null;
        if (web != null) web.setBackgroundColor(bg);
    }
}
