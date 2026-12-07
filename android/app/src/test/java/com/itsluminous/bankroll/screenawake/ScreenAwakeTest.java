package com.itsluminous.bankroll.screenawake;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class ScreenAwakeTest {

    /** A window's flag word, as Window.addFlags / clearFlags keep it. */
    private static class FakeWindow implements ScreenAwake.Window {
        int flags = 0x1; // an unrelated flag that must survive

        @Override
        public void addFlags(int f) {
            flags |= f;
        }

        @Override
        public void clearFlags(int f) {
            flags &= ~f;
        }

        boolean keepsScreenOn() {
            return (flags & ScreenAwake.FLAG) != 0;
        }
    }

    @Test
    public void usesTheKeepScreenOnWindowFlag() {
        // WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON, not a wake lock.
        assertEquals(0x00000080, ScreenAwake.FLAG);
    }

    @Test
    public void setsAndClearsOnlyTheFlag() {
        FakeWindow w = new FakeWindow();
        ScreenAwake s = new ScreenAwake(w);
        s.set(true);
        assertTrue(w.keepsScreenOn());
        assertTrue(s.isOn());
        s.set(false);
        assertFalse(w.keepsScreenOn());
        assertFalse(s.isOn());
        assertEquals(0x1, w.flags);
    }

    @Test
    public void repeatedCallsAreHarmless() {
        FakeWindow w = new FakeWindow();
        ScreenAwake s = new ScreenAwake(w);
        s.set(true);
        s.set(true);
        assertTrue(w.keepsScreenOn());
        s.set(false);
        s.set(false);
        assertFalse(w.keepsScreenOn());
    }

    @Test
    public void aPageLoadClearsTheFlag() {
        FakeWindow w = new FakeWindow();
        ScreenAwake s = new ScreenAwake(w);
        s.set(true);
        s.onPageStarted();
        assertFalse(w.keepsScreenOn());
        assertFalse(s.isOn());
    }

    @Test
    public void destroyClearsTheFlag() {
        FakeWindow w = new FakeWindow();
        ScreenAwake s = new ScreenAwake(w);
        s.set(true);
        s.onDestroy();
        assertFalse(w.keepsScreenOn());
    }
}
