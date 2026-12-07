package com.itsluminous.bankroll.bankwebview;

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
import android.webkit.CookieManager;
import android.webkit.WebView;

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

import com.itsluminous.bankroll.MainActivity;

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
    /** Hosts of every main-frame request the controller let through to the network layer. */
    private final List<String> passedOn = Collections.synchronizedList(new ArrayList<>());
    /** Path, query and Referer ("-" when none) of every main-frame request the controller let through. */
    private final List<String> mainFrame = Collections.synchronizedList(new ArrayList<>());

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

    private boolean onMainGet(java.util.function.BooleanSupplier f) throws InterruptedException {
        boolean[] out = new boolean[1];
        onMain(() -> out[0] = f.getAsBoolean());
        return out[0];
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
        // Bank sessions need separate WebView profiles; without them no bank opens. Fail loudly, never skip.
        assertTrue("this device's WebView lacks MULTI_PROFILE; run on a WebView that has it",
            androidx.webkit.WebViewFeature.isFeatureSupported(androidx.webkit.WebViewFeature.MULTI_PROFILE));
        scenario = ActivityScenario.launch(MainActivity.class);
        scenario.onActivity(a -> activity = a);
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(
                InstrumentationRegistry.getInstrumentation().getContext()))
            .build();
        onMain(() -> {
            c = new BankWebViewController(activity, ((BridgeActivity) activity).getBridge().getWebView(),
                (name, id) -> events.add(name + ":" + id), req -> {
                    if (req.isForMainFrame()) {
                        passedOn.add(req.getUrl().getHost());
                        String ref = null;
                        for (Map.Entry<String, String> h : req.getRequestHeaders().entrySet()) {
                            if ("referer".equalsIgnoreCase(h.getKey())) ref = h.getValue();
                        }
                        mainFrame.add(req.getUrl().getPath() + "?" + req.getUrl().getQuery() + " " + (ref == null ? "-" : ref));
                    }
                    return loader.shouldInterceptRequest(req.getUrl());
                });
            c.setVisible(true);
        });
        assertNull(call(r -> c.setScope(Collections.singletonList(ORIGIN), r)).code);
        // The app types only inside the login lock (see PageGate); these tests fill as the host does.
        assertNull(call(r -> c.setLoginLock(true, r)).code);
    }

    @After
    public void tearDown() throws Exception {
        if (c != null) onMain(() -> c.dispose());
        if (scenario != null) scenario.close();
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
        assertFalse("a text value mirrored into the attribute is stripped", html.contains("mirrored-should-strip"));
        assertFalse("data-* on fields stripped", html.contains("data-should-strip"));
        assertFalse("textarea text stripped", html.contains("textarea-should-strip"));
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

    /**
     * A blocker stops an action only while it is rendered (ScriptBuilder.SHOWS): a match the page
     * keeps without a visible box (HDFC's always-present empty session-alert wrapper) lets the
     * action through; a prompt that shows, however it is drawn, still stops it.
     */
    @Test
    public void blockersStopActionsOnlyWhileRendered() throws Exception {
        open("blockers.html");
        Map<String, Object> snap = waitFor("blockers.html");
        for (String present : new String[] {"#empty-wrapper", "#class-hidden", "#vis-hidden", "#big-template", "#clearfix", "#clearfix-space", "#nothing-matches"}) {
            WindowState.Guard g = guardOf(snap, Collections.singletonList(present));
            assertNull(present + " is not rendered: the click goes through", call(r -> c.click("#go", g, r)).code);
        }
        for (String showing : new String[] {"#zero-wrapper", "#contents-wrapper", "#transparent", "#scaled", ".multi", "#vis-hidden-parent", "#text-zero", "#pseudo"}) {
            WindowState.Guard g = guardOf(snap, Collections.singletonList(showing));
            assertEquals(showing + " shows: the click is refused", Codes.PAGE_CHANGED, call(r -> c.click("#go", g, r)).code);
            assertEquals(showing + " shows: nothing is typed", Codes.PAGE_CHANGED, call(r -> c.fill("#uid", SECRET, g, r)).code);
        }
        // The wrapper alone, as on HDFC's real sign-in page: typing goes on.
        WindowState.Guard onlyEmpty = guardOf(snap, Collections.singletonList("#empty-wrapper"));
        assertNull(call(r -> c.fill("#uid", "demo-user", onlyEmpty, r)).code);
        // The reset prompt appears after the read: the very next fill and click are refused.
        WindowState.Guard g = guardOf(snap, Collections.<String>emptyList());
        assertNull(call(r -> c.click("#show-reset", g, r)).code);
        WindowState.Guard reset = guardOf(snap, Collections.singletonList("#reset-modal"));
        assertEquals(Codes.PAGE_CHANGED, call(r -> c.fill("#uid", SECRET, reset, r)).code);
        assertEquals(Codes.PAGE_CHANGED, call(r -> c.click("#go", reset, r)).code);
        screenshot("plugin-blockers-reset-shown");
    }

    /**
     * The on-page CAPTCHA wait (PNB): waitFilled answers only whether the field holds enough
     * characters, never what they are, and changes nothing on the page.
     */
    @Test
    public void waitFilledSaysOnlyWhetherTheFieldHoldsEnoughCharacters() throws Exception {
        open("login.html");
        Map<String, Object> snap = waitFor("login.html");
        WindowState.Guard g = guardOf(snap, Collections.<String>emptyList());
        Res empty = call(r -> c.waitFilled("#user", 6, 600, r));
        assertNull(empty.code);
        assertEquals(Boolean.FALSE, empty.data.get("ok"));
        assertNull(call(r -> c.fill("#user", "ABC12", g, r)).code);
        assertEquals("five of six characters is not enough", Boolean.FALSE, call(r -> c.waitFilled("#user", 6, 600, r)).data.get("ok"));
        assertNull(call(r -> c.fill("#user", "ABC123", g, r)).code);
        Res full = call(r -> c.waitFilled("#user", 6, 5000, r));
        assertEquals(Boolean.TRUE, full.data.get("ok"));
        assertFalse("the value never leaves the page", String.valueOf(full.data).contains("ABC123"));
        assertEquals(Collections.singleton("ok"), full.data.keySet());
        assertEquals(Boolean.FALSE, call(r -> c.waitFilled("#nope", 1, 600, r)).data.get("ok"));
        // A password field always answers false, however much it holds.
        assertNull(call(r -> c.fill("#pwd", SECRET, g, r)).code);
        assertEquals(Boolean.FALSE, call(r -> c.waitFilled("#pwd", 1, 600, r)).data.get("ok"));
        assertEquals(Codes.BAD_SELECTOR, call(r -> c.waitFilled("##", 1, 600, r)).code);
        // Nothing moved: the same document is still showing, so the guard still works.
        assertNull(call(r -> c.click("#submit", g, r)).code);
    }

    /** A fill also releases a key, so a page that enables its button on keyup (PNB's User ID page) sees it typed. */
    @Test
    public void fillEnablesAButtonThatWaitsForAKeyRelease() throws Exception {
        open("blockers.html");
        Map<String, Object> snap = waitFor("blockers.html");
        WindowState.Guard g = guardOf(snap, Collections.<String>emptyList());
        assertEquals(Codes.NOT_ACTIONABLE, call(r -> c.click("#continue", g, r)).code);
        assertNull(call(r -> c.fill("#uid", "demo-user", g, r)).code);
        assertNull(call(r -> c.click("#continue", g, r)).code);
        // The page navigates on an Enter key release; give it time to, then check it did not.
        SystemClock.sleep(1500);
        Map<String, Object> after = call(r -> c.snapshot(r)).data;
        assertTrue("no Enter was sent: still the same page", String.valueOf(after.get("url")).endsWith("blockers.html"));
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
        // The engine never types into, or submits, a form that posts to another origin.
        assertEquals(Codes.OUT_OF_SCOPE, call(r -> c.fill("#extpost-field", SECRET, g2, r)).code);
        assertEquals(Codes.OUT_OF_SCOPE, call(r -> c.click("#extpost-btn", g2, r)).code);
        // Also when the selector names something inside the submit button, or the field's label.
        assertEquals(Codes.OUT_OF_SCOPE, call(r -> c.click("#extpost-span", g2, r)).code);
        assertEquals(Codes.OUT_OF_SCOPE, call(r -> c.click("#extpost-label", g2, r)).code);
        // A form whose action is javascript: sends nothing anywhere and stays usable.
        assertNull(call(r -> c.fill("#js-field", "x", g2, r)).code);
        // A page script that posts there anyway is stopped before the request leaves the phone,
        // and the bank page stays where it was.
        passedOn.clear();
        assertNull(call(r -> c.click("#script-post", g2, r)).code);
        SystemClock.sleep(2000);
        Map<String, Object> s2 = call(r -> c.snapshot(r)).data;
        assertTrue(String.valueOf(s2.get("url")).startsWith(BASE));
        assertTrue(events.contains("navigationBlocked:win-1"));
        assertFalse("no request to example.com reached the network layer", passedOn.contains("example.com"));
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
        org.junit.Assume.assumeFalse("this check is for phones without Play services", sms);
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
        if (!sms) {
            assertEquals(Codes.SMS_UNAVAILABLE, smsRes.code);
        }

        open("otp.html");
        Map<String, Object> snap = waitFor("otp.html");
        WindowState.Guard g = guardOf(snap, Collections.<String>emptyList());
        assertNull(call(r -> c.fill("#otp", "482915", g, r)).code);
        assertFalse(((String) call(r -> c.snapshot(r)).data.get("html")).contains("482915"));

        Res img = call(r -> c.captureRect("#captcha", r));
        assertNull(img.code);
        assertEquals("image/png", img.data.get("mime"));
        assertEquals(Boolean.FALSE, img.data.get("clipped"));
        byte[] png = Base64.decode((String) img.data.get("base64"), Base64.DEFAULT);
        Bitmap bmp = BitmapFactory.decodeByteArray(png, 0, png.length);
        assertNotNull(bmp);
        assertTrue(bmp.getWidth() > 50 && bmp.getHeight() > 20);
        assertTrue("the crop is not blank", distinctColors(bmp) > 2);
        assertTrue("the crop is the CAPTCHA (its stripe colours)", hasColourNear(bmp, 0xffe082) && hasColourNear(bmp, 0xffd54f));
        screenshot("plugin-otp-manual");
    }

    /**
     * PNB's password page has no viewport tag and is wider than a phone, so Chromium widens the
     * layout viewport to the page (innerWidth 1300) while the screen shows a phone-wide part of
     * it at the device scale. The CAPTCHA crop must come from that visible part at that scale.
     */
    @Test
    public void captchaOnAPageWiderThanThePhoneIsCopied() throws Exception {
        open("wide-captcha.html");
        waitFor("wide-captcha.html");
        for (int round = 0; round < 3; round++) {
            if (round == 2) {
                // The Refresh dialog's layout: the bank page cut to the visible part of its box.
                onMain(() -> c.setBounds(new int[] {0, 300, 400, 300}, new int[] {0, -200, 400, 500}));
                SystemClock.sleep(800);
            }
            Res img = call(r -> c.captureRect("img[id=\"dynamicImage\"]", r));
            assertNull(img.code);
            // The case under test: the layout viewport is the page's width, much wider than the
            // part on screen, and that part is scrolled inside it (on master this gave a crop of
            // the wrong size in the wrong place).
            String vp = pageJs("innerWidth+','+visualViewport.width+','+visualViewport.offsetLeft");
            String[] f = vp.replace("\"", "").split(",");
            assertTrue("round " + round + ": a wide layout viewport " + vp,
                Double.parseDouble(f[0]) > 1.5 * Double.parseDouble(f[1]) && Double.parseDouble(f[2]) > 0);
            byte[] png = Base64.decode((String) img.data.get("base64"), Base64.DEFAULT);
            Bitmap bmp = BitmapFactory.decodeByteArray(png, 0, png.length);
            assertNotNull(bmp);
            float density = activity.getResources().getDisplayMetrics().density;
            // The picture's size on screen: 140x50 CSS px at the device scale, or a little less
            // where Chromium zooms the page out to keep its width (the cut layout, page scale 0.97).
            String at = "round " + round + ": ";
            assertEquals(at + "unclipped", Boolean.FALSE, img.data.get("clipped"));
            assertTrue(at + "width " + bmp.getWidth(), bmp.getWidth() > 0.9 * 140 * density && bmp.getWidth() < 140 * density + 3);
            assertEquals(at + "the picture's shape", bmp.getWidth() * 50.0 / 140.0, bmp.getHeight(), 3);
            // The picture is four bands: red, green, blue, near-black, each a quarter of the width.
            int y = bmp.getHeight() / 2;
            assertTrue("red band", near(bmp.getPixel(bmp.getWidth() / 8, y), 0xd32f2f));
            assertTrue("green band", near(bmp.getPixel(bmp.getWidth() * 3 / 8, y), 0x388e3c));
            assertTrue("blue band", near(bmp.getPixel(bmp.getWidth() * 5 / 8, y), 0x1976d2));
            assertTrue("dark band", near(bmp.getPixel(bmp.getWidth() * 7 / 8, y), 0x212121));
        }
        onMain(() -> c.setBounds(null));
        screenshot("plugin-wide-captcha");
    }

    /** A crop of one colour (nothing drawn, or the wrong place) is not a picture: the person reads it on the page. */
    @Test
    public void aCaptureOfOneColourIsRefused() throws Exception {
        open("wide-captcha.html");
        waitFor("wide-captcha.html");
        assertEquals(Codes.CAPTURE_FAILED, call(r -> c.captureRect("#flat", r)).code);
    }

    /** Evaluates a JavaScript expression in the bank view and returns its JSON result. */
    private String pageJs(String expr) throws Exception {
        android.webkit.WebView view = (android.webkit.WebView) gateLayout().getChildAt(0);
        String[] out = new String[1];
        CountDownLatch l = new CountDownLatch(1);
        onMain(() -> view.evaluateJavascript(expr, v -> {
            out[0] = v;
            l.countDown();
        }));
        assertTrue(l.await(5, TimeUnit.SECONDS));
        return out[0];
    }

    private static boolean near(int p, int rgb) {
        int dr = Math.abs(((p >> 16) & 0xff) - ((rgb >> 16) & 0xff));
        int dg = Math.abs(((p >> 8) & 0xff) - ((rgb >> 8) & 0xff));
        int db = Math.abs((p & 0xff) - (rgb & 0xff));
        return dr + dg + db < 24;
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

    /** Taps the middle of the CSS-px rect of the app WebView, as a person would. */
    private void tapCss(int x, int y, int w, int h) throws Exception {
        int[] loc = new int[2];
        float[] density = new float[1];
        onMain(() -> {
            ((BridgeActivity) activity).getBridge().getWebView().getLocationOnScreen(loc);
            density[0] = activity.getResources().getDisplayMetrics().density;
        });
        float sx = loc[0] + (x + w / 2f) * density[0];
        float sy = loc[1] + (y + h / 2f) * density[0];
        long t = SystemClock.uptimeMillis();
        android.app.Instrumentation inst = InstrumentationRegistry.getInstrumentation();
        inst.sendPointerSync(android.view.MotionEvent.obtain(t, t, android.view.MotionEvent.ACTION_DOWN, sx, sy, 0));
        inst.sendPointerSync(android.view.MotionEvent.obtain(t, t + 60, android.view.MotionEvent.ACTION_UP, sx, sy, 0));
    }

    @Test
    public void watchOnlyByDefaultStopsTouchesUntilTakenOver() throws Exception {
        open("touch.html");
        waitFor("touch.html");
        onMain(() -> c.setBounds(new int[] {20, 120, 300, 300}));
        SystemClock.sleep(500);
        // Watch-only is the default: no setInteractive(false) needed.
        assertFalse(c.isInteractive());
        tapCss(20, 120, 300, 300);
        SystemClock.sleep(1500);
        assertTrue("a watch-only tap must not reach the bank page",
            String.valueOf(call(r -> c.snapshot(r)).data.get("url")).contains("touch.html"));
        // Automation is not gated: a script click still works while watch-only.
        Map<String, Object> snap = call(r -> c.snapshot(r)).data;
        assertNull(call(r -> c.click("#anywhere", guardOf(snap, Collections.<String>emptyList()), r)).code);
        waitFor("otp.html");
        open("touch.html");
        waitFor("touch.html");
        assertNull(call(r -> c.setLoginLock(false, r)).code);
        onMain(() -> c.setInteractive(true));
        assertTrue(c.isInteractive());
        tapCss(20, 120, 300, 300);
        waitFor("otp.html");
        // A closed session starts the next one watch-only again.
        onMain(() -> c.close());
        assertFalse(c.isInteractive());
    }

    /**
     * The shared page (the Refresh screen lets the person use it) closes while the app types a
     * login: a tap does not reach it, a fill outside the lock is refused, and releasing the lock
     * gives the page back.
     */
    @Test
    public void theLoginLockClosesASharedPageAndTheAppTypesOnlyInsideIt() throws Exception {
        open("touch.html");
        waitFor("touch.html");
        onMain(() -> c.setBounds(new int[] {20, 120, 300, 300}));
        onMain(() -> c.setInteractive(true));
        SystemClock.sleep(500);
        assertTrue(onMainGet(() -> c.isLoginLocked()));
        assertFalse(onMainGet(() -> c.touchesReachPage()));
        tapCss(20, 120, 300, 300);
        SystemClock.sleep(1500);
        assertTrue("a tap while the login is typed must not reach the bank page",
            String.valueOf(call(r -> c.snapshot(r)).data.get("url")).contains("touch.html"));
        assertNull(call(r -> c.setLoginLock(false, r)).code);
        Map<String, Object> snap = call(r -> c.snapshot(r)).data;
        WindowState.Guard g = guardOf(snap, Collections.<String>emptyList());
        assertEquals("no fill outside the lock", Codes.NOT_LOCKED, call(r -> c.fill("#anywhere", "x", g, r)).code);
        assertEquals("no login submit outside the lock", Codes.NOT_LOCKED, call(r -> c.click("#anywhere", g, true, r)).code);
        assertTrue(onMainGet(() -> c.touchesReachPage()));
        tapCss(20, 120, 300, 300);
        waitFor("otp.html");
    }

    private TouchGateLayout gateLayout() throws Exception {
        TouchGateLayout[] out = new TouchGateLayout[1];
        onMain(() -> {
            android.view.ViewGroup content = activity.findViewById(android.R.id.content);
            for (int i = 0; i < content.getChildCount(); i++) {
                if (content.getChildAt(i) instanceof TouchGateLayout) out[0] = (TouchGateLayout) content.getChildAt(i);
            }
        });
        assertNotNull(out[0]);
        return out[0];
    }

    /**
     * Accessibility services cannot act on the bank page while the login is typed: the page is
     * hidden from them and the WebView refuses their actions; a new session starts unlocked.
     */
    @Test
    public void theLoginLockKeepsAccessibilityActionsOutAndANewSessionStartsUnlocked() throws Exception {
        open("login.html");
        waitFor("login.html");
        TouchGateLayout layout = gateLayout();
        assertTrue(onMainGet(() -> c.isLoginLocked()));
        assertTrue(onMainGet(() -> layout.getImportantForAccessibility() == android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS));
        assertTrue(onMainGet(() -> {
            android.webkit.WebView w = (android.webkit.WebView) layout.getChildAt(0);
            boolean viewRefused = !w.performAccessibilityAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK, null);
            android.view.accessibility.AccessibilityNodeProvider p = w.getAccessibilityNodeProvider();
            boolean nodesRefused = p == null || !p.performAction(android.view.View.NO_ID, android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK, null);
            return viewRefused && nodesRefused;
        }));
        assertNull(call(r -> c.setScope(Collections.singletonList(ORIGIN), r)).code);
        assertFalse("a new login session starts unlocked", onMainGet(() -> c.isLoginLocked()));
        assertTrue(onMainGet(() -> layout.getImportantForAccessibility() == android.view.View.IMPORTANT_FOR_ACCESSIBILITY_AUTO));
    }

    /** The refusing wrapper over the page's own accessibility nodes, on a stub provider (no service needed). */
    @Test
    public void theAccessibilityWrapperRefusesActionsOnlyWhileLocked() {
        int[] performed = {0};
        android.view.accessibility.AccessibilityNodeProvider stub = new android.view.accessibility.AccessibilityNodeProvider() {
            @Override
            public boolean performAction(int virtualViewId, int action, android.os.Bundle arguments) {
                performed[0]++;
                return true;
            }
        };
        boolean[] locked = {true};
        android.view.accessibility.AccessibilityNodeProvider wrapped = LockedAccessibility.wrap(stub, () -> locked[0]);
        assertFalse(wrapped.performAction(7, android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK, null));
        assertFalse(wrapped.performAction(7, android.view.accessibility.AccessibilityNodeInfo.ACTION_SET_TEXT, null));
        assertEquals("nothing reached the page while locked", 0, performed[0]);
        locked[0] = false;
        assertTrue(wrapped.performAction(7, android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK, null));
        assertEquals(1, performed[0]);
    }

    /** Whether the field holds at least n characters, waiting up to timeoutMs (the native check reads no value). */
    private boolean holds(String selector, int n, long timeoutMs) throws Exception {
        Res r = call(x -> c.waitFilled(selector, n, timeoutMs, x));
        return r.data != null && Boolean.TRUE.equals(r.data.get("ok"));
    }

    /**
     * Keys too: a person typing into a bank field on the shared page reaches it, but once the app
     * takes the login lock their keys do not (the field loses focus and the keyboard closes), so
     * nothing they type can mix into a value the app types.
     */
    @Test
    public void theLoginLockKeepsThePersonsKeysOutOfTheBankPage() throws Exception {
        assertNull(call(r -> c.setLoginLock(false, r)).code);
        open("keys.html");
        waitFor("keys.html");
        onMain(() -> c.setBounds(new int[] {20, 120, 300, 300}));
        onMain(() -> c.setInteractive(true));
        SystemClock.sleep(500);
        tapCss(20, 120, 300, 300);
        SystemClock.sleep(800);
        android.app.Instrumentation inst = InstrumentationRegistry.getInstrumentation();
        inst.sendStringSync("ab");
        assertTrue("shared: the person's keys reach the field", holds("#k", 2, 3000));
        assertNull(call(r -> c.setLoginLock(true, r)).code);
        inst.sendStringSync("cdef");
        assertFalse("locked: none of the person's keys reach the field", holds("#k", 3, 1500));
        assertNull(call(r -> c.setLoginLock(false, r)).code);
        tapCss(20, 120, 300, 300);
        SystemClock.sleep(800);
        inst.sendStringSync("g");
        assertTrue("released: the page is the person's again", holds("#k", 3, 3000));
    }

    private static String attr(String html, String name) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile(name + "=\"([^\"]*)\"").matcher(html);
        return m.find() ? m.group(1) : null;
    }

    private static String slideClass(String html) {
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("class=\"([^\"]*)\" id=\"password-slide-wrapper\"").matcher(html);
        return m.find() ? m.group(1) : null;
    }

    /**
     * HDFC's sign-in is two-step: its page opens the password slide (opacity 0 until then) from the
     * Customer ID field's focus event. The watch-only bank view never holds input focus, so the
     * page's own focus() fires no event there; the fill must still deliver the focus a tap would,
     * or the password stays undrawn and the next fill is refused NOT_ACTIONABLE.
     */
    @Test
    public void fillDeliversTheFocusThatOpensATwoStepSignIn() throws Exception {
        open("two-step.html");
        Map<String, Object> snap = waitFor("two-step.html");
        assertFalse(c.isInteractive());
        WindowState.Guard g = guardOf(snap, Collections.<String>emptyList());
        assertEquals("step 2 is closed at load: the password is not drawn", Codes.NOT_ACTIONABLE, call(r -> c.fill("#password", SECRET, g, r)).code);
        assertNull(call(r -> c.fill("#username", "demo-user", g, r)).code);
        SystemClock.sleep(800);
        String html = (String) call(r -> c.snapshot(r)).data.get("html");
        String why = "page focus " + attr(html, "data-has-focus") + ", focus events " + attr(html, "data-focus-events") + ", slide '" + slideClass(html) + "'";
        assertEquals("the watch-only view has no input focus (" + why + ")", "false", attr(html, "data-has-focus"));
        assertEquals("one focus event reached the Customer ID field (" + why + ")", "1", attr(html, "data-focus-events"));
        assertFalse("step 2 opened (" + why + ")", slideClass(html).contains("slide-collapsed"));
        assertNull("the password is drawn now and is typed", call(r -> c.fill("#password", SECRET, g, r)).code);
        // Each fill delivers the focus a tap would: in an unfocused page even a field that already
        // holds focus never had an event for it.
        assertNull(call(r -> c.fill("#username", "demo-user", g, r)).code);
        assertNull(call(r -> c.fill("#username", "demo-user", g, r)).code);
        SystemClock.sleep(300);
        html = (String) call(r -> c.snapshot(r)).data.get("html");
        assertEquals("3", attr(html, "data-focus-events"));
        // A field the page focused by itself (no event in an unfocused page) still gets its focus event.
        assertNull(call(r -> c.click("#focus-pre", g, r)).code);
        SystemClock.sleep(200);
        assertEquals("the page's own focus() fired no event", "0", attr((String) call(r -> c.snapshot(r)).data.get("html"), "data-pre-events"));
        assertNull(call(r -> c.fill("#pre", "x", g, r)).code);
        SystemClock.sleep(200);
        assertEquals("1", attr((String) call(r -> c.snapshot(r)).data.get("html"), "data-pre-events"));
        // Nothing was submitted: still the sign-in page.
        assertTrue(String.valueOf(call(r -> c.snapshot(r)).data.get("url")).endsWith("two-step.html"));
        screenshot("plugin-two-step-opened");
        // A focus listener that shows a security prompt stops the fill before anything is typed.
        WindowState.Guard reset = guardOf(snap, Collections.singletonList("#reset-modal"));
        assertEquals(Codes.PAGE_CHANGED, call(r -> c.fill("#trap", SECRET, reset, r)).code);
        SystemClock.sleep(300);
        html = (String) call(r -> c.snapshot(r)).data.get("html");
        assertEquals("the prompt showed, nothing was typed", "0", attr(html, "data-trap-typed"));
        assertFalse(html.contains("<div id=\"reset-modal\" role=\"dialog\" aria-modal=\"true\" hidden"));
    }

    @Test
    public void refusesToActWhileTheBankPageIsHiddenOrTiny() throws Exception {
        open("login.html");
        Map<String, Object> snap = waitFor("login.html");
        WindowState.Guard g = guardOf(snap, Collections.<String>emptyList());
        onMain(() -> c.setVisible(false));
        assertEquals(Codes.NOT_VISIBLE, call(r -> c.fill("#user", SECRET, g, r)).code);
        assertEquals(Codes.NOT_VISIBLE, call(r -> c.click("#submit", g, r)).code);
        onMain(() -> {
            c.setVisible(true);
            c.setBounds(new int[] {0, 0, 40, 40});
        });
        SystemClock.sleep(300);
        assertEquals(Codes.NOT_VISIBLE, call(r -> c.fill("#user", SECRET, g, r)).code);
        onMain(() -> c.setBounds(null));
        SystemClock.sleep(300);
        assertNull(call(r -> c.fill("#user", "demo-user", g, r)).code);
    }

    @Test
    public void cutsTheBankPageToItsVisiblePartWithoutLayingItOutAgain() throws Exception {
        open("login.html");
        Map<String, Object> snap = waitFor("login.html");
        WindowState.Guard g = guardOf(snap, Collections.<String>emptyList());
        // The top 100 CSS px of a 300 x 260 box are scrolled out: 160 px show.
        onMain(() -> c.setBounds(new int[] {0, 0, 300, 160}, new int[] {0, -100, 300, 260}));
        SystemClock.sleep(500);
        Map<String, Object> info = call(r -> c.viewInfo(r)).data;
        assertEquals("the bank page keeps its full height", 260.0, ((Number) info.get("height")).doubleValue(), 2.0);
        assertTrue(onMainGet(() -> c.onScreen()));
        assertNull(call(r -> c.fill("#user", "demo-user", g, r)).code);
        // Only 60 px show: too little to watch, automation is refused before acting.
        onMain(() -> c.setBounds(new int[] {0, 0, 300, 60}, new int[] {0, -200, 300, 260}));
        SystemClock.sleep(500);
        assertEquals(260.0, ((Number) call(r -> c.viewInfo(r)).data.get("height")).doubleValue(), 2.0);
        assertFalse(onMainGet(() -> c.onScreen()));
        assertEquals(Codes.NOT_VISIBLE, call(r -> c.fill("#user", SECRET, g, r)).code);
        onMain(() -> c.setBounds(null));
    }

    /** The requests for `page` (path ending, with `query`) seen so far, as "path?query referer". */
    private List<String> requestsFor(String page, String query) {
        List<String> out = new ArrayList<>();
        synchronized (mainFrame) {
            for (String m : mainFrame) if (m.startsWith("/assets/bankwebview/" + page + "?" + query + " ")) out.add(m);
        }
        return out;
    }

    @Test
    public void aGuardedNavigateStartsFromThePageLikeATapOnALink() throws Exception {
        // PNB ended the session when its Account Summary link was opened with loadUrl (v0.1.4): a
        // navigation started from outside the page. The page must start it, so the request carries
        // the page's Referer, as a person's tap on the link does.
        open("home.html");
        Map<String, Object> snap = waitFor("home.html");
        assertNull(call(r -> c.navigate(BASE + "child.html?n=ref", guardOf(snap, Collections.singletonList("#banner")), r)).code);
        waitFor("child.html");
        List<String> reqs = requestsFor("child.html", "n=ref");
        assertEquals(reqs.toString(), 1, reqs.size());
        assertTrue("the request carries the page's Referer: " + reqs, reqs.get(0).endsWith(" " + BASE + "home.html")
            || reqs.get(0).endsWith(" " + ORIGIN + "/"));
        // Still refused on a page that changed since the read, and out of scope stays out of scope.
        assertEquals(Codes.PAGE_CHANGED, call(r -> c.navigate(BASE + "home.html", guardOf(snap, Collections.<String>emptyList()), r)).code);
        Map<String, Object> child = waitFor("child.html");
        assertEquals(Codes.OUT_OF_SCOPE, call(r -> c.navigate("https://example.com/x", guardOf(child, Collections.<String>emptyList()), r)).code);
    }

    @Test
    public void aGuardedNavigateCanReturnBeforeTheRequestIsSeen() throws Exception {
        // Measures the window the engine must not act in: right after navigate returns, does
        // waitIdle say idle while the snapshot still shows the page the navigation left? Reported,
        // not asserted (timing varies by device); the engine waits for the window to leave the page.
        int stale = 0;
        int runs = 15;
        for (int i = 0; i < runs; i++) {
            open("home.html");
            Map<String, Object> snap = waitFor("home.html");
            final int n = i;
            Res nav = new Res();
            Res idle = new Res();
            Res after = new Res();
            activity.runOnUiThread(() -> c.navigate(BASE + "child.html?race=" + n, guardOf(snap, Collections.singletonList("#banner")), new BankWebViewController.Result() {
                @Override
                public void ok(Map<String, Object> d) {
                    nav.ok(d);
                    // As the engine does next: wait for idle, then read.
                    c.waitIdle(0, new BankWebViewController.Result() {
                        @Override
                        public void ok(Map<String, Object> d2) {
                            idle.ok(d2);
                            c.snapshot(after);
                        }

                        @Override
                        public void fail(String code) {
                            idle.fail(code);
                            after.fail(code);
                        }
                    });
                }

                @Override
                public void fail(String code) {
                    nav.fail(code);
                    idle.fail(code);
                    after.fail(code);
                }
            }));
            assertTrue(after.done.await(30, TimeUnit.SECONDS));
            assertNull(nav.code);
            boolean idleSaid = idle.data != null && Boolean.TRUE.equals(idle.data.get("ok"));
            boolean oldPage = after.data != null && String.valueOf(after.data.get("url")).endsWith("home.html");
            if (idleSaid && oldPage && snap.get("loadId").equals(after.data.get("loadId"))) stale++;
            waitFor("child.html");
        }
        android.util.Log.i("BankWebViewRace", "stale reads right after navigate: " + stale + " of " + runs);
    }

    @Test
    public void guardedNavigateWorksWithoutAnySnapshotWhenThereAreNoBlockers() throws Exception {
        open("login.html");
        waitFor("login.html");
        // A fresh document the engine never read (user_types): build the guard from windows() only.
        assertNull(call(r -> c.navigate(BASE + "otp.html", null, r)).code);
        long end = SystemClock.uptimeMillis() + 10_000;
        Map<?, ?> win = null;
        while (SystemClock.uptimeMillis() < end) {
            call(r -> c.waitIdle(5000, r));
            win = (Map<?, ?>) ((List<?>) call(r -> c.windows(r)).data.get("windows")).get(0);
            if (String.valueOf(win.get("url")).endsWith("otp.html")) break;
            SystemClock.sleep(150);
        }
        WindowState.Guard g = new WindowState.Guard(ORIGIN, (String) win.get("loadId"), ((Number) win.get("navSeq")).intValue(),
            Collections.<String>emptyList());
        assertNull(call(r -> c.navigate(BASE + "home.html", g, r)).code);
        waitFor("home.html");
        WindowState.Guard withBlockers = new WindowState.Guard(ORIGIN, "unread-load", 0, Collections.singletonList("#banner"));
        assertEquals(Codes.PAGE_CHANGED, call(r -> c.navigate(BASE + "login.html", withBlockers, r)).code);
    }

    @Test
    public void aPopupThatClosesItselfHandsFocusBackToTheBankWindow() throws Exception {
        open("login.html");
        Map<String, Object> snap = waitFor("login.html");
        assertNull(call(r -> c.click("#newwin", guardOf(snap, Collections.<String>emptyList()), r)).code);
        long end = SystemClock.uptimeMillis() + 10_000;
        while (SystemClock.uptimeMillis() < end && ((List<?>) call(r -> c.windows(r)).data.get("windows")).size() < 2) {
            SystemClock.sleep(200);
        }
        assertNull(call(r -> c.focusWindow("win-2", r)).code);
        Map<String, Object> child = waitFor("child.html");
        assertNull(call(r -> c.click("#close", guardOf(child, Collections.<String>emptyList()), r)).code);
        end = SystemClock.uptimeMillis() + 10_000;
        List<?> wins = null;
        while (SystemClock.uptimeMillis() < end) {
            wins = (List<?>) call(r -> c.windows(r)).data.get("windows");
            if (wins.size() == 1) break;
            SystemClock.sleep(200);
        }
        assertEquals(1, wins.size());
        assertEquals(Boolean.TRUE, ((Map<?, ?>) wins.get(0)).get("focused"));
        assertTrue(events.contains("windowClosed:win-2"));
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

    /** Waits until the focused window shows `suffix` and its script has added #ready. */
    private String waitForReady(String suffix) throws Exception {
        long end = SystemClock.uptimeMillis() + 20_000;
        while (SystemClock.uptimeMillis() < end) {
            Map<String, Object> s = waitFor(suffix);
            String html = (String) s.get("html");
            if (html.contains("id=\"ready\"")) return html;
            SystemClock.sleep(200);
        }
        throw new AssertionError("page script did not finish: " + suffix);
    }

    private String appUrl() {
        return ((BridgeActivity) activity).getBridge().getLocalUrl();
    }

    /** Runs a script in the app's own WebView (not a bank window) once its page has loaded. */
    private String appEval(String script) throws Exception {
        WebView app = ((BridgeActivity) activity).getBridge().getWebView();
        long end = SystemClock.uptimeMillis() + 20_000;
        while (SystemClock.uptimeMillis() < end) {
            String[] out = new String[1];
            CountDownLatch l = new CountDownLatch(1);
            activity.runOnUiThread(() -> app.evaluateJavascript(
                "(function(){if(document.readyState!=='complete')return '__loading';" + script + "})()", v -> {
                    out[0] = v;
                    l.countDown();
                }));
            assertTrue(l.await(10, TimeUnit.SECONDS));
            if (!"\"__loading\"".equals(out[0])) return out[0];
            SystemClock.sleep(200);
        }
        throw new AssertionError("app page did not load");
    }

    private void setDefaultCookie(String url, String cookie) throws Exception {
        CountDownLatch l = new CountDownLatch(1);
        activity.runOnUiThread(() -> CookieManager.getInstance().setCookie(url, cookie, ok -> l.countDown()));
        assertTrue(l.await(10, TimeUnit.SECONDS));
    }

    private String defaultCookie(String url) throws Exception {
        String[] out = new String[1];
        onMain(() -> out[0] = CookieManager.getInstance().getCookie(url));
        return out[0] == null ? "" : out[0];
    }

    /**
     * Waits until each retired session profile is empty, read from inside it: a throwaway WebView in
     * that profile loads session-read.html (under the path-scoped cookie's path) and must report no
     * cookies, no localStorage and no IndexedDB.
     */
    private void assertProfilesEmptied(String... names) throws Exception {
        assertTrue(androidx.webkit.WebViewFeature.isFeatureSupported(androidx.webkit.WebViewFeature.MULTI_PROFILE));
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(
                InstrumentationRegistry.getInstrumentation().getContext()))
            .build();
        for (String n : names) {
            WebView[] v = new WebView[1];
            onMain(() -> {
                v[0] = new WebView(activity);
                androidx.webkit.WebViewCompat.setProfile(v[0], n);
                v[0].getSettings().setJavaScriptEnabled(true);
                v[0].getSettings().setDomStorageEnabled(true);
                v[0].setWebViewClient(new android.webkit.WebViewClient() {
                    @Override
                    public android.webkit.WebResourceResponse shouldInterceptRequest(WebView view, android.webkit.WebResourceRequest req) {
                        return loader.shouldInterceptRequest(req.getUrl());
                    }
                });
            });
            try {
                long end = SystemClock.uptimeMillis() + 20_000;
                String text = null;
                while (SystemClock.uptimeMillis() < end) {
                    onMain(() -> v[0].loadUrl(BASE + "session-read.html?t=" + SystemClock.uptimeMillis()));
                    text = readWhenReady(v[0]);
                    if (text != null && text.contains("cookies=[]") && text.contains("localStorage=[]") && text.contains("indexedDB=[]")) break;
                    SystemClock.sleep(250);
                }
                assertNotNull(text);
                assertTrue("retired session " + n + " still holds data: " + text,
                    text.contains("cookies=[]") && text.contains("localStorage=[]") && text.contains("indexedDB=[]"));
            } finally {
                onMain(() -> v[0].destroy());
            }
        }
    }

    /** The page text once session-read.html has appended #ready, or null after 10 s. */
    private String readWhenReady(WebView view) throws Exception {
        long end = SystemClock.uptimeMillis() + 10_000;
        while (SystemClock.uptimeMillis() < end) {
            String[] out = new String[1];
            CountDownLatch l = new CountDownLatch(1);
            onMain(() -> view.evaluateJavascript(
                "document.getElementById('ready') ? document.body.innerText : ''", r -> {
                    out[0] = r;
                    l.countDown();
                }));
            assertTrue(l.await(5, TimeUnit.SECONDS));
            if (out[0] != null && out[0].length() > 2) return out[0];
            SystemClock.sleep(200);
        }
        return null;
    }

    /**
     * The review finding: a second login of the same bank must start with none
     * of the first login's cookies or web storage, and the app's own origin
     * (its cookies and the localStorage that holds the Supabase session) must
     * be left alone.
     */
    @Test
    public void aSecondLoginOfTheSameBankSeesNoneOfTheFirstLoginsSession() throws Exception {
        // Test hygiene: nothing from an earlier run in the app's shared jar.
        setDefaultCookie(ORIGIN, "bt_sid=; Path=/; Secure; Max-Age=0");
        setDefaultCookie(ORIGIN + "/assets/bankwebview/", "bt_path=; Path=/assets/bankwebview/; Secure; Max-Age=0");
        // The app's own data, which a bank session must never touch.
        setDefaultCookie(appUrl(), "bt_app=keep; Path=/; Secure");
        assertEquals("\"keep\"", appEval("localStorage.setItem('bt-app-probe','keep');return localStorage.getItem('bt-app-probe');"));
        try {
            // Login one (setUp opened its session): the bank sets cookies and storage.
            open("session-set.html?v=login-one");
            waitForReady("session-set.html");
            open("session-read.html");
            String one = waitForReady("session-read.html");
            assertTrue("login one sees its own cookie", one.contains("bt_sid=login-one"));
            assertTrue("login one sees its path cookie", one.contains("bt_path=login-one"));
            assertTrue("login one sees its localStorage", one.contains("localStorage=[login-one]"));
            assertTrue("login one sees its IndexedDB", one.contains("indexedDB=[bt_db_login-one]"));

            String[] profileOne = new String[1];
            onMain(() -> profileOne[0] = c.sessionProfile());

            // Login two of the same bank: the host opens a new session with the same origins.
            assertNull(call(r -> c.setScope(Collections.singletonList(ORIGIN), r)).code);
            String[] profileTwo = new String[1];
            onMain(() -> profileTwo[0] = c.sessionProfile());
            assertNotNull(profileTwo[0]);
            assertFalse("login two has its own profile", profileTwo[0].equals(profileOne[0]));
            open("session-read.html");
            String two = waitForReady("session-read.html");
            assertFalse("login two must not see login one's cookies: " + two, two.contains("login-one"));
            assertTrue(two.contains("cookies=[]"));
            assertTrue(two.contains("localStorage=[]"));
            assertTrue(two.contains("indexedDB=[]"));

            // Bank cookies never land in the app's own cookie jar.
            assertFalse(defaultCookie(ORIGIN).contains("bt_sid"));

            // Ending the session empties both logins' profiles and leaves the app's own origin alone.
            onMain(() -> c.close());
            assertProfilesEmptied(profileOne[0], profileTwo[0]);
            assertTrue(defaultCookie(appUrl()).contains("bt_app=keep"));
            assertEquals("\"keep\"", appEval("return localStorage.getItem('bt-app-probe');"));
        } finally {
            // The app's probe data goes whatever happened, without hiding the real failure.
            try {
                setDefaultCookie(appUrl(), "bt_app=; Path=/; Secure; Max-Age=0");
                appEval("localStorage.removeItem('bt-app-probe');return 'ok';");
            } catch (Throwable cleanup) {
                android.util.Log.w("BankWebViewTest", "probe clean-up failed: " + cleanup);
            }
        }
    }

    private static boolean hasColourNear(Bitmap b, int rgb) {
        for (int y = 0; y < b.getHeight(); y += 2) {
            for (int x = 0; x < b.getWidth(); x += 2) {
                int p = b.getPixel(x, y);
                int dr = Math.abs(((p >> 16) & 0xff) - ((rgb >> 16) & 0xff));
                int dg = Math.abs(((p >> 8) & 0xff) - ((rgb >> 8) & 0xff));
                int db = Math.abs((p & 0xff) - (rgb & 0xff));
                if (dr + dg + db < 12) return true;
            }
        }
        return false;
    }

    /** The test pages are local, so they stand in for the bank's origin with the same notice. */
    private void useTestNotices() throws InterruptedException {
        onMain(() -> c.setNoticesForTest(new PageDialogs(Collections.singletonMap(ORIGIN,
            Collections.singletonList(PageDialogs.Notice.phrases(Collections.singletonList("click on ok to proceed"),
                Collections.<String>emptyList(), 0))))));
    }

    private void waitForEvent(String prefix) throws InterruptedException {
        long end = SystemClock.uptimeMillis() + 15_000;
        while (SystemClock.uptimeMillis() < end) {
            synchronized (events) {
                for (String e : events) if (e.startsWith(prefix)) return;
            }
            SystemClock.sleep(100);
        }
        throw new AssertionError("no event " + prefix + " in " + events);
    }

    private boolean hasEvent(String prefix) {
        synchronized (events) {
            for (String e : events) if (e.startsWith(prefix)) return true;
        }
        return false;
    }

    /** v0.1.6 left every alert to Android: the read below then waited until someone tapped OK. */
    @Test
    public void aKnownNoticeIsAcceptedAndReadsGoOn() throws Exception {
        useTestNotices();
        open("dialog.html?kind=alert&text=" + android.net.Uri.encode("Dear customer,\n1. Notices.\nClick on OK to proceed."));
        waitForEvent("noticeAccepted:");
        Res s = new Res();
        activity.runOnUiThread(() -> c.snapshot(s));
        assertTrue("the read waited on the alert", s.done.await(5, TimeUnit.SECONDS));
        assertNull(s.code);
        long end = SystemClock.uptimeMillis() + 5_000;
        String html = String.valueOf(s.data.get("html"));
        while (!html.contains("data-after-dialog=\"ok\"") && SystemClock.uptimeMillis() < end) {
            SystemClock.sleep(150);
            html = String.valueOf(call(r -> c.snapshot(r)).data.get("html"));
        }
        assertTrue("the page's script went on after the alert", html.contains("data-after-dialog=\"ok\""));
        assertFalse(hasEvent("pageDialog:"));
    }

    @Test
    public void anyOtherAlertIsLeftToThePersonAndStopsTheWindow() throws Exception {
        useTestNotices();
        open("dialog.html?kind=alert&text=" + android.net.Uri.encode("Your account is locked."));
        waitForEvent("pageDialog:");
        screenshot("dialog-unknown-alert");
        assertFalse(hasEvent("noticeAccepted:"));
        // The person dismisses Android's dialog; the window then takes no reads or actions.
        InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
        SystemClock.sleep(500);
        assertEquals(Codes.PAGE_DIALOG, call(r -> c.snapshot(r)).code);
        WindowState.Guard g = new WindowState.Guard(ORIGIN, "any", 0, Collections.<String>emptyList());
        assertEquals(Codes.PAGE_DIALOG, call(r -> c.click("#go", g, r)).code);
        assertEquals(Codes.PAGE_DIALOG, call(r -> c.navigate(BASE + "home.html", g, r)).code);
    }

    @Test
    public void aConfirmIsNeverAnsweredByTheApp() throws Exception {
        useTestNotices();
        // Even with the known notice's text: a question is the person's to answer.
        open("dialog.html?kind=confirm&text=" + android.net.Uri.encode("Click on OK to proceed."));
        waitForEvent("pageDialog:");
        assertFalse(hasEvent("noticeAccepted:"));
        InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
        SystemClock.sleep(500);
        assertEquals(Codes.PAGE_DIALOG, call(r -> c.snapshot(r)).code);
    }

    @Test
    public void theBanksOwnNoticesAreNotAcceptedFromAnotherOrigin() throws Exception {
        // Production table (PNB's origin only): text it accepts from PNB is left to the person here.
        open("dialog.html?kind=alert&text=" + android.net.Uri.encode("1. Challenge Questions. 2. Debit Card. 3. Malware. Click on OK to proceed."));
        waitForEvent("pageDialog:");
        assertFalse(hasEvent("noticeAccepted:"));
        InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
        SystemClock.sleep(500);
        assertEquals(Codes.PAGE_DIALOG, call(r -> c.snapshot(r)).code);
    }

    /** v0.1.6 / fc9d770: an unknown alert raised by the app's own click held the click's answer until someone tapped OK. */
    @Test
    public void anUnknownAlertRaisedByTheAppsClickAnswersTheClickAtOnce() throws Exception {
        useTestNotices();
        open("dialog.html?on=click&kind=alert&text=" + android.net.Uri.encode("Invalid characters in User ID"));
        Map<String, Object> snap = waitFor("on=click");
        WindowState.Guard g = guardOf(snap, Collections.<String>emptyList());
        Res click = new Res();
        activity.runOnUiThread(() -> c.click("#go", g, click));
        assertTrue("the click waited on the alert", click.done.await(5, TimeUnit.SECONDS));
        assertEquals(Codes.PAGE_DIALOG, click.code);
        assertTrue(hasEvent("pageDialog:"));
        Res wait = new Res();
        activity.runOnUiThread(() -> c.waitSelector("#go", 3000, wait));
        assertTrue(wait.done.await(5, TimeUnit.SECONDS));
        assertEquals(Codes.PAGE_DIALOG, wait.code);
        InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
    }

    /** A known notice's text in a frame of another origin is not accepted (the frame's own URL is checked). */
    @Test
    public void aNoticeFromAFrameOfAnotherOriginIsNotAccepted() throws Exception {
        useTestNotices();
        open("dialog.html?kind=iframe&text=" + android.net.Uri.encode("Dear customer, click on OK to proceed."));
        waitFor("kind=iframe");
        SystemClock.sleep(3000);
        assertFalse("a frame's alert was accepted as the page's notice", hasEvent("noticeAccepted:"));
        // The frame's alert did fire, and was left to the person (so this test is not vacuous).
        assertTrue("the frame's alert never reached the app", hasEvent("pageDialog:"));
        InstrumentationRegistry.getInstrumentation().sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
    }

    /** Ending the session while Android shows a page's dialog leaves no dialog over the app. */
    @Test
    public void closingTheSessionDismissesAPagesDialog() throws Exception {
        useTestNotices();
        open("dialog.html?kind=alert&text=" + android.net.Uri.encode("Your account is locked."));
        waitForEvent("pageDialog:");
        long shown = SystemClock.uptimeMillis() + 5_000;
        while (onMainGet(() -> activity.hasWindowFocus()) && SystemClock.uptimeMillis() < shown) SystemClock.sleep(100);
        assertFalse("the dialog should hold the focus", onMainGet(() -> activity.hasWindowFocus()));
        onMain(() -> c.close());
        long end = SystemClock.uptimeMillis() + 5_000;
        while (!onMainGet(() -> activity.hasWindowFocus()) && SystemClock.uptimeMillis() < end) SystemClock.sleep(100);
        screenshot("dialog-after-close");
        assertTrue("a page's dialog stayed over the app after close()", onMainGet(() -> activity.hasWindowFocus()));
    }

    private static int distinctColors(Bitmap b) {
        java.util.HashSet<Integer> seen = new java.util.HashSet<>();
        for (int y = 0; y < b.getHeight(); y += 4) {
            for (int x = 0; x < b.getWidth(); x += 4) seen.add(b.getPixel(x, y));
        }
        return seen.size();
    }
}
