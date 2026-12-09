package com.itsluminous.bankroll.applock;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.app.AlertDialog;
import android.content.Context;
import android.view.WindowManager;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import com.itsluminous.bankroll.MainActivity;

import org.junit.After;
import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * With the app lock on, MainActivity's window is secure from launch (blank recent-apps preview, no
 * screenshots), and a dialog over it copies the flag. With the lock off, neither is.
 */
@RunWith(AndroidJUnit4.class)
public class SecureWindowInstrumentedTest {

    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();

    @After
    public void tearDown() {
        SecureWindow.store(context, false);
    }

    private boolean[] launch(boolean lockOn) {
        SecureWindow.store(context, lockOn);
        boolean[] seen = new boolean[2];
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            scenario.onActivity(a -> {
                seen[0] = (a.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0;
                AlertDialog d = new AlertDialog.Builder(a).setMessage("x").create();
                SecureWindow.copyTo(a, d);
                seen[1] = d.getWindow() != null
                    && (d.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0;
            });
        }
        return seen;
    }

    @Test
    public void lockOnLaunchesSecure() {
        boolean[] seen = launch(true);
        assertTrue("activity window", seen[0]);
        assertTrue("dialog window", seen[1]);
    }

    @Test
    public void lockOffLaunchesNormally() {
        boolean[] seen = launch(false);
        assertFalse("activity window", seen[0]);
        assertFalse("dialog window", seen[1]);
    }

    @Test
    public void storedFlagRoundTrips() {
        assertTrue(SecureWindow.store(context, true));
        assertTrue(SecureWindow.stored(context));
        SecureWindow.store(context, false);
        assertFalse(SecureWindow.stored(context));
    }
}
