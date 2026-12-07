package com.itsluminous.bankroll.screenawake;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.os.SystemClock;
import android.view.WindowManager;
import android.webkit.WebView;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;

import com.getcapacitor.BridgeActivity;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import com.itsluminous.bankroll.MainActivity;

/**
 * The ScreenAwake plugin in the real app: the app's script asks through the
 * Capacitor bridge, the activity's window flag follows, and a reload of the
 * app's page clears it. No bank page is loaded.
 */
@RunWith(AndroidJUnit4.class)
public class ScreenAwakeInstrumentedTest {

    private ActivityScenario<MainActivity> scenario;
    private Activity activity;

    @Before
    public void setUp() throws Exception {
        scenario = ActivityScenario.launch(MainActivity.class);
        scenario.onActivity(a -> activity = a);
        assertTrue("the bridge never came up", waitFor(() -> "true".equals(js("typeof (window.Capacitor && window.Capacitor.nativePromise) === 'function'"))));
    }

    @After
    public void tearDown() {
        if (scenario != null) scenario.close();
    }

    private WebView webView() {
        return ((BridgeActivity) activity).getBridge().getWebView();
    }

    private boolean flagOn() {
        AtomicReference<Boolean> out = new AtomicReference<>(false);
        onMain(() -> out.set((activity.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) != 0));
        return out.get();
    }

    private void onMain(Runnable r) {
        CountDownLatch l = new CountDownLatch(1);
        activity.runOnUiThread(() -> {
            r.run();
            l.countDown();
        });
        try {
            assertTrue(l.await(10, TimeUnit.SECONDS));
        } catch (InterruptedException e) {
            throw new AssertionError(e);
        }
    }

    /** Runs a script in the app's page and returns its JSON result ("null" before the page is ready). */
    private String js(String script) {
        AtomicReference<String> out = new AtomicReference<>("null");
        CountDownLatch l = new CountDownLatch(1);
        activity.runOnUiThread(() -> webView().evaluateJavascript(script, v -> {
            out.set(v);
            l.countDown();
        }));
        try {
            l.await(10, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            throw new AssertionError(e);
        }
        return out.get();
    }

    private interface Cond {
        boolean ok();
    }

    private static boolean waitFor(Cond c) {
        long end = SystemClock.uptimeMillis() + 20_000;
        while (SystemClock.uptimeMillis() < end) {
            if (c.ok()) return true;
            SystemClock.sleep(100);
        }
        return c.ok();
    }

    private void ask(String options) {
        js("window.__screenAwake = 'pending'; window.Capacitor.nativePromise('ScreenAwake', 'setKeepScreenOn', " + options
            + ").then(() => { window.__screenAwake = 'ok'; }, (e) => { window.__screenAwake = String(e && e.code); }); 0");
    }

    private String answer() {
        waitFor(() -> !"\"pending\"".equals(js("window.__screenAwake")));
        return js("window.__screenAwake");
    }

    @Test
    public void theFlagFollowsTheScriptAndAReloadClearsIt() {
        assertFalse(flagOn());

        ask("{ on: true }");
        assertEquals("\"ok\"", answer());
        assertTrue(waitFor(this::flagOn));

        ask("{ on: false }");
        assertEquals("\"ok\"", answer());
        assertTrue(waitFor(() -> !flagOn()));

        ask("{ on: true }");
        assertEquals("\"ok\"", answer());
        assertTrue(waitFor(this::flagOn));
        // The page (and the run in it) is gone after a reload: the flag must go too.
        onMain(() -> webView().reload());
        assertTrue("the flag stayed on after the app's page reloaded", waitFor(() -> !flagOn()));
    }

    @Test
    public void aMissingValueIsRefusedAndChangesNothing() {
        ask("{}");
        assertEquals("\"BAD_ARGUMENT\"", answer());
        assertFalse(flagOn());
    }
}
