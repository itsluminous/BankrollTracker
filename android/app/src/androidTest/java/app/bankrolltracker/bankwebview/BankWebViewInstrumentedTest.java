package app.bankrolltracker.bankwebview;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.SystemClock;
import android.util.Base64;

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
import java.io.FileOutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import app.bankrolltracker.MainActivity;

/**
 * Drives BankWebViewController inside the real app (MainActivity with the
 * Capacitor bridge) against LOCAL pages from the test APK, served at
 * https://appassets.androidplatform.net. No bank site is ever loaded; the
 * one other origin used (example.com) is refused before any request leaves.
 */
@RunWith(AndroidJUnit4.class)
public class BankWebViewInstrumentedTest {

    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private static final String BASE = ORIGIN + "/assets/bankwebview/";
    private static final String SECRET = "SENTINEL-PASS-9c1e";

    private ActivityScenario<MainActivity> scenario;
    private Activity activity;
    private BankWebViewController c;
    private final List<String> events = Collections.synchronizedList(new ArrayList<>());

    private interface Op {
        void run(BankWebViewController.Result r);
    }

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

    @Before
    public void setUp() throws Exception {
        scenario = ActivityScenario.launch(MainActivity.class);
        scenario.onActivity(a -> activity = a);
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(
                InstrumentationRegistry.getInstrumentation().getContext()))
            .build();
        onMain(() -> {
            c = new BankWebViewController(activity, ((BridgeActivity) activity).getBridge().getWebView(),
                (name, id) -> events.add(name + ":" + id), req -> loader.shouldInterceptRequest(req.getUrl()));
            c.setVisible(true);
        });
        assertNull(call(r -> c.setScope(Collections.singletonList(ORIGIN), r)).code);
    }

    @After
    public void tearDown() throws Exception {
        if (c != null) onMain(() -> c.dispose());
        scenario.close();
    }

    /** Waits until the focused window URL contains `suffix` and has finished loading. */
    private Map<String, Object> waitFor(String suffix) throws Exception {
        long end = SystemClock.uptimeMillis() + 20_000;
        while (SystemClock.uptimeMillis() < end) {
            Res idle = call(r -> c.waitIdle(5000, r));
            Res s = call(r -> c.snapshot(r));
            if (idle.data != null && Boolean.TRUE.equals(idle.data.get("ok")) && s.data != null
                && String.valueOf(s.data.get("url")).contains(suffix)) {
                return s.data;
            }
            SystemClock.sleep(150);
        }
        throw new AssertionError("page did not load: " + suffix);
    }

    private WindowState.Guard guardOf(Map<String, Object> snap, List<String> blockers) {
        return new WindowState.Guard(ORIGIN, (String) snap.get("loadId"), ((Number) snap.get("navSeq")).intValue(), blockers);
    }

    private void open(String page) throws Exception {
        assertNull(call(r -> c.navigate(BASE + page, null, r)).code);
    }

    private void screenshot(String name) throws Exception {
        SystemClock.sleep(600);
        Bitmap shot = InstrumentationRegistry.getInstrumentation().getUiAutomation().takeScreenshot();
        assertNotNull(shot);
        File dir = new File(activity.getExternalFilesDir(null), "bankwebview-shots");
        assertTrue(dir.isDirectory() || dir.mkdirs());
        try (FileOutputStream out = new FileOutputStream(new File(dir, name + ".png"))) {
            shot.compress(Bitmap.CompressFormat.PNG, 100, out);
        }
    }

    @Test
    public void showsTheLocalPageAboveTheAppAndLocksDebuggingOff() throws Exception {
        open("login.html");
        Map<String, Object> snap = waitFor("login.html");
        assertTrue(BankWebViewController.isDebuggingLocked());
        assertTrue(c.isVisible());
        String html = (String) snap.get("html");
        assertTrue(html.contains("id=\"login\""));
        assertFalse("password default value stripped", html.contains("default-should-strip"));
        assertFalse("hidden value stripped", html.contains("hidden-token-should-strip"));
        assertEquals("Test Bank - Login", snap.get("title"));

        WindowState.Guard g = guardOf(snap, Collections.<String>emptyList());
        assertNull(call(r -> c.fill("#user", "demo-user", g, r)).code);
        assertNull(call(r -> c.fill("#pwd", SECRET, g, r)).code);
        Map<String, Object> after = call(r -> c.snapshot(r)).data;
        assertFalse("a typed password never appears in a snapshot", ((String) after.get("html")).contains(SECRET));

        Map<String, Object> info = call(r -> c.viewInfo(r)).data;
        assertEquals("mobile", info.get("layout"));
        screenshot("plugin-visible-page");
    }

    @Test
    public void guardsRefuseAChangedPageBlockersAndHiddenTargets() throws Exception {
        open("login.html");
        Map<String, Object> snap = waitFor("login.html");
        WindowState.Guard g = guardOf(snap, Collections.<String>emptyList());

        assertEquals(Codes.NOT_ACTIONABLE, call(r -> c.click("#hidden-btn", g, r)).code);
        assertEquals(Codes.NOT_ACTIONABLE, call(r -> c.click("#disabled-btn", g, r)).code);
        assertEquals(Codes.NOT_FOUND, call(r -> c.click("#nope", g, r)).code);
        assertEquals(Codes.BAD_SELECTOR, call(r -> c.click("##", g, r)).code);

        WindowState.Guard blocked = guardOf(snap, Collections.singletonList("#login"));
        assertEquals(Codes.PAGE_CHANGED, call(r -> c.fill("#user", SECRET, blocked, r)).code);
        WindowState.Guard stale = new WindowState.Guard(ORIGIN, "load-old", g.navSeq, g.blockers);
        assertEquals(Codes.PAGE_CHANGED, call(r -> c.fill("#user", SECRET, stale, r)).code);
        WindowState.Guard wrongOrigin = new WindowState.Guard("https://example.com", g.loadId, g.navSeq, g.blockers);
        assertEquals(Codes.PAGE_CHANGED, call(r -> c.click("#submit", wrongOrigin, r)).code);

        // Submit: the page moves on, so the old guard no longer works.
        assertNull(call(r -> c.fill("#user", "demo-user", g, r)).code);
        assertNull(call(r -> c.click("#submit", g, r)).code);
        waitFor("otp.html?csrf=");
        assertEquals(Codes.PAGE_CHANGED, call(r -> c.fill("#user", SECRET, g, r)).code);
    }

    @Test
    public void refusesOtherOriginsForLinksPostsAndNavigate() throws Exception {
        assertEquals(Codes.OUT_OF_SCOPE, call(r -> c.navigate("https://example.com/", null, r)).code);
        assertEquals(Codes.OUT_OF_SCOPE, call(r -> c.navigate("http://appassets.androidplatform.net/assets/bankwebview/login.html", null, r)).code);
        open("login.html");
        Map<String, Object> snap = waitFor("login.html");
        WindowState.Guard g = guardOf(snap, Collections.<String>emptyList());

        assertNull(call(r -> c.click("#ext", g, r)).code);
        SystemClock.sleep(1500);
        Map<String, Object> s1 = call(r -> c.snapshot(r)).data;
        assertTrue(String.valueOf(s1.get("url")).startsWith(BASE));
        assertTrue(events.contains("navigationBlocked:win-1"));

        events.clear();
        Map<String, Object> fresh = waitFor("login.html");
        WindowState.Guard g2 = guardOf(fresh, Collections.<String>emptyList());
        assertNull(call(r -> c.click("#extpost-btn", g2, r)).code);
        SystemClock.sleep(2000);
        Map<String, Object> s2 = call(r -> c.snapshot(r)).data;
        assertFalse("a form POST to another origin never commits there", String.valueOf(s2.get("url")).contains("example.com"));
        assertTrue(events.contains("navigationBlocked:win-1"));
        // Out of scope pages (about:blank here) are never scripted: the snapshot is the empty placeholder.
        if (!String.valueOf(s2.get("url")).startsWith(BASE)) {
            assertEquals("<html><head></head><body></body></html>", s2.get("html"));
        }
    }

    @Test
    public void reportsNewWindowsWithoutFollowingThem() throws Exception {
        open("login.html");
        Map<String, Object> snap = waitFor("login.html");
        assertNull(call(r -> c.click("#newwin", guardOf(snap, Collections.<String>emptyList()), r)).code);
        long end = SystemClock.uptimeMillis() + 10_000;
        List<?> wins = null;
        while (SystemClock.uptimeMillis() < end) {
            wins = (List<?>) call(r -> c.windows(r)).data.get("windows");
            if (wins.size() == 2) break;
            SystemClock.sleep(200);
        }
        assertNotNull(wins);
        assertEquals(2, wins.size());
        assertEquals(Boolean.TRUE, ((Map<?, ?>) wins.get(0)).get("focused"));
        assertEquals(Boolean.FALSE, ((Map<?, ?>) wins.get(1)).get("focused"));
        assertTrue(events.contains("windowOpened:win-2"));
        assertNull(call(r -> c.focusWindow("win-2", r)).code);
        waitFor("child.html");
        screenshot("plugin-new-window");
        assertEquals(Codes.NO_WINDOW, call(r -> c.focusWindow("win-9", r)).code);
    }

    @Test
    public void otpTypedWhenSmsAutofillIsUnavailableAndCaptchaCrop() throws Exception {
        // This emulator image (AOSP) has no Google Play services, so SMS User Consent is unavailable.
        boolean sms = SmsConsent.isAvailable(activity);
        Res smsRes = call(r -> new SmsConsent(activity).start(new SmsConsent.Listener() {
            @Override
            public void onConsentIntent(android.content.Intent consent) {
                r.ok(null);
            }

            @Override
            public void onFailure(String code) {
                r.fail(code);
            }
        }));
        if (!sms) assertEquals(Codes.SMS_UNAVAILABLE, smsRes.code);

        open("otp.html");
        Map<String, Object> snap = waitFor("otp.html");
        WindowState.Guard g = guardOf(snap, Collections.<String>emptyList());
        assertNull(call(r -> c.fill("#otp", "482915", g, r)).code);
        assertFalse(((String) call(r -> c.snapshot(r)).data.get("html")).contains("482915"));

        Res img = call(r -> c.captureRect("#captcha", r));
        assertNull(img.code);
        assertEquals("image/png", img.data.get("mime"));
        byte[] png = Base64.decode((String) img.data.get("base64"), Base64.DEFAULT);
        Bitmap bmp = BitmapFactory.decodeByteArray(png, 0, png.length);
        assertNotNull(bmp);
        assertTrue(bmp.getWidth() > 50 && bmp.getHeight() > 20);
        assertTrue("the crop is not blank", distinctColors(bmp) > 2);
        screenshot("plugin-otp-manual");
    }

    @Test
    public void reportsLayoutInLandscapeAndHonoursBounds() throws Exception {
        open("login.html");
        waitFor("login.html");
        onMain(() -> activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE));
        SystemClock.sleep(2500);
        Map<String, Object> info = call(r -> c.viewInfo(r)).data;
        assertEquals("landscape", info.get("orientation"));
        // A phone keeps its mobile user agent, so banks still serve mobile pages.
        assertEquals("mobile", info.get("layout"));
        onMain(() -> c.setBounds(new int[] {0, 0, 420, 260}));
        SystemClock.sleep(500);
        Map<String, Object> after = call(r -> c.viewInfo(r)).data;
        assertEquals(420.0, ((Number) after.get("width")).doubleValue(), 2.0);
        screenshot("plugin-landscape-bounds");
        onMain(() -> {
            c.setBounds(null);
            activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
        });
    }

    @Test
    public void aDifferentScopeClosesTheOldBanksWindows() throws Exception {
        open("login.html");
        waitFor("login.html");
        assertEquals(1, ((List<?>) call(r -> c.windows(r)).data.get("windows")).size());
        assertNull(call(r -> c.setScope(Arrays.asList("https://example.com"), r)).code);
        assertEquals(0, ((List<?>) call(r -> c.windows(r)).data.get("windows")).size());
        assertEquals(Codes.BAD_ARGUMENT, call(r -> c.setScope(Arrays.asList("http://example.com"), r)).code);
    }

    private static int distinctColors(Bitmap b) {
        java.util.HashSet<Integer> seen = new java.util.HashSet<>();
        for (int y = 0; y < b.getHeight(); y += 4) {
            for (int x = 0; x < b.getWidth(); x += 4) seen.add(b.getPixel(x, y));
        }
        return seen.size();
    }
}
