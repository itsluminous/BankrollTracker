package com.itsluminous.bankroll.bankwebview;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** The login lock: while the app types a credential and taps Log In, nothing the person does reaches the bank page. */
public class PageGateTest {

    @Test
    public void watchOnlyAndUnlockedByDefault() {
        PageGate g = new PageGate();
        assertFalse(g.personAllowed());
        assertFalse(g.loginLocked());
        assertFalse(g.touchesReachPage());
        assertTrue(g.backNavigatesPage());
    }

    @Test
    public void aSharedPageTakesTheTouchesUntilTheLoginLockIsTaken() {
        PageGate g = new PageGate();
        g.setPersonAllowed(true);
        assertTrue(g.touchesReachPage());
        g.setLoginLock(true);
        assertFalse("the lock closes the page to the person even though the screen shares it", g.touchesReachPage());
        assertFalse("Back does not leave a half filled login form", g.backNavigatesPage());
        g.setLoginLock(false);
        assertTrue("released: the page is the person's again", g.touchesReachPage());
        assertTrue(g.backNavigatesPage());
    }

    @Test
    public void sharingThePageWhileLockedDoesNotOpenIt() {
        PageGate g = new PageGate();
        g.setLoginLock(true);
        g.setPersonAllowed(true);
        assertFalse(g.touchesReachPage());
        g.setPersonAllowed(false);
        g.setLoginLock(false);
        assertFalse("watch-only stays watch-only when the lock is released", g.touchesReachPage());
    }

    @Test
    public void theAppTypesOnlyWhileTheLockIsHeld() {
        PageGate g = new PageGate();
        assertFalse(g.mayFill());
        g.setPersonAllowed(true);
        assertFalse("a shared page is never typed into", g.mayFill());
        g.setLoginLock(true);
        assertTrue(g.mayFill());
        g.setLoginLock(false);
        assertFalse(g.mayFill());
    }

    @Test
    public void aLoginSubmitNeedsTheLockAndOtherClicksDoNot() {
        PageGate g = new PageGate();
        g.setPersonAllowed(true);
        assertTrue("a read-time click (Account Summary) runs on the shared page", g.mayClick(false));
        assertFalse("a submit marked as part of the login is refused without the lock", g.mayClick(true));
        g.setLoginLock(true);
        assertTrue(g.mayClick(true));
        assertTrue(g.mayClick(false));
    }

    @Test
    public void aClosedSessionStartsWatchOnlyAndUnlocked() {
        PageGate g = new PageGate();
        g.setPersonAllowed(true);
        g.setLoginLock(true);
        g.reset();
        assertFalse(g.personAllowed());
        assertFalse(g.loginLocked());
        assertFalse(g.mayFill());
    }

    @Test
    public void theRefusalIsAFixedCode() {
        assertEquals("NOT_LOCKED", Codes.NOT_LOCKED);
        assertEquals("a script can never report NOT_LOCKED: only native decides it", Codes.SCRIPT_ERROR, Codes.fromScript("NOT_LOCKED"));
    }
}
