package com.itsluminous.bankroll.applinks;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

/** The saved-state hand-over MainActivity uses when the activity is re-created. */
public class AppLinksPluginTest {

    private static final String SITE = "https://my-balance-tracker.vercel.app";

    @Test
    public void aWaitingLinkIsPutBack() {
        AppLinksPlugin p = new AppLinksPlugin();
        assertNull(p.peekPending());
        p.restorePending(SITE + "/?date=2026-11-28");
        assertEquals(SITE + "/?date=2026-11-28", p.peekPending());
    }

    @Test
    public void onlyInAppLinksArePutBack() {
        AppLinksPlugin p = new AppLinksPlugin();
        p.restorePending(SITE + "/?code=abc");
        assertNull(p.peekPending());
        p.restorePending("https://evil.example/?date=2026-11-28");
        assertNull(p.peekPending());
        p.restorePending(null);
        assertNull(p.peekPending());
    }

    @Test
    public void aNewerLinkIsNotOverwritten() {
        AppLinksPlugin p = new AppLinksPlugin();
        p.restorePending(SITE + "/?date=2026-11-28");
        p.restorePending(SITE + "/?date=2026-11-20");
        assertEquals(SITE + "/?date=2026-11-28", p.peekPending());
    }
}
