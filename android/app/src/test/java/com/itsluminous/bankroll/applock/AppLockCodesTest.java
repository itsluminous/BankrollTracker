package com.itsluminous.bankroll.applock;

import static org.junit.Assert.assertEquals;

import androidx.biometric.BiometricManager.Authenticators;
import androidx.biometric.BiometricPrompt;

import org.junit.Test;

public class AppLockCodesTest {

    @Test
    public void strongBiometricOrScreenLockFromAndroid11() {
        assertEquals(Authenticators.BIOMETRIC_STRONG | Authenticators.DEVICE_CREDENTIAL, AppLockCodes.authenticators(30));
        assertEquals(Authenticators.BIOMETRIC_STRONG | Authenticators.DEVICE_CREDENTIAL, AppLockCodes.authenticators(36));
    }

    @Test
    public void weakBiometricOrScreenLockBelowAndroid11() {
        // BIOMETRIC_STRONG | DEVICE_CREDENTIAL is not supported on 28-29 by androidx.biometric.
        assertEquals(Authenticators.BIOMETRIC_WEAK | Authenticators.DEVICE_CREDENTIAL, AppLockCodes.authenticators(29));
        assertEquals(Authenticators.BIOMETRIC_WEAK | Authenticators.DEVICE_CREDENTIAL, AppLockCodes.authenticators(24));
    }

    @Test
    public void cancelsMapToCancelled() {
        assertEquals("CANCELLED", AppLockCodes.fromPromptError(BiometricPrompt.ERROR_USER_CANCELED));
        assertEquals("CANCELLED", AppLockCodes.fromPromptError(BiometricPrompt.ERROR_NEGATIVE_BUTTON));
        assertEquals("CANCELLED", AppLockCodes.fromPromptError(BiometricPrompt.ERROR_CANCELED));
    }

    @Test
    public void lockoutsMapToLockout() {
        assertEquals("LOCKOUT", AppLockCodes.fromPromptError(BiometricPrompt.ERROR_LOCKOUT));
        assertEquals("LOCKOUT", AppLockCodes.fromPromptError(BiometricPrompt.ERROR_LOCKOUT_PERMANENT));
    }

    @Test
    public void noScreenLockMapsToNoScreenLock() {
        assertEquals("NO_SCREEN_LOCK", AppLockCodes.fromPromptError(BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL));
    }

    @Test
    public void everyOtherErrorIsError() {
        int[] others = {
            BiometricPrompt.ERROR_HW_UNAVAILABLE,
            BiometricPrompt.ERROR_UNABLE_TO_PROCESS,
            BiometricPrompt.ERROR_TIMEOUT,
            BiometricPrompt.ERROR_NO_SPACE,
            BiometricPrompt.ERROR_VENDOR,
            BiometricPrompt.ERROR_NO_BIOMETRICS,
            BiometricPrompt.ERROR_HW_NOT_PRESENT,
            BiometricPrompt.ERROR_SECURITY_UPDATE_REQUIRED,
            0,
            -1,
            9999,
        };
        for (int e : others) assertEquals("code " + e, "ERROR", AppLockCodes.fromPromptError(e));
    }
}
