package app.bankrolltracker.bankwebview;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.webkit.WebViewAssetLoader;

import com.getcapacitor.BridgeActivity;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.Collections;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import app.bankrolltracker.MainActivity;

/**
 * The bank page while it loads, with the phone in dark mode. Until the bank's first document
 * arrives, a WebView shows the dark theme's black (PNB's login page took 10 s on the emulator and
 * far longer on the phone), so the person watched a solid black page. It must show white, as a
 * browser does, and native must report the window as loading the whole time (the engine waits for
 * that), also while a slow script of the bank's holds the page back. LOCAL pages only
 * (https://appassets.androidplatform.net); the slow parts are local requests held back.
 */
@RunWith(AndroidJUnit4.class)
public class BankWebViewDarkThemeTest {

    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String BASE = ORIGIN + "/assets/bankwebview/";
    /** How long the test's slow script is held back, as PNB's dganalytics.js holds its login page. */
    private static final long SLOW_MS = 8000;

    private ActivityScenario<MainActivity> scenario;
    private Activity activity;
    private BankWebViewController c;

    private static final class Res implements BankWebViewController.Result {
        final CountDownLatch done = new CountDownLatch(1);
        Map<String, Object> data;
        String code;

        @Override
        public void ok(Map<String, Object> d) {
            data = d;
            done.countDown();
        }

        @Override
        public void fail(String c) {
            code = c;
            done.countDown();
        }
    }

    private interface Op {
        void run(BankWebViewController.Result r);
    }

    private Res call(Op op) throws InterruptedException {
        Res r = new Res();
        activity.runOnUiThread(() -> op.run(r));
        assertTrue("timed out", r.done.await(30, TimeUnit.SECONDS));
        return r;
    }

    private void onMain(Runnable r) throws InterruptedException {
        CountDownLatch l = new CountDownLatch(1);
        activity.runOnUiThread(() -> {
            r.run();
            l.countDown();
        });
        assertTrue(l.await(10, TimeUnit.SECONDS));
    }

    private static void shell(String cmd) throws Exception {
        ParcelFileDescriptor pfd = InstrumentationRegistry.getInstrumentation().getUiAutomation().executeShellCommand(cmd);
        try (FileInputStream in = new FileInputStream(pfd.getFileDescriptor())) {
            byte[] buf = new byte[4096];
            while (in.read(buf) >= 0) {
                // drain
            }
        }
        pfd.close();
    }

    @Before
    public void setUp() throws Exception {
        assertTrue(androidx.webkit.WebViewFeature.isFeatureSupported(androidx.webkit.WebViewFeature.MULTI_PROFILE));
        shell("cmd uimode night yes");
        SystemClock.sleep(1500);
        scenario = ActivityScenario.launch(MainActivity.class);
        scenario.onActivity(a -> activity = a);
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(InstrumentationRegistry.getInstrumentation().getContext()))
            .build();
        onMain(() -> {
            c = new BankWebViewController(activity, ((BridgeActivity) activity).getBridge().getWebView(), null, req -> {
                if ("slow".equals(req.getUrl().getQueryParameter("load"))) SystemClock.sleep(SLOW_MS);
                return loader.shouldInterceptRequest(req.getUrl());
            });
            c.setVisible(true);
        });
        assertNull(call(r -> c.setScope(Collections.singletonList(ORIGIN), r)).code);
    }

    @After
    public void tearDown() throws Exception {
        if (c != null) onMain(() -> c.dispose());
        if (scenario != null) scenario.close();
        shell("cmd uimode night no");
    }

    private View container() {
        ViewGroup content = activity.findViewById(android.R.id.content);
        for (int i = 0; i < content.getChildCount(); i++) {
            if (content.getChildAt(i) instanceof TouchGateLayout) return content.getChildAt(i);
        }
        return null;
    }

    /** Share of near-black pixels in the bank area on the screen, sampled on a grid. */
    private double blackShare(String shotName) throws Exception {
        Rect rect = new Rect();
        onMain(() -> container().getGlobalVisibleRect(rect));
        Bitmap shot = InstrumentationRegistry.getInstrumentation().getUiAutomation().takeScreenshot();
        File dir = new File(activity.getExternalFilesDir(null), "bankwebview-shots");
        assertTrue(dir.isDirectory() || dir.mkdirs());
        try (FileOutputStream out = new FileOutputStream(new File(dir, shotName + ".png"))) {
            shot.compress(Bitmap.CompressFormat.PNG, 100, out);
        }
        int n = 0;
        int dark = 0;
        for (int y = rect.top + 8; y < rect.bottom - 8; y += 16) {
            for (int x = rect.left + 8; x < rect.right - 8; x += 16) {
                int p = shot.getPixel(x, y);
                n++;
                if (((p >> 16) & 0xff) < 24 && ((p >> 8) & 0xff) < 24 && (p & 0xff) < 24) dark++;
            }
        }
        double share = n == 0 ? 1 : (double) dark / n;
        Log.i("BankWebViewDark", shotName + " black share " + share);
        return share;
    }

    /** Before the bank's document arrives (its server is slow to answer) the window must be white, not the dark theme's black. */
    @Test
    public void aBankPageNotYetArrivedIsWhiteNotBlackInDarkMode() throws Exception {
        assertNull(call(r -> c.navigate(BASE + "home.html?load=slow", null, r)).code);
        SystemClock.sleep(2500);
        assertTrue("the page is still loading", call(r -> c.waitIdle(100, r)).data.get("ok").equals(Boolean.FALSE));
        double pending = blackShare("dark-mode-page-not-arrived");
        assertTrue("a bank page not yet arrived is not drawn black in dark mode (black share " + pending + ")", pending < 0.05);
        // Once the page is there it draws as before.
        assertTrue(call(r -> c.waitIdle(20_000, r)).data.get("ok").equals(Boolean.TRUE));
        SystemClock.sleep(800);
        double loaded = blackShare("dark-mode-page-loaded");
        assertTrue("the loaded page draws (black share " + loaded + ")", loaded < 0.05);
    }

    /**
     * As PNB's login page: the document arrives at once and a script at the top of its body holds
     * everything after it back. Native must report the window as loading meanwhile (the engine
     * waits for that), and the page is white, not black.
     */
    @Test
    public void aBankPageHeldBackByItsScriptStaysLoadingAndWhite() throws Exception {
        assertNull(call(r -> c.navigate(BASE + "slow-script.html", null, r)).code);
        SystemClock.sleep(2500);
        assertTrue("the page is still loading", call(r -> c.waitIdle(100, r)).data.get("ok").equals(Boolean.FALSE));
        assertEquals("a snapshot of the loading page is refused", Codes.PAGE_CHANGED, call(r -> c.snapshot(r)).code);
        double pending = blackShare("dark-mode-page-held-by-script");
        assertTrue("not black while held back (black share " + pending + ")", pending < 0.05);
        assertTrue(call(r -> c.waitIdle(20_000, r)).data.get("ok").equals(Boolean.TRUE));
        assertNull(call(r -> c.snapshot(r)).code);
    }
}
