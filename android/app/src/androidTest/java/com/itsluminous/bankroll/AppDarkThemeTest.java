package com.itsluminous.bankroll;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.webkit.WebView;

import androidx.core.view.WindowCompat;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.BridgeActivity;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.FileInputStream;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * The app in the phone's dark theme: its WebView reports prefers-color-scheme: dark (the web app
 * then draws its own dark theme), Android never darkens it algorithmically, and the window behind
 * the page and the bars takes the dark background. Turning the theme off while the app runs
 * follows without restarting the activity (a restart would end a running bank refresh).
 */
@RunWith(AndroidJUnit4.class)
public class AppDarkThemeTest {

    private static final String DARK_QUERY = "window.matchMedia('(prefers-color-scheme: dark)').matches";
    private static final int NIGHT_BACKGROUND = 0xFF171A1C;
    private static final int DAY_BACKGROUND = 0xFFF2F5F8;

    private ActivityScenario<MainActivity> scenario;
    private Activity activity;

    /** The phone's night mode before the test ("yes", "no", "auto", ...), restored afterwards. */
    private String nightBefore;

    private static String shell(String cmd) throws Exception {
        ParcelFileDescriptor pfd = InstrumentationRegistry.getInstrumentation().getUiAutomation().executeShellCommand(cmd);
        StringBuilder out = new StringBuilder();
        try (FileInputStream in = new FileInputStream(pfd.getFileDescriptor())) {
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) >= 0) out.append(new String(buf, 0, n, java.nio.charset.StandardCharsets.UTF_8));
        }
        pfd.close();
        return out.toString();
    }

    /** No app-level night mode held by the system (Android 12+) from an earlier run. */
    private static void clearApplicationNightMode() {
        if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.S) return;
        android.app.UiModeManager ui = (android.app.UiModeManager) InstrumentationRegistry.getInstrumentation().getTargetContext()
            .getSystemService(android.content.Context.UI_MODE_SERVICE);
        if (ui != null) ui.setApplicationNightMode(android.app.UiModeManager.MODE_NIGHT_AUTO);
    }

    /** True when the app's own (application) resources are in night mode, as the system resolves them. */
    private static boolean applicationNight() {
        int ui = InstrumentationRegistry.getInstrumentation().getTargetContext().getApplicationContext()
            .getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK;
        return ui == android.content.res.Configuration.UI_MODE_NIGHT_YES;
    }

    @Before
    public void rememberNightMode() throws Exception {
        clearApplicationNightMode();
        InstrumentationRegistry.getInstrumentation().getTargetContext()
            .getSharedPreferences("app_theme", android.content.Context.MODE_PRIVATE).edit().clear().commit();
        // "Night mode: yes" -> "yes"
        String out = shell("cmd uimode night").trim();
        int colon = out.lastIndexOf(':');
        nightBefore = colon >= 0 ? out.substring(colon + 1).trim() : "no";
        if (!nightBefore.matches("[a-z_-]+")) nightBefore = "no";
    }

    @After
    public void tearDown() throws Exception {
        if (scenario != null) {
            // Leave no manual choice behind for the next test (page storage and the activity's copy).
            try {
                if (activity != null) chooseInPage("system");
                SystemClock.sleep(500);
            } catch (Throwable ignored) {
                // The page may be gone; the stored copy is cleared below.
            }
            scenario.close();
        }
        InstrumentationRegistry.getInstrumentation().getTargetContext()
            .getSharedPreferences("app_theme", android.content.Context.MODE_PRIVATE).edit().clear().commit();
        clearApplicationNightMode();
        shell("cmd uimode night " + nightBefore);
    }

    /** True when the status bar draws dark icons (for a light background). */
    private boolean lightStatusBars() throws InterruptedException {
        AtomicReference<Boolean> light = new AtomicReference<>();
        CountDownLatch l = new CountDownLatch(1);
        activity.runOnUiThread(() -> {
            light.set(WindowCompat.getInsetsController(activity.getWindow(), activity.getWindow().getDecorView()).isAppearanceLightStatusBars());
            l.countDown();
        });
        assertTrue(l.await(10, TimeUnit.SECONDS));
        return light.get();
    }

    /** Polls the status bar icon appearance until it is `light` (or the timeout). */
    private boolean waitForLightStatusBars(boolean light, long timeoutMs) throws InterruptedException {
        long end = SystemClock.uptimeMillis() + timeoutMs;
        while (SystemClock.uptimeMillis() < end) {
            if (lightStatusBars() == light) return true;
            SystemClock.sleep(250);
        }
        return lightStatusBars() == light;
    }

    private WebView web() {
        return ((BridgeActivity) activity).getBridge().getWebView();
    }

    private String eval(String js) throws InterruptedException {
        AtomicReference<String> out = new AtomicReference<>();
        CountDownLatch l = new CountDownLatch(1);
        activity.runOnUiThread(() -> web().evaluateJavascript(js, v -> {
            out.set(v);
            l.countDown();
        }));
        assertTrue("script timed out", l.await(10, TimeUnit.SECONDS));
        return out.get();
    }

    /** Polls the page's prefers-color-scheme until it is `dark` (or the timeout). */
    private boolean waitForDark(boolean dark, long timeoutMs) throws InterruptedException {
        long end = SystemClock.uptimeMillis() + timeoutMs;
        String want = dark ? "true" : "false";
        while (SystemClock.uptimeMillis() < end) {
            if (want.equals(eval(DARK_QUERY))) return true;
            SystemClock.sleep(250);
        }
        return want.equals(eval(DARK_QUERY));
    }

    private int windowBackground() throws InterruptedException {
        AtomicReference<Drawable> d = new AtomicReference<>();
        CountDownLatch l = new CountDownLatch(1);
        activity.runOnUiThread(() -> {
            d.set(activity.getWindow().getDecorView().getBackground());
            l.countDown();
        });
        assertTrue(l.await(10, TimeUnit.SECONDS));
        assertTrue("the window background is a colour", d.get() instanceof ColorDrawable);
        return ((ColorDrawable) d.get()).getColor();
    }

    @Test
    public void theAppFollowsThePhonesDarkThemeWithItsOwnColours() throws Exception {
        shell("cmd uimode night yes");
        SystemClock.sleep(1500);
        scenario = ActivityScenario.launch(MainActivity.class);
        scenario.onActivity(a -> activity = a);

        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            AtomicReference<Boolean> allowed = new AtomicReference<>();
            CountDownLatch l = new CountDownLatch(1);
            activity.runOnUiThread(() -> {
                allowed.set(WebSettingsCompat.isAlgorithmicDarkeningAllowed(web().getSettings()));
                l.countDown();
            });
            assertTrue(l.await(10, TimeUnit.SECONDS));
            assertFalse("Android does not darken the app's page", allowed.get());
        }
        assertTrue("the page sees prefers-color-scheme: dark", waitForDark(true, 10_000));
        assertEquals("the window is the dark background", NIGHT_BACKGROUND, windowBackground());
        assertTrue("light status bar icons on the dark background", waitForLightStatusBars(false, 5_000));

        // Dark theme off while the app runs: the same activity follows.
        Activity before = activity;
        shell("cmd uimode night no");
        assertTrue("the page sees prefers-color-scheme: light", waitForDark(false, 10_000));
        scenario.onActivity(a -> activity = a);
        assertSame("the activity was not restarted", before, activity);
        assertEquals("the window is the light background", DAY_BACKGROUND, windowBackground());
        assertTrue("dark status bar icons on the light background", waitForLightStatusBars(true, 5_000));
    }

    /** Waits until the page has loaded the app (ThemeSync runs in its root layout). */
    private void waitForApp() throws InterruptedException {
        long end = SystemClock.uptimeMillis() + 20_000;
        while (SystemClock.uptimeMillis() < end) {
            if ("true".equals(eval("document.readyState === 'complete' && !!window.Capacitor"))) return;
            SystemClock.sleep(250);
        }
        throw new AssertionError("the app's page did not load");
    }

    /** The choice as the app's 3-dot menu makes it (src/lib/theme.ts setThemePreference). */
    private void chooseInPage(String mode) throws InterruptedException {
        String store = "system".equals(mode)
            ? "localStorage.removeItem('bankroll.theme');"
            : "localStorage.setItem('bankroll.theme', '" + mode + "');";
        eval(store + "window.dispatchEvent(new CustomEvent('bankroll:themechange', { detail: '" + mode + "' })); true");
    }

    private boolean waitForWindowBackground(int colour, long timeoutMs) throws InterruptedException {
        long end = SystemClock.uptimeMillis() + timeoutMs;
        while (SystemClock.uptimeMillis() < end) {
            if (windowBackground() == colour) return true;
            SystemClock.sleep(250);
        }
        return windowBackground() == colour;
    }

    /**
     * A manual Dark choice with the phone light: the window and bars turn dark without restarting the
     * activity, the next launch opens dark, and System goes back to the phone's light theme.
     */
    @Test
    public void aManualChoiceInTheMenuSetsTheWindowAndBarsAndTheNextLaunch() throws Exception {
        shell("cmd uimode night no");
        SystemClock.sleep(1500);
        scenario = ActivityScenario.launch(MainActivity.class);
        scenario.onActivity(a -> activity = a);
        waitForApp();
        // A clean start: no choice in the page's storage from an earlier run.
        chooseInPage("system");
        assertTrue(waitForWindowBackground(DAY_BACKGROUND, 10_000));

        Activity before = activity;
        chooseInPage("dark");
        assertTrue("the window turns dark", waitForWindowBackground(NIGHT_BACKGROUND, 10_000));
        assertTrue("the WebView is told: the page sees prefers-color-scheme: dark", waitForDark(true, 10_000));
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
            assertTrue("the system holds the app's Dark choice (the launch splash follows it)", applicationNight());
        }
        assertTrue("light status bar icons on the dark background", waitForLightStatusBars(false, 5_000));
        scenario.onActivity(a -> activity = a);
        assertSame("the activity was not restarted", before, activity);

        // Any other configuration change (a rotation, say) keeps the bar icons right for the choice.
        CountDownLatch rotated = new CountDownLatch(1);
        activity.runOnUiThread(() -> {
            activity.onConfigurationChanged(new android.content.res.Configuration(activity.getResources().getConfiguration()));
            rotated.countDown();
        });
        assertTrue(rotated.await(10, TimeUnit.SECONDS));
        assertTrue("light status bar icons still, after another configuration change", waitForLightStatusBars(false, 5_000));

        scenario.close();
        scenario = ActivityScenario.launch(MainActivity.class);
        scenario.onActivity(a -> activity = a);
        assertEquals("the next launch opens dark", NIGHT_BACKGROUND, windowBackground());

        waitForApp();
        chooseInPage("system");
        assertTrue("System follows the light phone again", waitForWindowBackground(DAY_BACKGROUND, 10_000));
        assertTrue("the page sees the phone's light theme again", waitForDark(false, 10_000));
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.S) {
            assertFalse("the system no longer holds a choice for the app", applicationNight());
        }
        assertEquals("and draws it", "false", eval("document.documentElement.classList.contains('dark')"));
        assertTrue("dark status bar icons on the light background", waitForLightStatusBars(true, 5_000));
    }
}
