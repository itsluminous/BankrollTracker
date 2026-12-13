package com.itsluminous.bankroll.bankwebview;

import android.app.Activity;
import android.content.Intent;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * The bank WebView as a Capacitor plugin. This class only converts bridge
 * arguments and results; BankWebViewController holds the behaviour.
 *
 * Every rejection message is a fixed code ({@link Codes}). The value passed
 * to fill is removed from the call's data as soon as it is read. Bridge
 * logging is turned off in capacitor.config.ts, so neither call arguments
 * (credentials, codes) nor results (page HTML) reach logcat.
 */
@CapacitorPlugin(name = "BankWebView")
public class BankWebViewPlugin extends Plugin {

    private BankWebViewController controller;
    private SmsConsent sms;

    @Override
    public void load() {
        // A second bridge in the same process re-enables debugging from its config; keep it off.
        BankWebViewController.reapplyDebuggingLock();
        controller = new BankWebViewController(getActivity(), getBridge().getWebView(),
            new BankWebViewController.Events() {
                @Override
                public void onEvent(String name, String windowId) {
                    onEvent(name, windowId, null);
                }

                @Override
                public void onEvent(String name, String windowId, Map<String, Object> facts) {
                    // The facts are DiagFacts' booleans and ERROR_* ints; nothing else is put here.
                    JSObject o = facts == null ? new JSObject() : toJs(facts);
                    o.put("windowId", windowId);
                    notifyListeners(name, o);
                }
            }, null);
        sms = new SmsConsent(getActivity());
    }

    @Override
    protected void handleOnDestroy() {
        if (sms != null) sms.stop();
        if (controller != null) controller.dispose();
    }

    private void onMain(PluginCall call, Runnable r) {
        Activity a = getActivity();
        if (a == null || controller == null) {
            call.reject(Codes.CLOSED, Codes.CLOSED);
            return;
        }
        a.runOnUiThread(r);
    }

    private static BankWebViewController.Result reply(PluginCall call) {
        return new BankWebViewController.Result() {
            @Override
            public void ok(Map<String, Object> data) {
                call.resolve(data == null ? new JSObject() : toJs(data));
            }

            @Override
            public void fail(String code) {
                call.reject(code, code);
            }
        };
    }

    // ---- methods --------------------------------------------------------------------

    @PluginMethod
    public void setScope(PluginCall call) {
        final List<String> origins;
        final List<String> maintenancePages;
        try {
            origins = strings(call.getArray("origins"));
            // Optional: a bank with no maintenance pages sends none.
            maintenancePages = call.getData().has("maintenancePages") ? strings(call.getArray("maintenancePages")) : new ArrayList<String>();
        } catch (Args.BadArgument e) {
            call.reject(Codes.BAD_ARGUMENT, Codes.BAD_ARGUMENT);
            return;
        }
        onMain(call, () -> controller.setScope(origins, maintenancePages, reply(call)));
    }

    @PluginMethod
    public void navigate(PluginCall call) {
        final String url = call.getString("url");
        final WindowState.Guard guard;
        try {
            guard = guard(call.getObject("guard"));
        } catch (Args.BadArgument e) {
            call.reject(Codes.BAD_ARGUMENT, Codes.BAD_ARGUMENT);
            return;
        }
        if (url == null) {
            call.reject(Codes.BAD_ARGUMENT, Codes.BAD_ARGUMENT);
            return;
        }
        onMain(call, () -> controller.navigate(url, guard, reply(call)));
    }

    @PluginMethod
    public void snapshot(PluginCall call) {
        onMain(call, () -> controller.snapshot(reply(call)));
    }

    @PluginMethod
    public void fill(PluginCall call) {
        String raw = call.getString("value");
        // Drop the credential from the call's data at once; only `value` below holds it.
        call.getData().remove("value");
        final String selector;
        final WindowState.Guard guard;
        final String value;
        try {
            selector = Args.selector(call.getString("selector"));
            guard = guard(call.getObject("guard"));
            value = Args.value(raw);
        } catch (Args.BadArgument e) {
            call.reject(Codes.BAD_ARGUMENT, Codes.BAD_ARGUMENT);
            return;
        }
        if (guard == null) {
            call.reject(Codes.BAD_ARGUMENT, Codes.BAD_ARGUMENT);
            return;
        }
        onMain(call, () -> controller.fill(selector, value, guard, reply(call)));
    }

    @PluginMethod
    public void click(PluginCall call) {
        final String selector;
        final WindowState.Guard guard;
        try {
            selector = Args.selector(call.getString("selector"));
            guard = guard(call.getObject("guard"));
        } catch (Args.BadArgument e) {
            call.reject(Codes.BAD_ARGUMENT, Codes.BAD_ARGUMENT);
            return;
        }
        if (guard == null) {
            call.reject(Codes.BAD_ARGUMENT, Codes.BAD_ARGUMENT);
            return;
        }
        // A login's submit: refused NOT_LOCKED unless the login lock is held (the host sets it inside the lock).
        final boolean requireLock = Boolean.TRUE.equals(call.getBoolean("requireLock", false));
        onMain(call, () -> controller.click(selector, guard, requireLock, reply(call)));
    }

    @PluginMethod
    public void waitIdle(PluginCall call) {
        final long timeout = timeout(call);
        onMain(call, () -> controller.waitIdle(timeout, reply(call)));
    }

    @PluginMethod
    public void waitSelector(PluginCall call) {
        final String selector;
        try {
            selector = Args.selector(call.getString("selector"));
        } catch (Args.BadArgument e) {
            call.reject(Codes.BAD_ARGUMENT, Codes.BAD_ARGUMENT);
            return;
        }
        final long timeout = timeout(call);
        onMain(call, () -> controller.waitSelector(selector, timeout, reply(call)));
    }

    @PluginMethod
    public void waitFilled(PluginCall call) {
        final String selector;
        final int minLength;
        try {
            selector = Args.selector(call.getString("selector"));
            minLength = Args.minLength(call.getInt("minLength"));
        } catch (Args.BadArgument e) {
            call.reject(Codes.BAD_ARGUMENT, Codes.BAD_ARGUMENT);
            return;
        }
        final long timeout = timeout(call);
        onMain(call, () -> controller.waitFilled(selector, minLength, timeout, reply(call)));
    }

    @PluginMethod
    public void cancelWaits(PluginCall call) {
        onMain(call, () -> {
            controller.cancelWaits();
            call.resolve();
        });
    }

    @PluginMethod
    public void captureRect(PluginCall call) {
        final String selector;
        try {
            selector = Args.selector(call.getString("selector"));
        } catch (Args.BadArgument e) {
            call.reject(Codes.BAD_ARGUMENT, Codes.BAD_ARGUMENT);
            return;
        }
        onMain(call, () -> controller.captureRect(selector, reply(call)));
    }

    @PluginMethod
    public void windows(PluginCall call) {
        onMain(call, () -> controller.windows(reply(call)));
    }

    @PluginMethod
    public void focusWindow(PluginCall call) {
        final String id = call.getString("windowId");
        onMain(call, () -> controller.focusWindow(id, reply(call)));
    }

    @PluginMethod
    public void closeWindow(PluginCall call) {
        final String id = call.getString("windowId");
        onMain(call, () -> controller.closeWindow(id, reply(call)));
    }

    @PluginMethod
    public void setVisible(PluginCall call) {
        final boolean visible = Boolean.TRUE.equals(call.getBoolean("visible", false));
        onMain(call, () -> {
            controller.setVisible(visible);
            call.resolve();
        });
    }

    /**
     * Opens the keyboard on the app's own focused field (its in-app OTP or CAPTCHA box). Carries no
     * value. takeFocus (default true) false: only if the app WebView still has the input focus.
     */
    @PluginMethod
    public void showAppKeyboard(PluginCall call) {
        final boolean takeFocus = call.getBoolean("takeFocus", true);
        onMain(call, () -> {
            controller.showAppKeyboard(takeFocus);
            call.resolve();
        });
    }

    @PluginMethod
    public void setInteractive(PluginCall call) {
        final Boolean on = call.getBoolean("interactive");
        if (on == null) {
            call.reject(Codes.BAD_ARGUMENT, Codes.BAD_ARGUMENT);
            return;
        }
        onMain(call, () -> {
            controller.setInteractive(on);
            call.resolve();
        });
    }

    /** The login lock: while held, nothing the person does reaches the bank page, and only then may the app type. */
    @PluginMethod
    public void setLoginLock(PluginCall call) {
        final Boolean on = call.getBoolean("locked");
        if (on == null) {
            call.reject(Codes.BAD_ARGUMENT, Codes.BAD_ARGUMENT);
            return;
        }
        onMain(call, () -> controller.setLoginLock(on, reply(call)));
    }

    @PluginMethod
    public void setBounds(PluginCall call) {
        final int[] rect;
        final int[] page;
        if (Boolean.TRUE.equals(call.getBoolean("reset", false))) {
            rect = null;
            page = null;
        } else {
            try {
                rect = Args.rect(num(call, "x"), num(call, "y"), num(call, "width"), num(call, "height"));
                JSObject p = call.getObject("page");
                page = p == null ? null : Args.page(num(p, "offsetX"), num(p, "offsetY"), num(p, "width"), num(p, "height"));
            } catch (Args.BadArgument e) {
                call.reject(Codes.BAD_ARGUMENT, Codes.BAD_ARGUMENT);
                return;
            }
        }
        onMain(call, () -> {
            controller.setBounds(rect, page);
            call.resolve();
        });
    }

    /** Whether automation may act now: the bank page is shown and big enough to watch. Carries no value. */
    @PluginMethod
    public void onScreen(PluginCall call) {
        onMain(call, () -> {
            JSObject o = new JSObject();
            o.put("onScreen", controller.onScreen());
            call.resolve(o);
        });
    }

    @PluginMethod
    public void viewInfo(PluginCall call) {
        onMain(call, () -> controller.viewInfo(reply(call)));
    }

    @PluginMethod
    public void close(PluginCall call) {
        onMain(call, () -> {
            if (sms != null) sms.stop();
            controller.close();
            call.resolve();
        });
    }

    // ---- SMS User Consent --------------------------------------------------------

    private PluginCall smsCall;

    @PluginMethod
    public void startSmsConsent(PluginCall call) {
        onMain(call, () -> {
            if (smsCall != null || sms.isListening()) {
                call.reject(Codes.BUSY, Codes.BUSY);
                return;
            }
            smsCall = call;
            sms.start(new SmsConsent.Listener() {
                @Override
                public void onConsentIntent(Intent consent) {
                    PluginCall c = smsCall;
                    if (c == null) return;
                    smsCall = null;
                    startActivityForResult(c, consent, "onConsentResult");
                }

                @Override
                public void onFailure(String code) {
                    PluginCall c = smsCall;
                    smsCall = null;
                    if (c != null) c.reject(code, code);
                }
            });
        });
    }

    @ActivityCallback
    private void onConsentResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK) {
            call.reject(Codes.SMS_DECLINED, Codes.SMS_DECLINED);
            return;
        }
        String code = SmsConsent.codeFromResult(result.getData());
        if (code == null) {
            call.reject(Codes.SMS_NO_CODE, Codes.SMS_NO_CODE);
            return;
        }
        JSObject o = new JSObject();
        o.put("code", code);
        call.resolve(o);
    }

    @PluginMethod
    public void cancelSmsConsent(PluginCall call) {
        onMain(call, () -> {
            sms.stop();
            PluginCall c = smsCall;
            smsCall = null;
            if (c != null) c.reject(Codes.SMS_CANCELLED, Codes.SMS_CANCELLED);
            call.resolve();
        });
    }

    // ---- conversion -----------------------------------------------------------------

    private static long timeout(PluginCall call) {
        Double t = call.getDouble("timeoutMs");
        return t == null || t.isNaN() ? 0 : Args.timeout(t.longValue());
    }

    private static double num(PluginCall call, String key) throws Args.BadArgument {
        Double d = call.getDouble(key);
        if (d == null) throw new Args.BadArgument();
        return d;
    }

    private static double num(JSObject o, String key) throws Args.BadArgument {
        Object v = o.opt(key);
        if (!(v instanceof Number)) throw new Args.BadArgument();
        return ((Number) v).doubleValue();
    }

    private static List<String> strings(JSArray a) throws Args.BadArgument {
        List<String> out = new ArrayList<>();
        if (a == null) throw new Args.BadArgument();
        for (int i = 0; i < a.length(); i++) {
            Object o = a.opt(i);
            if (!(o instanceof String)) throw new Args.BadArgument();
            out.add((String) o);
        }
        return out;
    }

    private static WindowState.Guard guard(JSObject g) throws Args.BadArgument {
        if (g == null) return null;
        String origin = g.getString("origin");
        String loadId = g.getString("loadId");
        Integer navSeq = g.getInteger("navSeq");
        JSONArray b = g.optJSONArray("blockers");
        if (origin == null || loadId == null || navSeq == null) throw new Args.BadArgument();
        List<String> blockers = new ArrayList<>();
        if (b != null) {
            for (int i = 0; i < b.length(); i++) {
                Object o = b.opt(i);
                if (!(o instanceof String)) throw new Args.BadArgument();
                blockers.add((String) o);
            }
        }
        return new WindowState.Guard(origin, loadId, navSeq, Args.blockers(blockers));
    }

    static JSObject toJs(Map<String, Object> m) {
        JSObject o = new JSObject();
        for (Map.Entry<String, Object> e : m.entrySet()) o.put(e.getKey(), toJsValue(e.getValue()));
        return o;
    }

    @SuppressWarnings("unchecked")
    private static Object toJsValue(Object v) {
        if (v instanceof Map) return toJs((Map<String, Object>) v);
        if (v instanceof List) {
            JSArray a = new JSArray();
            for (Object x : (List<Object>) v) a.put(toJsValue(x));
            return a;
        }
        return v;
    }
}
