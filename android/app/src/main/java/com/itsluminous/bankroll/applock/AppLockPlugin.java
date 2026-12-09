package com.itsluminous.bankroll.applock;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.os.Build;

import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;
import androidx.lifecycle.Lifecycle;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * The app lock's native side. It keeps no secret and no lock state; the page owns both.
 *
 * isAvailable(): {available: true} when the phone has a screen lock the prompt can use, else
 *   {available: false, reason: "NO_SCREEN_LOCK" | "UNSUPPORTED"}.
 * authenticate({title, subtitle}): resolves {ok: true} only from onAuthenticationSucceeded. Every
 *   other ending rejects: CANCELLED, LOCKOUT, NO_SCREEN_LOCK or ERROR (fails closed).
 * setSecureWindow({enabled}): sets or clears FLAG_SECURE on the app's window now and stores the
 *   choice for the next launch (SecureWindow).
 */
@CapacitorPlugin(name = "AppLock")
public class AppLockPlugin extends Plugin {

    /**
     * The open prompt and its call. A second authenticate() is refused, never answered from the
     * first, and the first is cancelled: the page has given up on it (it may never have shown),
     * so the next Unlock tap gets a working prompt instead of an endless refusal.
     */
    private BiometricPrompt openPrompt;
    private Settle openSettle;

    @PluginMethod
    public void isAvailable(PluginCall call) {
        Context c = getContext();
        JSObject out = new JSObject();
        if (c == null) {
            out.put("available", false);
            out.put("reason", AppLockCodes.UNSUPPORTED);
        } else if (!deviceSecure(c)) {
            out.put("available", false);
            out.put("reason", AppLockCodes.NO_SCREEN_LOCK);
        } else if (BiometricManager.from(c).canAuthenticate(AppLockCodes.authenticators(Build.VERSION.SDK_INT))
            != BiometricManager.BIOMETRIC_SUCCESS) {
            out.put("available", false);
            out.put("reason", AppLockCodes.UNSUPPORTED);
        } else {
            out.put("available", true);
        }
        call.resolve(out);
    }

    @PluginMethod
    public void authenticate(PluginCall call) {
        String title = call.getString("title");
        String subtitle = call.getString("subtitle");
        if (title == null || title.trim().isEmpty()) {
            call.reject(AppLockCodes.BAD_ARGUMENT, AppLockCodes.BAD_ARGUMENT);
            return;
        }
        Activity a = getActivity();
        if (!(a instanceof FragmentActivity) || a.isFinishing() || a.isDestroyed()) {
            call.reject(AppLockCodes.ERROR, AppLockCodes.ERROR);
            return;
        }
        FragmentActivity activity = (FragmentActivity) a;
        activity.runOnUiThread(() -> {
            if (openSettle != null) {
                Settle stale = openSettle;
                BiometricPrompt prompt = openPrompt;
                stale.reject(AppLockCodes.ERROR);
                try {
                    if (prompt != null) prompt.cancelAuthentication();
                } catch (RuntimeException ignored) {
                    // Already gone: nothing to cancel.
                }
                call.reject(AppLockCodes.ERROR, AppLockCodes.ERROR);
                return;
            }
            // The library shows nothing, and never calls back, once the fragment state is saved
            // (the app is going to the background): refuse now instead of leaving the call open.
            if (!activity.getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED)
                || activity.getSupportFragmentManager().isStateSaved()) {
                call.reject(AppLockCodes.ERROR, AppLockCodes.ERROR);
                return;
            }
            if (!deviceSecure(activity)) {
                call.reject(AppLockCodes.NO_SCREEN_LOCK, AppLockCodes.NO_SCREEN_LOCK);
                return;
            }
            Settle settle = new Settle(call);
            try {
                BiometricPrompt.PromptInfo.Builder info = new BiometricPrompt.PromptInfo.Builder()
                    .setTitle(title)
                    .setAllowedAuthenticators(AppLockCodes.authenticators(Build.VERSION.SDK_INT))
                    .setConfirmationRequired(false);
                if (subtitle != null && !subtitle.trim().isEmpty()) info.setSubtitle(subtitle);
                BiometricPrompt prompt = new BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), settle);
                openPrompt = prompt;
                openSettle = settle;
                prompt.authenticate(info.build());
            } catch (RuntimeException e) {
                // A bad prompt configuration or a fragment state the library refuses: never an unlock.
                settle.reject(AppLockCodes.ERROR);
            }
        });
    }

    @PluginMethod
    public void setSecureWindow(PluginCall call) {
        Boolean enabled = call.getBoolean("enabled");
        if (enabled == null) {
            call.reject(AppLockCodes.BAD_ARGUMENT, AppLockCodes.BAD_ARGUMENT);
            return;
        }
        Activity a = getActivity();
        if (a == null) {
            call.reject(AppLockCodes.ERROR, AppLockCodes.ERROR);
            return;
        }
        a.runOnUiThread(() -> {
            SecureWindow.apply(a.getWindow(), enabled);
            if (!SecureWindow.store(a, enabled)) {
                call.reject(AppLockCodes.ERROR, AppLockCodes.ERROR);
                return;
            }
            call.resolve();
        });
    }

    private static boolean deviceSecure(Context c) {
        KeyguardManager k = (KeyguardManager) c.getSystemService(Context.KEYGUARD_SERVICE);
        return k != null && k.isDeviceSecure();
    }

    /** Answers the call once: resolve only on success, reject on everything else. */
    private final class Settle extends BiometricPrompt.AuthenticationCallback {
        private final PluginCall call;
        private boolean done;

        Settle(PluginCall call) {
            this.call = call;
        }

        /** This call is over: it is no longer the open one. */
        private void finish() {
            done = true;
            if (openSettle == this) {
                openSettle = null;
                openPrompt = null;
            }
        }

        void reject(String code) {
            if (done) return;
            finish();
            call.reject(code, code);
        }

        @Override
        public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
            if (done) return;
            finish();
            JSObject out = new JSObject();
            out.put("ok", true);
            call.resolve(out);
        }

        @Override
        public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
            reject(AppLockCodes.fromPromptError(errorCode));
        }

        // onAuthenticationFailed (one wrong finger) is not an ending: the prompt stays open.
    }
}
