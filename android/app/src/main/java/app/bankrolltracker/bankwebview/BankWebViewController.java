package app.bankrolltracker.bankwebview;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.util.Base64;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Owns the bank windows: native WebViews shown over the app (the person
 * watches everything automation does and can type on the bank page), the
 * allowed origins, and every operation the refresh engine performs.
 *
 * Rules kept here:
 * - No addJavascriptInterface, no javascript: URLs, no document-start
 *   script. Each scripted operation injects one small script (ScriptBuilder)
 *   only into a page whose origin is in scope.
 * - A main-frame load outside the scope is refused three ways:
 *   shouldOverrideUrlLoading (links, scripts), shouldInterceptRequest (every
 *   main-frame request including form POSTs, refused before it leaves the
 *   phone) and onPageStarted (anything that still committed, such as a
 *   redirect), which stops it and shows about:blank.
 * - Values passed to fill are never logged, stored in a field, or returned.
 *
 * Every public method must be called on the main thread.
 */
public final class BankWebViewController {

    /** The result of one operation. `fail` takes a code from {@link Codes}. */
    public interface Result {
        void ok(Map<String, Object> data);

        void fail(String code);
    }

    /** Notifications to the app: names and window ids only, never a URL or page content. */
    public interface Events {
        void onEvent(String name, String windowId);
    }

    /** Lets an instrumented test serve local pages (WebViewAssetLoader). Production passes null. */
    public interface RequestInterceptor {
        WebResourceResponse intercept(WebResourceRequest request);
    }

    static final int MAX_WINDOWS = 6;
    static final float DEFAULT_HEIGHT_FRACTION = 0.7f;
    private static final long WAIT_POLL_MS = 100;
    private static final long SELECTOR_POLL_MS = 250;
    private static final int MAX_CAPTURE_PIXELS = 4_000_000;
    /** The bank page must be at least this big (dp) on screen before automation types or taps. */
    static final int MIN_VISIBLE_DP = 120;

    /** Set once a bank WebView exists in this process; web debugging stays off until the process ends. */
    private static boolean debuggingLocked = false;

    private final Activity activity;
    private final View appWebView;
    private final Events events;
    private final RequestInterceptor interceptor;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final List<Win> wins = new ArrayList<>();
    private final OnBackPressedCallback back;
    private final View.OnLayoutChangeListener relayout = (v, l, t, r, b, ol, ot, or, ob) -> {
        if (r - l != or - ol || b - t != ob - ot || l != ol || t != ot) applyBounds();
    };

    private FrameLayout container;
    private volatile OriginPolicy scope = OriginPolicy.NONE;
    private String focusedId;
    private int seq;
    private boolean visible;
    /** Custom bounds in CSS px of the app WebView, or null for the default. */
    private int[] bounds;
    private boolean closed;
    /** Bumped by cancelWaits(); a wait loop stops when its generation is old. */
    private int waitGen;

    private static final class Win {
        final WindowState state;
        final WebView view;

        Win(WindowState state, WebView view) {
            this.state = state;
            this.view = view;
        }
    }

    public BankWebViewController(Activity activity, View appWebView, Events events, RequestInterceptor interceptor) {
        this.activity = activity;
        this.appWebView = appWebView;
        this.events = events;
        this.interceptor = interceptor;
        this.back = new OnBackPressedCallback(false) {
            @Override
            public void handleOnBackPressed() {
                // While the bank page shows, Back goes back in the bank page and never leaves the app.
                Win w = focused();
                if (w != null && w.view.canGoBack()) w.view.goBack();
            }
        };
        if (activity instanceof ComponentActivity) {
            ((ComponentActivity) activity).getOnBackPressedDispatcher().addCallback(back);
        }
    }

    /** Re-applies the debugging lock after a new Capacitor bridge in the same process turned it back on. */
    public static void reapplyDebuggingLock() {
        if (debuggingLocked) WebView.setWebContentsDebuggingEnabled(false);
    }

    static boolean isDebuggingLocked() {
        return debuggingLocked;
    }

    // ---- scope and navigation -------------------------------------------------------

    /** Sets the allowed origins. A different set closes every bank window first. */
    public void setScope(List<String> origins, Result r) {
        final OriginPolicy next;
        try {
            next = OriginPolicy.of(origins);
        } catch (IllegalArgumentException e) {
            r.fail(Codes.BAD_ARGUMENT);
            return;
        }
        if (!next.sameAs(scope)) {
            closeAllWindows();
            scope = next;
        }
        r.ok(null);
    }

    public void navigate(String url, WindowState.Guard guard, Result r) {
        if (!scope.allows(url)) {
            r.fail(Codes.OUT_OF_SCOPE);
            return;
        }
        Win w = focused();
        if (guard == null) {
            if (w == null) w = wins.isEmpty() ? newWindow(null) : wins.get(0);
            focus(w);
            w.view.loadUrl(url);
            r.ok(null);
            return;
        }
        final Win target = w;
        if (target == null || !target.state.matchesNative(guard, target.view.getUrl(), scope)) {
            r.fail(Codes.PAGE_CHANGED);
            return;
        }
        if (!onScreen()) {
            r.fail(Codes.NOT_VISIBLE);
            return;
        }
        String token = target.state.docToken(guard.loadId);
        if (guard.blockers.isEmpty()) {
            // Nothing to look for in the page: no script at all.
            target.view.loadUrl(url);
            r.ok(null);
            return;
        }
        if (token == null) {
            // Blockers can only be checked by script, on a page the engine has read; refuse rather than guess.
            r.fail(Codes.PAGE_CHANGED);
            return;
        }
        run(target, ScriptBuilder.blockers(guard.origin, token, guard.blockers), new Result() {
            @Override
            public void ok(Map<String, Object> data) {
                if (!target.state.matchesNative(guard, target.view.getUrl(), scope) || focused() != target) {
                    r.fail(Codes.PAGE_CHANGED);
                    return;
                }
                target.view.loadUrl(url);
                r.ok(null);
            }

            @Override
            public void fail(String code) {
                r.fail(code);
            }
        });
    }

    // ---- reading ----------------------------------------------------------------------

    public void snapshot(Result r) {
        snapshotAttempt(r, 0);
    }

    private void snapshotAttempt(Result r, int attempt) {
        final Win w = focused();
        if (w == null) {
            r.fail(Codes.NO_WINDOW);
            return;
        }
        final String url = urlOf(w);
        final String loadId = w.state.loadId();
        final int navSeq = w.state.navSeq();
        if (w.state.pending() && attempt < 3) {
            // A navigation is in flight: getUrl() may already name the next page while the old one is scripted.
            main.postDelayed(() -> snapshotAttempt(r, attempt + 1), 150);
            return;
        }
        if (!scope.allows(url)) {
            // Not a bank page (about:blank, or a page that was refused): nothing is injected.
            r.ok(snapshotData(w, url, loadId, navSeq, "", "<html><head></head><body></body></html>"));
            return;
        }
        run(w, ScriptBuilder.snapshot(OriginPolicy.originOf(url)), new Result() {
            @Override
            public void ok(Map<String, Object> data) {
                if (!loadId.equals(w.state.loadId()) || navSeq != w.state.navSeq()) {
                    // The document changed while the script ran: the HTML may belong to either; read again.
                    if (attempt < 3) {
                        main.postDelayed(() -> snapshotAttempt(r, attempt + 1), 150);
                    } else {
                        r.fail(Codes.PAGE_CHANGED);
                    }
                    return;
                }
                w.state.learnDocToken(loadId, Json.str(data, "d"));
                String html = Json.str(data, "h");
                String title = Json.str(data, "t");
                r.ok(snapshotData(w, url, loadId, navSeq, title == null ? "" : title, html == null ? "" : html));
            }

            @Override
            public void fail(String code) {
                r.fail(code);
            }
        });
    }

    private static Map<String, Object> snapshotData(Win w, String url, String loadId, int navSeq, String title, String html) {
        Map<String, Object> m = new HashMap<>();
        m.put("windowId", w.state.id);
        m.put("loadId", loadId);
        m.put("navSeq", navSeq);
        m.put("url", url);
        m.put("title", title);
        m.put("html", html);
        return m;
    }

    public void windows(Result r) {
        List<Object> list = new ArrayList<>();
        for (Win w : wins) {
            Map<String, Object> m = new HashMap<>();
            m.put("id", w.state.id);
            m.put("url", urlOf(w));
            String title = w.view.getTitle();
            m.put("title", title == null ? "" : title);
            m.put("loadId", w.state.loadId());
            m.put("navSeq", w.state.navSeq());
            m.put("focused", w.state.id.equals(focusedId));
            list.add(m);
        }
        Map<String, Object> out = new HashMap<>();
        out.put("windows", list);
        r.ok(out);
    }

    public void viewInfo(Result r) {
        Win w = focused();
        View v = w != null ? w.view : container;
        int width = v != null && v.getWidth() > 0 ? v.getWidth() : appWebView.getWidth();
        int height = v != null && v.getHeight() > 0 ? v.getHeight() : appWebView.getHeight();
        String ua = w != null ? w.view.getSettings().getUserAgentString() : WebSettings.getDefaultUserAgent(activity);
        LayoutInfo info = LayoutInfo.of(ua, width, height, activity.getResources().getDisplayMetrics().density);
        Map<String, Object> m = new HashMap<>();
        m.put("layout", info.layout);
        m.put("mobileUserAgent", info.mobileUserAgent);
        m.put("width", info.widthCssPx);
        m.put("height", info.heightCssPx);
        m.put("orientation",
            activity.getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE ? "landscape" : "portrait");
        r.ok(m);
    }

    // ---- acting -------------------------------------------------------------------------

    /**
     * Types `value` into one field. The native guard runs first, on this
     * thread, and the script repeats the page-side checks (same document,
     * origin, no blocker, visible and enabled) before setting the value.
     */
    public void fill(String selector, String value, WindowState.Guard guard, Result r) {
        Win w = focused();
        if (w == null || !w.state.matches(guard, w.view.getUrl(), scope)) {
            r.fail(Codes.PAGE_CHANGED);
            return;
        }
        if (!onScreen()) {
            r.fail(Codes.NOT_VISIBLE);
            return;
        }
        String script = ScriptBuilder.fill(guard.origin, w.state.docToken(guard.loadId), selector, value, guard.blockers,
            scope.origins());
        run(w, script, afterAct(w, guard, r));
    }

    public void click(String selector, WindowState.Guard guard, Result r) {
        Win w = focused();
        if (w == null || !w.state.matches(guard, w.view.getUrl(), scope)) {
            r.fail(Codes.PAGE_CHANGED);
            return;
        }
        if (!onScreen()) {
            r.fail(Codes.NOT_VISIBLE);
            return;
        }
        run(w, ScriptBuilder.click(guard.origin, w.state.docToken(guard.loadId), selector, guard.blockers, scope.origins()),
            afterAct(w, guard, r));
    }

    /**
     * A navigation that started between the native check and the script
     * (the person pressed Enter at that moment) is reported as PAGE_CHANGED,
     * so the engine re-reads before doing anything else. The script already
     * refused a different document; this covers the same document leaving.
     */
    private Result afterAct(Win w, WindowState.Guard guard, Result r) {
        return new Result() {
            @Override
            public void ok(Map<String, Object> data) {
                if (w.state.navSeq() != guard.navSeq || !guard.loadId.equals(w.state.loadId())) r.fail(Codes.PAGE_CHANGED);
                else r.ok(data);
            }

            @Override
            public void fail(String code) {
                r.fail(code);
            }
        };
    }

    /** True when the bank windows are shown and big enough on screen for the person to watch. */
    boolean onScreen() {
        if (!visible || container == null || container.getVisibility() != View.VISIBLE || !container.isShown()) return false;
        float density = activity.getResources().getDisplayMetrics().density;
        int min = Math.round(MIN_VISIBLE_DP * density);
        android.graphics.Rect r = new android.graphics.Rect();
        return container.getGlobalVisibleRect(r) && r.width() >= min && r.height() >= min;
    }

    /** Ends every running wait (the engine aborted it); each resolves {ok:false}. */
    public void cancelWaits() {
        waitGen++;
    }

    /** Resolves {ok:true} once nothing is loading in the focused window, {ok:false} on timeout. No script. */
    public void waitIdle(long timeoutMs, Result r) {
        final long end = System.currentTimeMillis() + Args.timeout(timeoutMs);
        final int gen = waitGen;
        Runnable check = new Runnable() {
            @Override
            public void run() {
                if (closed) {
                    r.fail(Codes.CLOSED);
                    return;
                }
                if (gen != waitGen) {
                    r.ok(okData(false));
                    return;
                }
                Win w = focused();
                if (w != null) w.state.expireStale(System.currentTimeMillis(), w.view.getProgress() >= 100);
                if (w == null || !w.state.pending()) {
                    r.ok(okData(true));
                } else if (System.currentTimeMillis() >= end) {
                    r.ok(okData(false));
                } else {
                    main.postDelayed(this, WAIT_POLL_MS);
                }
            }
        };
        check.run();
    }

    /** Polls for a selector in the focused bank page (script runs only on an in-scope, settled page). */
    public void waitSelector(String selector, long timeoutMs, Result r) {
        final long end = System.currentTimeMillis() + Args.timeout(timeoutMs);
        final int gen = waitGen;
        final Runnable[] self = new Runnable[1];
        self[0] = () -> {
            if (closed) {
                r.fail(Codes.CLOSED);
                return;
            }
            if (gen != waitGen) {
                r.ok(okData(false));
                return;
            }
            Win w = focused();
            String url = w == null ? null : urlOf(w);
            if (w == null || w.state.pending() || !scope.allows(url)) {
                retryOrTimeout(self[0], end, r);
                return;
            }
            run(w, ScriptBuilder.hasSelector(OriginPolicy.originOf(url), selector), new Result() {
                @Override
                public void ok(Map<String, Object> data) {
                    if (Json.bool(data, "f")) r.ok(okData(true));
                    else retryOrTimeout(self[0], end, r);
                }

                @Override
                public void fail(String code) {
                    if (Codes.BAD_SELECTOR.equals(code)) r.fail(code);
                    else retryOrTimeout(self[0], end, r);
                }
            });
        };
        self[0].run();
    }

    private void retryOrTimeout(Runnable again, long end, Result r) {
        if (System.currentTimeMillis() >= end) r.ok(okData(false));
        else main.postDelayed(again, SELECTOR_POLL_MS);
    }

    /** Crops the element (a CAPTCHA image) out of the rendered bank page as a PNG. */
    public void captureRect(String selector, Result r) {
        final Win w = focused();
        if (w == null) {
            r.fail(Codes.NO_WINDOW);
            return;
        }
        final String url = urlOf(w);
        final String loadId = w.state.loadId();
        final String token = w.state.docToken(loadId);
        if (!scope.allows(url) || token == null || w.state.pending()) {
            r.fail(Codes.PAGE_CHANGED);
            return;
        }
        run(w, ScriptBuilder.rect(OriginPolicy.originOf(url), token, selector), new Result() {
            @Override
            public void ok(Map<String, Object> d) {
                // Give the scroll one frame to draw before reading pixels.
                main.postDelayed(() -> crop(w, loadId, d, r), 80);
            }

            @Override
            public void fail(String code) {
                r.fail(code);
            }
        });
    }

    private void crop(Win w, String loadId, Map<String, Object> d, Result r) {
        if (closed || !wins.contains(w) || focused() != w || !loadId.equals(w.state.loadId())) {
            r.fail(Codes.PAGE_CHANGED);
            return;
        }
        double vw = Json.num(d, "vw", 0);
        int viewW = w.view.getWidth();
        int viewH = w.view.getHeight();
        if (vw <= 0 || viewW <= 0 || viewH <= 0) {
            r.fail(Codes.CAPTURE_FAILED);
            return;
        }
        double scale = viewW / vw;
        // The element's rectangle intersected with the visible viewport, in view pixels.
        double ex = Json.num(d, "x", 0) * scale;
        double ey = Json.num(d, "y", 0) * scale;
        int x0 = clamp((int) Math.floor(ex), 0, viewW);
        int y0 = clamp((int) Math.floor(ey), 0, viewH);
        int x1 = clamp((int) Math.ceil(ex + Json.num(d, "w", 0) * scale), 0, viewW);
        int y1 = clamp((int) Math.ceil(ey + Json.num(d, "h", 0) * scale), 0, viewH);
        if (x1 - x0 < 1 || y1 - y0 < 1) {
            r.fail(Codes.NOT_ACTIONABLE);
            return;
        }
        int x = x0;
        int y = y0;
        int cw = x1 - x0;
        int ch = y1 - y0;
        if ((long) cw * ch > MAX_CAPTURE_PIXELS) {
            r.fail(Codes.TOO_LARGE);
            return;
        }
        try {
            Bitmap bmp = Bitmap.createBitmap(cw, ch, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bmp);
            canvas.drawColor(Color.WHITE);
            canvas.translate(-x - w.view.getScrollX(), -y - w.view.getScrollY());
            w.view.draw(canvas);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.PNG, 100, out);
            bmp.recycle();
            Map<String, Object> m = new HashMap<>();
            m.put("mime", "image/png");
            m.put("base64", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
            m.put("width", cw);
            m.put("height", ch);
            r.ok(m);
        } catch (RuntimeException | OutOfMemoryError e) {
            r.fail(Codes.CAPTURE_FAILED);
        }
    }

    // ---- windows and display -------------------------------------------------------

    public void focusWindow(String id, Result r) {
        Win w = find(id);
        if (w == null) {
            r.fail(Codes.NO_WINDOW);
            return;
        }
        focus(w);
        r.ok(null);
    }

    public void closeWindow(String id, Result r) {
        Win w = find(id);
        if (w == null) {
            r.fail(Codes.NO_WINDOW);
            return;
        }
        destroy(w);
        r.ok(null);
    }

    public void setVisible(boolean show) {
        visible = show;
        ensureContainer();
        container.setVisibility(show ? View.VISIBLE : View.INVISIBLE);
        back.setEnabled(show);
    }

    public boolean isVisible() {
        return visible;
    }

    /** Custom bounds in CSS px of the app WebView; null restores the default. */
    public void setBounds(int[] cssRect) {
        bounds = cssRect;
        ensureContainer();
        applyBounds();
    }

    /** Closes every bank window and forgets the scope. Cookies stay, as in a browser. */
    public void close() {
        closeAllWindows();
        scope = OriginPolicy.NONE;
        if (container != null) {
            appWebView.removeOnLayoutChangeListener(relayout);
            ViewGroup parent = (ViewGroup) container.getParent();
            if (parent != null) parent.removeView(container);
            container = null;
        }
        visible = false;
        back.setEnabled(false);
        bounds = null;
    }

    /** Called when the activity goes away: nothing may run after this. */
    public void dispose() {
        close();
        closed = true;
        back.remove();
        main.removeCallbacksAndMessages(null);
    }

    // ---- internals --------------------------------------------------------------------

    private void ensureContainer() {
        if (container != null) return;
        container = new FrameLayout(activity);
        container.setBackgroundColor(Color.WHITE);
        container.setVisibility(visible ? View.VISIBLE : View.INVISIBLE);
        container.setElevation(8 * activity.getResources().getDisplayMetrics().density);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            container.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        }
        ViewGroup content = activity.findViewById(android.R.id.content);
        content.addView(container, new FrameLayout.LayoutParams(1, 1));
        appWebView.addOnLayoutChangeListener(relayout);
        applyBounds();
    }

    /**
     * Places the bank windows. Default: full width from the top of the app,
     * below the status bar, over 70% of its height, leaving a strip of the
     * app below (the Refresh screen decides the real layout with setBounds).
     */
    private void applyBounds() {
        if (container == null) return;
        ViewGroup content = (ViewGroup) container.getParent();
        if (content == null) return;
        int[] app = new int[2];
        int[] root = new int[2];
        appWebView.getLocationInWindow(app);
        content.getLocationInWindow(root);
        int originX = app[0] - root[0];
        int originY = app[1] - root[1];
        float density = activity.getResources().getDisplayMetrics().density;
        int left;
        int top;
        int width;
        int height;
        if (bounds != null) {
            left = originX + Math.round(bounds[0] * density);
            top = originY + Math.round(bounds[1] * density);
            width = Math.round(bounds[2] * density);
            height = Math.round(bounds[3] * density);
        } else {
            int inset = 0;
            WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(appWebView);
            if (insets != null) {
                Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
                inset = Math.max(0, bars.top - app[1]);
            }
            left = originX;
            top = originY + inset;
            width = Math.max(1, appWebView.getWidth());
            height = Math.max(1, Math.round((appWebView.getHeight() - inset) * DEFAULT_HEIGHT_FRACTION));
        }
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(Math.max(1, width), Math.max(1, height));
        lp.leftMargin = left;
        lp.topMargin = top;
        container.setLayoutParams(lp);
    }

    private Win focused() {
        return focusedId == null ? null : find(focusedId);
    }

    private Win find(String id) {
        if (id == null) return null;
        for (Win w : wins) if (w.state.id.equals(id)) return w;
        return null;
    }

    private void focus(Win w) {
        focusedId = w.state.id;
        for (Win o : wins) o.view.setVisibility(o == w ? View.VISIBLE : View.INVISIBLE);
        w.view.bringToFront();
    }

    private static String urlOf(Win w) {
        String u = w.view.getUrl();
        return u == null ? "about:blank" : u;
    }

    private static int clamp(int v, int lo, int hi) {
        return Math.max(lo, Math.min(hi, v));
    }

    private static Map<String, Object> okData(boolean ok) {
        Map<String, Object> m = new HashMap<>();
        m.put("ok", ok);
        return m;
    }

    /**
     * Runs one ScriptBuilder script in the window. The script's own result
     * object is decoded; `{e: code}` fails with that code. The script string
     * is not kept after this call.
     */
    private void run(Win w, String script, Result r) {
        w.view.evaluateJavascript(script, raw -> {
            if (closed) {
                r.fail(Codes.CLOSED);
                return;
            }
            Map<String, Object> data;
            try {
                Object v = Json.parse(raw);
                if (!(v instanceof Map)) {
                    // null: the page changed or the script did not run.
                    r.fail(Codes.PAGE_CHANGED);
                    return;
                }
                @SuppressWarnings("unchecked")
                Map<String, Object> m = (Map<String, Object>) v;
                data = m;
            } catch (Json.ParseException e) {
                r.fail(Codes.SCRIPT_ERROR);
                return;
            }
            String e = Json.str(data, "e");
            if (e != null) r.fail(Codes.fromScript(e));
            else r.ok(data);
        });
    }

    private Win newWindow(String forcedId) {
        ensureContainer();
        String id = forcedId != null ? forcedId : "win-" + (++seq);
        WindowState state = new WindowState(id);
        WebView view = createWebView(state);
        Win w = new Win(state, view);
        wins.add(w);
        container.addView(view, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        return w;
    }

    private boolean closing;

    private void closeAllWindows() {
        closing = true;
        try {
            for (Win w : new ArrayList<>(wins)) destroy(w);
        } finally {
            closing = false;
        }
        focusedId = null;
    }

    private void destroy(Win w) {
        boolean wasFocused = w.state.id.equals(focusedId);
        wins.remove(w);
        if (wasFocused) {
            // The page closed the window it was on (a popup): show the newest remaining bank window, so
            // the person never watches an empty panel. A window on another site is never focused here.
            focusedId = null;
            if (!closing) {
                for (int i = wins.size() - 1; i >= 0; i--) {
                    if (scope.allows(urlOf(wins.get(i)))) {
                        focus(wins.get(i));
                        break;
                    }
                }
            }
        }
        if (container != null) container.removeView(w.view);
        w.view.stopLoading();
        w.view.destroy();
        if (events != null) events.onEvent("windowClosed", w.state.id);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private WebView createWebView(WindowState state) {
        if (!debuggingLocked) {
            WebView.setWebContentsDebuggingEnabled(false);
            debuggingLocked = true;
        }
        WebView view = new WebView(activity);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            view.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        }
        // The same settings as the debug probe (BankProbeActivity), so its rung-2 result carries over.
        WebSettings s = view.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        // User agent left at the WebView default.
        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(view, true);
        // Downloads are never started; the request that turned into one no longer counts as loading.
        view.setDownloadListener((u, ua, cd, mime, len) -> {
            state.navigationEnded();
            emit("downloadBlocked", state.id);
        });
        view.setWebViewClient(new Client(state));
        view.setWebChromeClient(new Chrome());
        return view;
    }

    /** 204: the navigation is dropped and the current page stays, without contacting the other site. */
    private static WebResourceResponse refused() {
        return new WebResourceResponse("text/plain", "utf-8", 204, "No Content",
            Collections.<String, String>emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private void emit(String name, String id) {
        if (events != null) events.onEvent(name, id);
    }

    private final class Client extends WebViewClient {
        private final WindowState state;

        Client(WindowState state) {
            this.state = state;
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (!request.isForMainFrame()) return false;
            String url = request.getUrl().toString();
            if (OriginPolicy.isBlank(url) || scope.allows(url)) return false;
            // A refused redirect ends the request that was in flight.
            if (request.isRedirect()) state.navigationEnded();
            emit("navigationBlocked", state.id);
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            // WebView background thread: only the volatile scope and the synchronized state are touched.
            if (request.isForMainFrame()) {
                String url = request.getUrl().toString();
                if (!OriginPolicy.isBlank(url)) {
                    if (!scope.allows(url)) {
                        main.post(() -> emit("navigationBlocked", state.id));
                        return refused();
                    }
                    state.navigationRequested(System.currentTimeMillis());
                }
            }
            return interceptor == null ? null : interceptor.intercept(request);
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            if (!OriginPolicy.isBlank(url) && !scope.allows(url)) {
                view.stopLoading();
                state.navigationEnded();
                emit("navigationBlocked", state.id);
                view.loadUrl("about:blank");
                return;
            }
            state.documentStarted();
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            state.documentFinished();
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, android.webkit.WebResourceError error) {
            if (request.isForMainFrame()) state.navigationEnded();
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // Keep the app alive: drop the window whose renderer died.
            Win w = find(state.id);
            if (w != null) destroy(w);
            return true;
        }
    }

    private final class Chrome extends WebChromeClient {
        /** Bank pages' console output never reaches logcat. */
        @Override
        public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
            return true;
        }

        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
            if (wins.size() >= MAX_WINDOWS || scope.isEmpty()) return false;
            Win child = newWindow(null);
            // Reported, not followed: the engine decides when to switch. The focused window stays on top.
            child.view.setVisibility(View.INVISIBLE);
            Win f = focused();
            if (f != null) f.view.bringToFront();
            WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
            transport.setWebView(child.view);
            resultMsg.sendToTarget();
            emit("windowOpened", child.state.id);
            return true;
        }

        @Override
        public void onCloseWindow(WebView window) {
            for (Win w : new ArrayList<>(wins)) {
                if (w.view == window) destroy(w);
            }
        }
    }
}
