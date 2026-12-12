package com.itsluminous.bankroll.diagnostics;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.webkit.WebViewCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The refresh log's two native needs (share-failed-run-logs DESIGN.md section 4):
 * - info(): the app's version name and build, Android's version and API level, and the WebView
 *   package's version. Numbers only (ShareText.version); no model, user agent or other free text.
 * - shareText({text, title}): Android's share sheet (ACTION_SEND, text/plain, a chooser) with the
 *   exact text the preview showed. Nothing is sent anywhere unless the person picks an app there.
 * Bridge logging is off (capacitor.config.ts), so the shared text never reaches logcat.
 */
@CapacitorPlugin(name = "Diagnostics")
public class DiagnosticsPlugin extends Plugin {

    static final String CLOSED = "CLOSED";
    static final String NO_SHARE_APP = "NO_SHARE_APP";
    static final String SHARE_FAILED = "SHARE_FAILED";

    @PluginMethod
    public void info(PluginCall call) {
        Activity a = getActivity();
        if (a == null) {
            call.reject(CLOSED, CLOSED);
            return;
        }
        JSObject o = new JSObject();
        try {
            PackageInfo p = a.getPackageManager().getPackageInfo(a.getPackageName(), 0);
            String v = ShareText.version(p.versionName);
            if (v != null) o.put("version", v);
            o.put("build", Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? (long) p.getLongVersionCode() : (long) versionCodeLegacy(p));
        } catch (PackageManager.NameNotFoundException e) {
            // Left out: the log then says the version is not known.
        }
        String android = ShareText.version(Build.VERSION.RELEASE);
        if (android != null) o.put("android", android);
        o.put("sdk", Build.VERSION.SDK_INT);
        PackageInfo web = WebViewCompat.getCurrentWebViewPackage(a);
        String wv = web == null ? null : ShareText.version(web.versionName);
        if (wv != null) o.put("webview", wv);
        call.resolve(o);
    }

    @SuppressWarnings("deprecation")
    private static int versionCodeLegacy(PackageInfo p) {
        return p.versionCode;
    }

    @PluginMethod
    public void shareText(PluginCall call) {
        ShareText.Spec spec = ShareText.spec(call.getString("text"), call.getString("title"));
        if (spec == null) {
            call.reject(ShareText.BAD_ARGUMENT, ShareText.BAD_ARGUMENT);
            return;
        }
        Activity a = getActivity();
        if (a == null) {
            call.reject(CLOSED, CLOSED);
            return;
        }
        a.runOnUiThread(() -> {
            try {
                Intent send = new Intent(spec.action);
                send.setType(spec.type);
                send.putExtra(Intent.EXTRA_TEXT, spec.text);
                send.putExtra(Intent.EXTRA_SUBJECT, spec.subject);
                a.startActivity(Intent.createChooser(send, spec.chooserTitle));
                call.resolve();
            } catch (ActivityNotFoundException e) {
                call.reject(NO_SHARE_APP, NO_SHARE_APP);
            } catch (RuntimeException e) {
                // A Binder or system failure: the call still settles, with a fixed code and no text.
                call.reject(SHARE_FAILED, SHARE_FAILED);
            }
        });
    }
}
