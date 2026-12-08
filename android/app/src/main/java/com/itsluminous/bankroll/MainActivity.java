package com.itsluminous.bankroll;

import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.view.Window;
import android.webkit.WebView;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.BridgeActivity;

import com.itsluminous.bankroll.bankwebview.BankWebViewPlugin;
import com.itsluminous.bankroll.screenawake.ScreenAwakePlugin;

public class MainActivity extends BridgeActivity {
    private int nightMode;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugins must be registered before the bridge is created.
        registerPlugin(BankWebViewPlugin.class);
        registerPlugin(ScreenAwakePlugin.class);
        super.onCreate(savedInstanceState);
        nightMode = nightMode(getResources().getConfiguration());
        WebView web = bridge != null ? bridge.getWebView() : null;
        if (web != null) neverDarkenAlgorithmically(web);
        applyThemeColours();
    }

    /**
     * The activity handles uiMode itself (AndroidManifest configChanges), so turning the phone's dark
     * theme on or off does not restart it (a restart would end a running bank refresh). The theme is
     * re-read so the WebView's prefers-color-scheme, the window and the bars follow the change.
     */
    @Override
    public void onConfigurationChanged(@NonNull Configuration newConfig) {
        int night = nightMode(newConfig);
        boolean changed = night != nightMode;
        nightMode = night;
        if (changed && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) getTheme().rebase();
        super.onConfigurationChanged(newConfig);
        if (changed) applyThemeColours();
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

    /** The app's background colour (values / values-night) behind the page and under the bars (navigation_bar: see values-v26). */
    @SuppressWarnings("deprecation") // status/navigation bar colours: ignored on Android 15+, used below it
    private void applyThemeColours() {
        int bg = ContextCompat.getColor(this, R.color.app_background);
        Window w = getWindow();
        w.getDecorView().setBackgroundColor(bg);
        w.setStatusBarColor(bg);
        w.setNavigationBarColor(ContextCompat.getColor(this, R.color.navigation_bar));
        WebView web = bridge != null ? bridge.getWebView() : null;
        if (web != null) web.setBackgroundColor(bg);
    }
}
