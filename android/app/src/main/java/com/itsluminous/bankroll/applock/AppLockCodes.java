package com.itsluminous.bankroll.applock;

import android.os.Build;

import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;

/**
 * The app lock's pure rules, kept apart from the plugin so plain JUnit can test them: which
 * authenticators the prompt accepts on each Android version, and which rejection code each
 * BiometricPrompt error maps to. Nothing here ever means "unlocked": only
 * onAuthenticationSucceeded does (AppLockPlugin).
 */
final class AppLockCodes {
    /** The prompt was dismissed by the person, or by the system (the app went to the background). */
    static final String CANCELLED = "CANCELLED";
    /** Too many failed attempts: the system refuses for a while (or until the phone is unlocked). */
    static final String LOCKOUT = "LOCKOUT";
    /** The phone has no PIN, pattern or password. */
    static final String NO_SCREEN_LOCK = "NO_SCREEN_LOCK";
    /** Anything else, a prompt already open included. Never an unlock. */
    static final String ERROR = "ERROR";
    static final String BAD_ARGUMENT = "BAD_ARGUMENT";
    /** isAvailable: the phone has a screen lock but the prompt cannot run on it. */
    static final String UNSUPPORTED = "UNSUPPORTED";

    private AppLockCodes() {
    }

    /**
     * BIOMETRIC_STRONG | DEVICE_CREDENTIAL on Android 11+. Below it that pair is not supported
     * (androidx.biometric), so BIOMETRIC_WEAK | DEVICE_CREDENTIAL: on Android 9-10 the system
     * prompt, below 9 the library's fingerprint dialog with the phone's own PIN screen as fallback.
     */
    static int authenticators(int sdk) {
        int biometric = sdk >= Build.VERSION_CODES.R
            ? BiometricManager.Authenticators.BIOMETRIC_STRONG
            : BiometricManager.Authenticators.BIOMETRIC_WEAK;
        return biometric | BiometricManager.Authenticators.DEVICE_CREDENTIAL;
    }

    /** The rejection code for a BiometricPrompt error; every code not listed is ERROR. */
    static String fromPromptError(int error) {
        switch (error) {
            case BiometricPrompt.ERROR_USER_CANCELED:
            case BiometricPrompt.ERROR_NEGATIVE_BUTTON:
            case BiometricPrompt.ERROR_CANCELED:
                return CANCELLED;
            case BiometricPrompt.ERROR_LOCKOUT:
            case BiometricPrompt.ERROR_LOCKOUT_PERMANENT:
                return LOCKOUT;
            case BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL:
                return NO_SCREEN_LOCK;
            default:
                return ERROR;
        }
    }
}
