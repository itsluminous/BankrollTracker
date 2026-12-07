package com.itsluminous.bankroll.bankwebview;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Bundle;

import androidx.core.content.ContextCompat;
import androidx.core.content.IntentCompat;
import androidx.core.os.BundleCompat;

import com.google.android.gms.auth.api.phone.SmsRetriever;
import com.google.android.gms.common.ConnectionResult;
import com.google.android.gms.common.GoogleApiAvailability;
import com.google.android.gms.common.api.CommonStatusCodes;
import com.google.android.gms.common.api.Status;

/**
 * One-tap OTP from the SMS User Consent API. The app holds no SMS
 * permission: Play services shows the person the one matching message and
 * shares it only after they tap Allow. The bank's SMS may well arrive on
 * another phone, so this is only ever offered next to typing the code.
 *
 * The message is used only to extract the code, never kept or logged.
 */
public final class SmsConsent {

    /** Receives the outcome; `code` is set only on success. */
    public interface Listener {
        /** A consent sheet is ready; the caller must launch it for a result. */
        void onConsentIntent(Intent consent);

        void onFailure(String code);
    }

    private final Activity activity;
    private BroadcastReceiver receiver;
    private Listener listener;

    public SmsConsent(Activity activity) {
        this.activity = activity;
    }

    public static boolean isAvailable(Context context) {
        try {
            return GoogleApiAvailability.getInstance().isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS;
        } catch (RuntimeException e) {
            return false;
        }
    }

    public boolean isListening() {
        return listener != null;
    }

    /** Starts the 5-minute listen. Exactly one Listener callback follows unless `stop` is called first. */
    public void start(Listener l) {
        if (listener != null) {
            l.onFailure(Codes.BUSY);
            return;
        }
        if (!isAvailable(activity)) {
            l.onFailure(Codes.SMS_UNAVAILABLE);
            return;
        }
        listener = l;
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (!SmsRetriever.SMS_RETRIEVED_ACTION.equals(intent.getAction())) return;
                Bundle extras = intent.getExtras();
                Status status = extras == null ? null : BundleCompat.getParcelable(extras, SmsRetriever.EXTRA_STATUS, Status.class);
                if (status == null) {
                    finish(null, Codes.SMS_UNAVAILABLE);
                } else if (status.getStatusCode() == CommonStatusCodes.SUCCESS) {
                    Intent consent = IntentCompat.getParcelableExtra(intent, SmsRetriever.EXTRA_CONSENT_INTENT, Intent.class);
                    if (consent == null || !isSafe(consent)) {
                        finish(null, Codes.SMS_UNAVAILABLE);
                    } else {
                        finish(consent, null);
                    }
                } else if (status.getStatusCode() == CommonStatusCodes.TIMEOUT) {
                    finish(null, Codes.SMS_TIMEOUT);
                } else {
                    finish(null, Codes.SMS_UNAVAILABLE);
                }
            }
        };
        // Only Play services (holding SEND_PERMISSION) can deliver this broadcast.
        ContextCompat.registerReceiver(activity, receiver, new IntentFilter(SmsRetriever.SMS_RETRIEVED_ACTION),
            SmsRetriever.SEND_PERMISSION, null, ContextCompat.RECEIVER_EXPORTED);
        try {
            SmsRetriever.getClient(activity).startSmsUserConsent(null)
                .addOnFailureListener(e -> finish(null, Codes.SMS_UNAVAILABLE));
        } catch (RuntimeException e) {
            finish(null, Codes.SMS_UNAVAILABLE);
        }
    }

    private boolean isSafe(Intent consent) {
        ComponentName target = consent.resolveActivity(activity.getPackageManager());
        return target != null && OtpExtractor.isSafeConsentIntent(target.getPackageName(), consent.getFlags());
    }

    private void finish(Intent consent, String failure) {
        Listener l = listener;
        unregister();
        if (l == null) return;
        if (consent != null) l.onConsentIntent(consent);
        else l.onFailure(failure);
    }

    /** Stops listening; no callback follows. */
    public void stop() {
        unregister();
    }

    private void unregister() {
        listener = null;
        if (receiver != null) {
            try {
                activity.unregisterReceiver(receiver);
            } catch (IllegalArgumentException ignored) {
                // Already unregistered.
            }
            receiver = null;
        }
    }

    /** The code from the consent sheet's result, or null; the message is dropped here. */
    public static String codeFromResult(Intent data) {
        if (data == null) return null;
        String message = data.getStringExtra(SmsRetriever.EXTRA_SMS_MESSAGE);
        return OtpExtractor.extract(message);
    }
}
