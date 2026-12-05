package app.bankrolltracker.probe;

import android.annotation.SuppressLint;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.TextView;

import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;

import java.util.ArrayList;
import java.util.List;

import app.bankrolltracker.R;

/**
 * DEBUG BUILDS ONLY (src/debug). Test ladder rung 2: a plain WebView where
 * kupraki opens the bank's public login page and types the login by hand.
 *
 * The WebView is configured the way the later BankWebView plugin will be, and
 * the app does nothing to the page: no JavaScript interface, no
 * evaluateJavascript, no injected script, no javascript: URLs, no autofill,
 * default user agent. The launching intent (extras, data, action) is never
 * read; the only URL ever loaded is what is typed in the field.
 *
 * Runs in its own process (android:process=":probe") with its own WebView
 * data directory (API 28+; on older Android it refuses to start), so its
 * cookies and storage are separate from the app's WebView and the
 * process-wide debugging switch below cannot be turned back on by
 * Capacitor's bridge.
 */
public class BankProbeActivity extends ComponentActivity {

    private final List<WebView> windows = new ArrayList<>();
    private FrameLayout container;
    private EditText urlField;
    private TextView status;
    private Button closeWindowButton;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Do not restore an earlier page: every session starts from the field.
        super.onCreate(null);

        // Back (button, key and gesture, including predictive back): WebView
        // history first, then the top child window, then leave the screen.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (!windows.isEmpty() && (topWindow().canGoBack() || windows.size() > 1)) {
                    handleBack();
                } else {
                    finish();
                }
            }
        });

        // Below API 28 a second process cannot have its own WebView data
        // directory, so the probe would share cookies and storage with the
        // main app's WebView. Refuse rather than mix them.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
            TextView notice = new TextView(this);
            notice.setPadding(32, 32, 32, 32);
            notice.setText(R.string.probe_needs_android_9);
            setContentView(notice);
            return;
        }
        // Must run before any WebView exists in this process.
        try {
            WebView.setDataDirectorySuffix("bankprobe");
        } catch (IllegalStateException ignored) {
            // Already set or a WebView already exists in this process.
        }
        setContentView(R.layout.activity_bank_probe);

        View root = findViewById(R.id.probe_root);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            root.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
            getWindow().getDecorView()
                .setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        }

        container = findViewById(R.id.probe_webviews);
        urlField = findViewById(R.id.probe_url);
        status = findViewById(R.id.probe_status);
        closeWindowButton = findViewById(R.id.probe_close_window);
        urlField.setText(ProbeUrls.DEFAULT_URL);

        WebView.setWebContentsDebuggingEnabled(false);
        CookieManager.getInstance().setAcceptCookie(true);

        WebView main = createWebView();
        windows.add(main);
        container.addView(main);
        updateWindowControls();

        findViewById(R.id.probe_open).setOnClickListener(v -> openTypedUrl());
        findViewById(R.id.probe_back).setOnClickListener(v -> handleBack());
        closeWindowButton.setOnClickListener(v -> closeTopWindow());
    }

    @Override
    protected void onNewIntent(android.content.Intent intent) {
        // Deliberately ignored: the probe never acts on intent extras or data.
        super.onNewIntent(intent);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private WebView createWebView() {
        WebView webView = new WebView(this);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        }

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setSupportMultipleWindows(true);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        // No form autocomplete on API 24-25 (importantForAutofill covers 26+).
        disableSavedFormData(s);
        // User agent left at the WebView default (no setUserAgentString).

        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String scheme = request.getUrl().getScheme();
                if (ProbeUrls.isWebScheme(scheme)) {
                    return false; // http(s): stay in this WebView
                }
                showStatus("Blocked a non-web link (" + scheme + ":)");
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (view == topWindow()) showStatus(url);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog,
                                          boolean isUserGesture, Message resultMsg) {
                WebView child = createWebView();
                windows.add(child);
                container.addView(child);
                updateWindowControls();
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                transport.setWebView(child);
                resultMsg.sendToTarget();
                showStatus("New window opened (" + (windows.size() - 1) + " open)");
                return true;
            }

            @Override
            public void onCloseWindow(WebView window) {
                closeWindow(window);
            }
        });
        return webView;
    }

    @SuppressWarnings("deprecation")
    private static void disableSavedFormData(WebSettings s) {
        s.setSaveFormData(false);
    }

    private void openTypedUrl() {
        String url = ProbeUrls.toLoadableUrl(urlField.getText().toString());
        if (url == null) {
            showStatus("Enter a full http:// or https:// address");
            return;
        }
        // Opening always loads into the first window; close any child windows.
        while (windows.size() > 1) closeTopWindow();
        windows.get(0).loadUrl(url);
        showStatus("Opening " + url);
    }

    /** Go back in the top window's history, or close the top child window. */
    private void handleBack() {
        if (windows.isEmpty()) return;
        WebView top = topWindow();
        if (top.canGoBack()) {
            top.goBack();
        } else if (windows.size() > 1) {
            closeTopWindow();
        }
    }

    private WebView topWindow() {
        return windows.get(windows.size() - 1);
    }

    private void closeTopWindow() {
        if (windows.size() > 1) closeWindow(topWindow());
    }

    private void closeWindow(WebView window) {
        int index = windows.indexOf(window);
        if (index <= 0) return; // never close the first window
        windows.remove(index);
        container.removeView(window);
        window.destroy();
        updateWindowControls();
        showStatus("Window closed");
    }

    private void updateWindowControls() {
        closeWindowButton.setEnabled(windows.size() > 1);
    }

    private void showStatus(String text) {
        status.setText(text);
    }

    @Override
    protected void onDestroy() {
        for (WebView w : windows) {
            container.removeView(w);
            w.destroy();
        }
        windows.clear();
        super.onDestroy();
    }
}
