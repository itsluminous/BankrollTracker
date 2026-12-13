package com.itsluminous.bankroll.bankwebview;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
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
import android.view.ViewTreeObserver;
import android.view.inputmethod.InputMethodManager;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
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
import androidx.webkit.Profile;
import androidx.webkit.ProfileStore;
import androidx.webkit.WebSettingsCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import com.itsluminous.bankroll.applock.SecureWindow;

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
 * - A refused main-frame load to one of the session's maintenance pages (the bank's
 *   own "down for maintenance" page, outside its origins: setScope) marks the
 *   window: every later read or action there fails BANK_MAINTENANCE, and
 *   windows() reports it (a flag, never the URL), so the login stops as the
 *   bank being down instead of as an unexpected site.
 * - Values passed to fill are never logged, stored in a field, or returned.
 * - A page alert() blocks the page's script, and every read, until it is dismissed. During a
 *   login session the app accepts by itself only a known bank notice from that bank's origin
 *   ({@link PageDialogs}). Any other alert, and every confirm() or prompt(), is shown to the
 *   person in a dialog the app owns (it looks like Android's own), and the window is marked: a
 *   script the app was running there is answered PAGE_DIALOG at once, and every later read or
 *   action on it fails PAGE_DIALOG, so the login stops instead of acting on a page the bank
 *   interrupted. Ending the window or the session dismisses the dialog (the page is answered
 *   Cancel). The dialog text is shown only to the person: never logged, stored or returned.
 * - Each login session (setScope) runs in its own WebView profile
 *   ({@link BankSessions}): a new login starts with no cookies, web storage,
 *   cache or service workers from an earlier login (the new profile did not
 *   exist before). The previous session's profile has its cookies and web
 *   storage cleared, asynchronously since no window uses it any more, and is
 *   deleted by the first login of a later run (WebView will not delete a
 *   profile it loaded in this process). The app's own WebView (the default
 *   profile, which holds the app's Supabase session) is never touched.
 *
 * Every public method must be called on the main thread.
 */
public final class BankWebViewController {

    /** The result of one operation. `fail` takes a code from {@link Codes}. */
    public interface Result {
        void ok(Map<String, Object> data);

        void fail(String code);
    }

    /**
     * Notifications to the app: names and window ids only, never a URL or page content. A few carry
     * one fixed fact for the refresh log ({@link #onEvent(String, String, Map)}): navigationBlocked
     * whether the refused page was one of the bank's maintenance pages, netError the
     * WebViewClient ERROR_* constant of a main-frame load that failed (never its description).
     */
    public interface Events {
        void onEvent(String name, String windowId);

        /** An event with its fixed facts (booleans and int codes only). By default the facts are dropped. */
        default void onEvent(String name, String windowId, Map<String, Object> facts) {
            onEvent(name, windowId);
        }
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
    /**
     * After the login lock takes focus away from a bank field the person was typing in, the IME
     * commits its unfinished text to that field. The lock resolves only after this long, so that
     * text lands before the app's fill replaces the value, never after it.
     */
    static final long IME_SETTLE_MS = 250;
    private static final int SNAPSHOT_TRIES = 20;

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

    private TouchGateLayout container;
    private volatile OriginPolicy scope = OriginPolicy.NONE;
    private String focusedId;
    private int seq;
    private boolean visible;
    /**
     * Whether the person may use the bank page (the Refresh screen shares it with automation), and
     * whether the app holds the login lock while it types a credential and taps Log In. Watch-only
     * and unlocked by default, and again after close. See PageGate.
     */
    private final PageGate gate = new PageGate();
    /** Custom bounds in CSS px of the app WebView, or null for the default. */
    private int[] bounds;
    /**
     * With custom bounds, where the bank page lies inside them (CSS px: offset 0 or less, then its
     * full size), or null when the page fills them. The bounds are then only the visible part: the
     * page keeps its size and layout and is cut by the container, instead of being laid out again.
     */
    private int[] page;
    private boolean closed;
    /** Waiting to ask for the keyboard once the window has its focus back (showAppKeyboard). */
    private ViewTreeObserver.OnWindowFocusChangeListener keyboardOnWindowFocus;
    /** Bumped by cancelWaits(); a wait loop stops when its generation is old. */
    private int waitGen;
    /** The page alerts the app accepts by itself; tests replace it (no bank site is loaded in a test). */
    private PageDialogs notices = PageDialogs.BANKS;
    /** Login sessions, one WebView profile each; created on the first setScope. */
    private BankSessions sessions;
    /** Bumped when a login session opens or ends; work started in an earlier session stops. */
    private int sessionGen;

    private static final class Win {
        final WindowState state;
        final WebView view;
        /** The page showed an alert, confirm or prompt the app did not accept: nothing more runs here. */
        boolean pageDialog;
        /** A redirect of this window to a maintenance page was refused: the bank is down, nothing more runs here. */
        boolean maintenance;
        /**
         * Scripts running in this window whose answer has not come back. A dialog the app leaves to the
         * person blocks the page's script (a click or fill can raise one), so they are failed PAGE_DIALOG
         * at once instead of waiting until someone dismisses it.
         */
        final List<Once> running = new ArrayList<>();
        /** The page's dialog the app shows for the person (it owns it, so ending the window ends it too). */
        android.app.Dialog dialog;
        /** That dialog's answer to the page; answered once, by the person or by cancel when the window ends. */
        JsResult dialogResult;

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
                // While the app types a login, Back does nothing: the form stays as the app fills it.
                if (!gate.backNavigatesPage()) return;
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

    /** Instrumented tests only: their pages are local, so they name their own notices. */
    void setNoticesForTest(PageDialogs p) {
        notices = p;
    }

    /**
     * True (and `r` failed) when nothing more may run in the window: BANK_MAINTENANCE when a redirect
     * of it to a maintenance page was refused, PAGE_DIALOG when it showed a dialog the app did not accept.
     */
    private static boolean refusedHere(Win w, Result r) {
        if (w == null) return false;
        if (w.maintenance) {
            r.fail(Codes.BANK_MAINTENANCE);
            return true;
        }
        if (!w.pageDialog) return false;
        r.fail(Codes.PAGE_DIALOG);
        return true;
    }

    /**
     * A main-frame load of this window was refused: marks it when the URL is a maintenance page. Main thread.
     * Safe when posted late: window ids are never reused (seq only grows), so a window closed since is not
     * found, and the URL is checked against the scope open now.
     */
    private void refusedLoad(String windowId, String url) {
        if (!scope.isMaintenancePage(url)) return;
        Win w = find(windowId);
        if (w != null) w.maintenance = true;
    }

    // ---- scope and navigation -------------------------------------------------------

    /**
     * Opens a new login session for these origins (the host calls this right
     * before each login's first page). Before this returns, the previous
     * session's windows are destroyed, the clear of its cookies and web
     * storage is requested (it completes asynchronously, on a profile no
     * window uses), and the new session's profile, which did not exist
     * before, is created, so the first navigation can see nothing of an
     * earlier login. Fails, leaving no bank open, with ISOLATION_UNAVAILABLE
     * when this WebView has no profile support, or SESSION_FAILED when the
     * profile could not be created (a later login may succeed).
     */
    public void setScope(List<String> origins, Result r) {
        setScope(origins, Collections.<String>emptyList(), r);
    }

    /** As {@link #setScope(List, Result)}, with the bank's maintenance pages (see {@link OriginPolicy#of(List, List)}). */
    public void setScope(List<String> origins, List<String> maintenancePages, Result r) {
        final OriginPolicy next;
        try {
            next = OriginPolicy.of(origins, maintenancePages);
        } catch (IllegalArgumentException e) {
            r.fail(Codes.BAD_ARGUMENT);
            return;
        }
        endSessionWork();
        closeAllWindows();
        scope = OriginPolicy.NONE;
        // A new session starts unlocked: a lock left by the last login (its release lost) must not
        // keep the next page closed to the person.
        gate.setLoginLock(false);
        applyGate();
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            endSession();
            r.fail(Codes.ISOLATION_UNAVAILABLE);
            return;
        }
        try {
            if (sessions == null) sessions = new BankSessions(new ProfileSessionStore());
            sessions.begin();
        } catch (RuntimeException e) {
            endSession();
            r.fail(Codes.SESSION_FAILED);
            return;
        }
        scope = next;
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
            if (w == null) {
                // No session open, or WebView refused to put the window in its profile: end it, open nothing.
                endSession();
                scope = OriginPolicy.NONE;
                r.fail(Codes.SESSION_FAILED);
                return;
            }
            focus(w);
            w.view.loadUrl(url);
            r.ok(null);
            return;
        }
        final Win target = w;
        if (refusedHere(target, r)) return;
        if (target == null || !target.state.matchesNative(guard, target.view.getUrl(), scope)) {
            r.fail(Codes.PAGE_CHANGED);
            return;
        }
        if (!onScreen()) {
            r.fail(Codes.NOT_VISIBLE);
            return;
        }
        String token = target.state.docToken(guard.loadId);
        if (token == null) {
            if (guard.blockers.isEmpty()) {
                // A guard built without a read (only native tests do this; the engine always reads
                // first) and nothing to look for: no script at all.
                target.view.loadUrl(url);
                r.ok(null);
                return;
            }
            // Blockers can only be checked by script, on a page the engine has read; refuse rather than guess.
            r.fail(Codes.PAGE_CHANGED);
            return;
        }
        // On a page the engine read, the page itself starts the navigation (ScriptBuilder.navigate),
        // as a tap on a link would, with the page's Referer; PNB refused its link loaded with loadUrl.
        run(target, ScriptBuilder.navigate(guard.origin, token, url, guard.blockers, scope.origins()), new Result() {
            @Override
            public void ok(Map<String, Object> data) {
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
        snapshotAttempt(r, 0, sessionGen);
    }

    private void snapshotAttempt(Result r, int attempt, int gen) {
        if (gen != sessionGen) {
            // A new login session opened (or the session ended) since this read began: its window is gone.
            r.fail(Codes.NO_WINDOW);
            return;
        }
        final Win w = focused();
        if (w == null) {
            r.fail(Codes.NO_WINDOW);
            return;
        }
        if (refusedHere(w, r)) return;
        final String url = urlOf(w);
        final String loadId = w.state.loadId();
        final int navSeq = w.state.navSeq();
        if (w.state.pending()) {
            // A navigation is in flight: getUrl() may already name the next page while the old one is
            // scripted. Wait for it (about 3 s), then refuse rather than pair one page's URL with another's HTML.
            if (attempt < SNAPSHOT_TRIES) main.postDelayed(() -> snapshotAttempt(r, attempt + 1, gen), 150);
            else r.fail(Codes.PAGE_CHANGED);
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
                    if (attempt < SNAPSHOT_TRIES) {
                        main.postDelayed(() -> snapshotAttempt(r, attempt + 1, gen), 150);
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
            // A flag only: the refused URL never leaves native.
            if (w.maintenance) m.put("maintenance", true);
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
        // Never type while the person's touches or keys could reach the page: the host holds the
        // login lock around every fill (checked here, on the thread that gates touches).
        if (!gate.mayFill()) {
            r.fail(Codes.NOT_LOCKED);
            return;
        }
        Win w = focused();
        if (refusedHere(w, r)) return;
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
        run(w, script, r);
    }

    public void click(String selector, WindowState.Guard guard, Result r) {
        click(selector, guard, false, r);
    }

    /** As click; with {@code requireLock} (a login's submit) it is refused NOT_LOCKED unless the login lock is held. */
    public void click(String selector, WindowState.Guard guard, boolean requireLock, Result r) {
        if (!gate.mayClick(requireLock)) {
            r.fail(Codes.NOT_LOCKED);
            return;
        }
        Win w = focused();
        if (refusedHere(w, r)) return;
        if (w == null || !w.state.matches(guard, w.view.getUrl(), scope)) {
            r.fail(Codes.PAGE_CHANGED);
            return;
        }
        if (!onScreen()) {
            r.fail(Codes.NOT_VISIBLE);
            return;
        }
        run(w, ScriptBuilder.click(guard.origin, w.state.docToken(guard.loadId), selector, guard.blockers, scope.origins()), r);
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
                if (w != null && w.pageDialog) {
                    r.fail(Codes.PAGE_DIALOG);
                } else if (w == null || !w.state.pending()) {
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
        waitScript(origin -> ScriptBuilder.hasSelector(origin, selector), timeoutMs, r);
    }

    /**
     * Polls until the text field matching the selector holds at least minLength characters (the
     * person typing a CAPTCHA on the bank page). Same rules as waitSelector; the value never leaves the page.
     */
    public void waitFilled(String selector, int minLength, long timeoutMs, Result r) {
        waitScript(origin -> ScriptBuilder.hasValue(origin, selector, minLength), timeoutMs, r);
    }

    private interface ScriptFor {
        String build(String origin);
    }

    private void waitScript(ScriptFor script, long timeoutMs, Result r) {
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
            if (w != null && w.pageDialog) {
                // Checked before the load state: a dialog raised while the page loads ends the wait too.
                r.fail(Codes.PAGE_DIALOG);
                return;
            }
            String url = w == null ? null : urlOf(w);
            if (w == null || w.state.pending() || !scope.allows(url)) {
                retryOrTimeout(self[0], end, r);
                return;
            }
            run(w, script.build(OriginPolicy.originOf(url)), new Result() {
                @Override
                public void ok(Map<String, Object> data) {
                    if (Json.bool(data, "f")) r.ok(okData(true));
                    else retryOrTimeout(self[0], end, r);
                }

                @Override
                public void fail(String code) {
                    if (Codes.BAD_SELECTOR.equals(code) || Codes.PAGE_DIALOG.equals(code)) r.fail(code);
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
        if (refusedHere(w, r)) return;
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
        boolean clipped = Math.floor(ex) < 0 || Math.floor(ey) < 0
            || ex + Json.num(d, "w", 0) * scale > viewW + 1 || ey + Json.num(d, "h", 0) * scale > viewH + 1;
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
            // A crop of one colour holds no picture (the page drew nothing there): report it as
            // not copied, so the person reads the CAPTCHA on the page instead of a blank box. The
            // scan stops at the first row that shows two colours.
            ColourRange range = new ColourRange();
            int[] row = new int[cw];
            for (int ry = 0; ry < ch && range.isUniform(); ry++) {
                bmp.getPixels(row, 0, cw, 0, ry, cw, 1);
                range.add(row, cw);
            }
            if (range.isUniform()) {
                bmp.recycle();
                r.fail(Codes.CAPTURE_FAILED);
                return;
            }
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.PNG, 100, out);
            bmp.recycle();
            Map<String, Object> m = new HashMap<>();
            m.put("mime", "image/png");
            m.put("base64", Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP));
            m.put("width", cw);
            m.put("height", ch);
            // The element did not fit in the bank view; the crop holds only the part on screen.
            m.put("clipped", clipped);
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

    /**
     * The app's own page has just focused its in-app OTP or CAPTCHA box (the JS side calls this
     * only then, never for a prompt the bank page shows). A WebView opens no keyboard for a focus
     * that no tap made, and the bank page, drawn over the app, may hold the input focus: the app
     * WebView takes it (a bank field that had it loses it) and the keyboard opens on the app's
     * field. Touches nothing on the bank page itself and carries no value. The input method learns
     * of the new focus on a later frame, so the keyboard is asked for after it (posted), and, when
     * the window has no focus yet (back from the fingerprint prompt or the SMS consent sheet), once
     * the window has it again. takeFocus false (the app is back in view with its box still
     * focused): the app WebView does not take the focus, and the keyboard opens only if it still
     * has it, so a bank field the person had moved to keeps it.
     */
    public void showAppKeyboard(boolean takeFocus) {
        if (closed) return;
        if (!appWebView.hasFocus()) {
            if (!takeFocus) return;
            appWebView.requestFocus();
        }
        if (appWebView.hasWindowFocus()) {
            main.post(this::showSoftInputOnApp);
            return;
        }
        // One listener however many asks come before the window has its focus back.
        if (keyboardOnWindowFocus != null) return;
        keyboardOnWindowFocus = new ViewTreeObserver.OnWindowFocusChangeListener() {
            @Override
            public void onWindowFocusChanged(boolean hasFocus) {
                if (!hasFocus) return;
                // Removed inline: the tree keeps these listeners in a copy-on-write list.
                ViewTreeObserver vto = appWebView.getViewTreeObserver();
                if (vto.isAlive()) vto.removeOnWindowFocusChangeListener(this);
                if (keyboardOnWindowFocus == this) keyboardOnWindowFocus = null;
                main.post(BankWebViewController.this::showSoftInputOnApp);
            }
        };
        appWebView.getViewTreeObserver().addOnWindowFocusChangeListener(keyboardOnWindowFocus);
    }

    private void showSoftInputOnApp() {
        // The person may have tapped the bank page in the meantime: its field keeps the keyboard.
        if (closed || !appWebView.hasFocus()) return;
        InputMethodManager imm = (InputMethodManager) activity.getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) imm.showSoftInput(appWebView, 0);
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

    /**
     * Watch-only (false) or the person's to use (true). Script-driven fill and click are unaffected.
     * While the login lock is held the page stays closed to the person whatever this says.
     */
    public void setInteractive(boolean on) {
        gate.setPersonAllowed(on);
        applyGate();
    }

    /** Whether the person may use the page (the Refresh screen's choice; the login lock may still close it). */
    public boolean isInteractive() {
        return gate.personAllowed();
    }

    /**
     * Takes (true) or releases (false) the login lock. Taking it closes the page to the person at
     * once, on this thread: touches stop at the container (a touch in progress is cancelled), keys
     * and Back stop, and a bank field loses focus, which closes the keyboard. When a bank field had
     * focus, the result comes IME_SETTLE_MS later so the keyboard's last text lands first.
     */
    public void setLoginLock(boolean on, Result r) {
        boolean hadFocus = on && !gate.loginLocked() && container != null && container.findFocus() != null;
        gate.setLoginLock(on);
        applyGate();
        if (hadFocus) main.postDelayed(() -> r.ok(null), IME_SETTLE_MS);
        else r.ok(null);
    }

    public boolean isLoginLocked() {
        return gate.loginLocked();
    }

    /** Whether a touch on the bank page reaches it now. */
    public boolean touchesReachPage() {
        return gate.touchesReachPage();
    }

    private void applyGate() {
        if (container != null) container.setGate(gate.touchesReachPage(), gate.loginLocked());
    }

    /** Custom bounds in CSS px of the app WebView; null restores the default. */
    public void setBounds(int[] cssRect) {
        setBounds(cssRect, null);
    }

    /** Custom bounds (the visible part) and where the whole page lies inside them; see {@link #page}. */
    public void setBounds(int[] cssRect, int[] cssPage) {
        bounds = cssRect;
        page = cssRect == null ? null : cssPage;
        ensureContainer();
        applyBounds();
    }

    /** Closes every bank window, forgets the scope and ends the login session (clears its cookies and web storage). */
    public void close() {
        endSessionWork();
        closeAllWindows();
        scope = OriginPolicy.NONE;
        endSession();
        if (container != null) {
            appWebView.removeOnLayoutChangeListener(relayout);
            ViewGroup parent = (ViewGroup) container.getParent();
            if (parent != null) parent.removeView(container);
            container = null;
        }
        visible = false;
        back.setEnabled(false);
        bounds = null;
        page = null;
        gate.reset();
    }

    /** Called when the activity goes away: nothing may run after this. */
    public void dispose() {
        close();
        closed = true;
        back.remove();
        ViewTreeObserver.OnWindowFocusChangeListener l = keyboardOnWindowFocus;
        keyboardOnWindowFocus = null;
        if (l != null) {
            ViewTreeObserver vto = appWebView.getViewTreeObserver();
            if (vto.isAlive()) vto.removeOnWindowFocusChangeListener(l);
        }
        main.removeCallbacksAndMessages(null);
    }

    // ---- internals --------------------------------------------------------------------

    private void ensureContainer() {
        if (container != null) return;
        container = new TouchGateLayout(activity);
        container.setGate(gate.touchesReachPage(), gate.loginLocked());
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
        for (int i = 0; i < container.getChildCount(); i++) container.getChildAt(i).setLayoutParams(windowParams());
    }

    /** A bank window fills the container, or keeps the page's full size at its offset when the container is cut. */
    private FrameLayout.LayoutParams windowParams() {
        if (page == null) {
            return new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        }
        float density = activity.getResources().getDisplayMetrics().density;
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(
            Math.max(1, Math.round(page[2] * density)), Math.max(1, Math.round(page[3] * density)));
        lp.leftMargin = Math.round(page[0] * density);
        lp.topMargin = Math.round(page[1] * density);
        return lp;
    }

    /** The focused window, with a request that never produced a document expired first. */
    private Win focused() {
        Win w = focusedId == null ? null : find(focusedId);
        if (w != null) w.state.expireStale(System.currentTimeMillis(), w.view.getProgress() >= 100);
        return w;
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

    /** Delivers at most one answer: the script's, or PAGE_DIALOG when a dialog cut it off. */
    private static final class Once implements Result {
        private final Result r;
        private boolean done;

        Once(Result r) {
            this.r = r;
        }

        @Override
        public void ok(Map<String, Object> data) {
            if (done) return;
            done = true;
            r.ok(data);
        }

        @Override
        public void fail(String code) {
            if (done) return;
            done = true;
            r.fail(code);
        }
    }

    /**
     * Runs one ScriptBuilder script in the window. The script's own result
     * object is decoded; `{e: code}` fails with that code. The script string
     * is not kept after this call.
     */
    private void run(Win w, String script, Result result) {
        if (w.pageDialog) {
            result.fail(Codes.PAGE_DIALOG);
            return;
        }
        final Once r = new Once(result);
        w.running.add(r);
        w.view.evaluateJavascript(script, raw -> {
            w.running.remove(r);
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

    /** A new bank window in the open session's profile, or null when no session is open or the profile cannot be set. */
    private Win newWindow(String forcedId) {
        String profile = sessions == null ? null : sessions.current();
        if (profile == null) return null;
        String id = forcedId != null ? forcedId : "win-" + (seq + 1);
        WindowState state = new WindowState(id);
        WebView view = createWebView(state, profile);
        if (view == null) return null;
        if (forcedId == null) seq++;
        ensureContainer();
        Win w = new Win(state, view);
        wins.add(w);
        container.addView(view, windowParams());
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
        dismissPageDialog(w);
        if (container != null) container.removeView(w.view);
        w.view.stopLoading();
        w.view.destroy();
        if (events != null) events.onEvent("windowClosed", w.state.id);
    }

    /** The window is ending: its page dialog goes (never left over the next bank) and the page is answered Cancel. */
    private static void dismissPageDialog(Win w) {
        JsResult r = w.dialogResult;
        android.app.Dialog d = w.dialog;
        w.dialogResult = null;
        w.dialog = null;
        if (r != null) r.cancel();
        if (d != null) d.dismiss();
    }

    /** Stops every wait and snapshot retry of the session that is ending, so none touches the next one. */
    private void endSessionWork() {
        sessionGen++;
        waitGen++;
    }

    /** Ends the open login session, if any; its windows must already be destroyed. */
    private void endSession() {
        if (sessions == null) return;
        try {
            sessions.end();
        } catch (RuntimeException e) {
            // Clearing is best effort here; the profile is deleted at the next app start.
        }
    }

    /** The open session's profile name, or null (tests). */
    String sessionProfile() {
        return sessions == null ? null : sessions.current();
    }

    /** Session profiles in ProfileStore. Only called once MULTI_PROFILE is known to be supported. */
    private static final class ProfileSessionStore implements BankSessions.Store {
        @Override
        public List<String> names() {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) return Collections.emptyList();
            return ProfileStore.getInstance().getAllProfileNames();
        }

        /** Never clears or deletes the default profile or any profile this plugin did not create. */
        private static void requireSession(String name) {
            if (name == null || !name.startsWith(BankSessions.PREFIX)) throw new IllegalArgumentException("not a session profile");
        }

        @Override
        public void create(String name) {
            requireSession(name);
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) throw new IllegalStateException();
            Profile p = ProfileStore.getInstance().getOrCreateProfile(name);
            p.getCookieManager().setAcceptCookie(true);
        }

        @Override
        public void clear(String name) {
            requireSession(name);
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) return;
            Profile p = ProfileStore.getInstance().getProfile(name);
            if (p == null) return;
            CookieManager jar = p.getCookieManager();
            jar.removeAllCookies(removed -> jar.flush());
            p.getWebStorage().deleteAllData();
        }

        @Override
        public boolean delete(String name) {
            requireSession(name);
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) return false;
            try {
                // false means it does not exist, which is what we want.
                ProfileStore.getInstance().deleteProfile(name);
                return true;
            } catch (IllegalStateException e) {
                // Loaded in this process; deleted by the next run's first session.
                return false;
            }
        }
    }

    /** A bank WebView in the given session profile, or null (and nothing kept) when WebView refuses the profile. */
    @SuppressLint("SetJavaScriptEnabled")
    private WebView createWebView(WindowState state, String profile) {
        if (!debuggingLocked) {
            WebView.setWebContentsDebuggingEnabled(false);
            debuggingLocked = true;
        }
        // Accessibility actions on the page are refused while the login lock is held.
        WebView view = LockedAccessibility.webView(activity, gate::loginLocked);
        // The session's own profile, set before anything else touches this WebView.
        final CookieManager cookies;
        try {
            if (!WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) throw new IllegalStateException();
            WebViewCompat.setProfile(view, profile);
            cookies = WebViewCompat.getProfile(view).getCookieManager();
        } catch (RuntimeException e) {
            view.destroy();
            return null;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            view.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        }
        // The same settings as the debug probe (BankProbeActivity), so its rung-2 result carries over.
        // (The probe runs in the default profile; a profile changes storage, not these settings.)
        WebSettings s = view.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        // White under the page, as a browser shows it. Until the bank's first document draws (PNB's
        // login page can take a minute or more), a WebView shows the app theme's background, which
        // is black when the phone is in dark mode.
        view.setBackgroundColor(Color.WHITE);
        // The bank's pages as the bank styles them: never darkened by Android, also when the app and
        // the phone are dark (the default for apps targeting Android 13+; set so it cannot drift).
        neverDarken(s);
        // User agent left at the WebView default.
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(view, true);
        // Downloads are never started; the request that turned into one no longer counts as loading.
        view.setDownloadListener((u, ua, cd, mime, len) -> {
            state.navigationEnded();
            emit("downloadBlocked", state.id);
        });
        view.setWebViewClient(new Client(state));
        view.setWebChromeClient(new Chrome());
        return view;
    }

    /** No algorithmic (or, on an older WebView, forced) darkening of the bank's page. */
    @SuppressWarnings("deprecation")
    private static void neverDarken(WebSettings s) {
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(s, false);
        } else if (WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK)) {
            WebSettingsCompat.setForceDark(s, WebSettingsCompat.FORCE_DARK_OFF);
        }
    }

    /** 204: the navigation is dropped and the current page stays, without contacting the other site. */
    private static WebResourceResponse refused() {
        return new WebResourceResponse("text/plain", "utf-8", 204, "No Content",
            Collections.<String, String>emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    private void emit(String name, String id) {
        if (events != null) events.onEvent(name, id);
    }

    private void emit(String name, String id, Map<String, Object> facts) {
        if (events != null) events.onEvent(name, id, facts);
    }

    /** A refused main-frame load: marks a maintenance redirect and tells the app whether it was one. */
    private void blocked(String windowId, String url) {
        refusedLoad(windowId, url);
        emit("navigationBlocked", windowId, DiagFacts.blocked(scope.isMaintenancePage(url)));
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
            blocked(state.id, url);
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            // WebView background thread: only the volatile scope and the synchronized state are touched.
            if (request.isForMainFrame()) {
                String url = request.getUrl().toString();
                if (!OriginPolicy.isBlank(url)) {
                    if (!scope.allows(url)) {
                        main.post(() -> blocked(state.id, url));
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
                blocked(state.id, url);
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
            if (!request.isForMainFrame()) return;
            state.navigationEnded();
            // Only the ERROR_* constant crosses; the description (which can name the URL) never does.
            emit("netError", state.id, DiagFacts.netError(error == null ? 0 : error.getErrorCode()));
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // Keep the app alive: drop the window whose renderer died, and say so for the refresh log.
            emit("rendererGone", state.id, DiagFacts.rendererGone());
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

        /** A known notice from the page's own bank is accepted (it asks nothing); see the class comment. */
        @Override
        public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
            Win w = winOf(view);
            if (w == null || scope.isEmpty()) return false;
            if (scope.allows(url) && notices.isKnownNotice(OriginPolicy.originOf(url), message)) {
                result.confirm();
                emit("noticeAccepted", w.state.id);
                return true;
            }
            return leaveToPerson(w, url, message, null, result, false, false);
        }

        /** A question from the page is never answered by the app. */
        @Override
        public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
            Win w = winOf(view);
            return w != null && !scope.isEmpty() ? leaveToPerson(w, url, message, null, result, true, false) : false;
        }

        @Override
        public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, JsPromptResult result) {
            Win w = winOf(view);
            return w != null && !scope.isEmpty() ? leaveToPerson(w, url, message, defaultValue, result, true, true) : false;
        }

        /**
         * Shows the page's dialog for the person, as Android's own would, and marks the window: it
         * takes no further reads or actions. The app owns the dialog, so ending the window or the
         * session dismisses it (answered Cancel) instead of leaving it over the app.
         */
        private boolean leaveToPerson(Win w, String url, String message, String defaultValue, JsResult result, boolean question, boolean prompt) {
            if (!w.pageDialog) {
                w.pageDialog = true;
                emit("pageDialog", w.state.id);
            }
            // A script the app started here (the click or fill that raised the dialog) is blocked until
            // the person dismisses it: answer it now. Its own late answer is then dropped.
            for (Once r : new ArrayList<>(w.running)) r.fail(Codes.PAGE_DIALOG);
            w.running.clear();
            if (w.dialogResult != null) {
                // One dialog at a time per window; a second one is refused for the page.
                result.cancel();
                return true;
            }
            if (activity.isFinishing() || activity.isDestroyed()) {
                // No window to show it in (the activity is going away): the page is answered Cancel.
                result.cancel();
                return true;
            }
            String origin = OriginPolicy.originOf(url);
            android.app.AlertDialog.Builder b = new android.app.AlertDialog.Builder(activity)
                .setTitle(origin == null ? "This page says:" : "The page at \"" + origin + "\" says:")
                .setMessage(message == null ? "" : message);
            // WebView may pass a JsPromptResult for an alert too: only a prompt() gets a text field.
            final android.widget.EditText input = prompt ? new android.widget.EditText(activity) : null;
            if (input != null) {
                input.setSingleLine(true);
                if (defaultValue != null) input.setText(defaultValue);
                b.setView(input);
            }
            b.setPositiveButton(android.R.string.ok, (d, which) -> answer(w, true, input));
            if (question) b.setNegativeButton(android.R.string.cancel, (d, which) -> answer(w, false, null));
            b.setOnCancelListener(d -> answer(w, false, null));
            w.dialogResult = result;
            android.app.AlertDialog dialog = b.create();
            // A dialog is a window of its own: it takes the app lock's FLAG_SECURE from the activity.
            SecureWindow.copyTo(activity, dialog);
            dialog.show();
            w.dialog = dialog;
            return true;
        }

        private void answer(Win w, boolean ok, android.widget.EditText input) {
            JsResult r = w.dialogResult;
            w.dialogResult = null;
            w.dialog = null;
            if (r == null) return;
            if (!ok) r.cancel();
            else if (input != null) ((JsPromptResult) r).confirm(input.getText().toString());
            else r.confirm();
        }

        private Win winOf(WebView view) {
            for (Win w : wins) if (w.view == view) return w;
            return null;
        }

        @Override
        public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
            if (wins.size() >= MAX_WINDOWS || scope.isEmpty()) return false;
            Win child = newWindow(null);
            if (child == null) return false;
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
