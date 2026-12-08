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

    @Before
    public void rememberNightMode() throws Exception {
        // "Night mode: yes" -> "yes"
        String out = shell("cmd uimode night").trim();
        int colon = out.lastIndexOf(':');
        nightBefore = colon >= 0 ? out.substring(colon + 1).trim() : "no";
        if (!nightBefore.matches("[a-z_-]+")) nightBefore = "no";
    }

    @After
    public void tearDown() throws Exception {
        if (scenario != null) scenario.close();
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
}
