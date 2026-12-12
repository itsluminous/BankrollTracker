package com.itsluminous.bankroll.navigation;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class BackNavigationTest {

    @Test
    public void goesBackOnEverySettingsPage() {
        assertTrue(BackNavigation.goesBack("https://localhost/settings"));
        assertTrue(BackNavigation.goesBack("https://localhost/settings/"));
        assertTrue(BackNavigation.goesBack("https://localhost/settings/bank-logins"));
        assertTrue(BackNavigation.goesBack("https://localhost/settings/app-lock/"));
        assertTrue(BackNavigation.goesBack("https://localhost/settings/vault.html"));
        assertTrue(BackNavigation.goesBack("https://localhost/settings/refresh-logs?x=1#top"));
        assertTrue(BackNavigation.goesBack("https://localhost/settings.html"));
    }

    @Test
    public void keepsTheDefaultEverywhereElse() {
        assertFalse(BackNavigation.goesBack(null));
        assertFalse(BackNavigation.goesBack("https://localhost/"));
        assertFalse(BackNavigation.goesBack("https://localhost/auth/login"));
        assertFalse(BackNavigation.goesBack("https://localhost/settingsx"));
        assertFalse(BackNavigation.goesBack("https://localhost/dev/settings"));
        assertFalse(BackNavigation.goesBack("not a url with spaces"));
    }

    @Test
    public void followsThePagesAnswer() {
        assertEquals(BackNavigation.Action.DONE, BackNavigation.decide("\"closed\"", true));
        assertEquals(BackNavigation.Action.PASS, BackNavigation.decide("\"pass\"", true));
        assertEquals(BackNavigation.Action.GO_BACK, BackNavigation.decide("\"back\"", true));
        assertEquals(BackNavigation.Action.PASS, BackNavigation.decide("\"back\"", false));
        // An answer not understood (no hook, a page that threw) keeps the plain behaviour.
        assertEquals(BackNavigation.Action.GO_BACK, BackNavigation.decide("null", true));
        assertEquals(BackNavigation.Action.GO_BACK, BackNavigation.decide(null, true));
        assertEquals(BackNavigation.Action.PASS, BackNavigation.decide("null", false));
    }
}
