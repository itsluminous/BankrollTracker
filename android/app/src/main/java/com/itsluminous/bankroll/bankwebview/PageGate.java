package com.itsluminous.bankroll.bankwebview;

/**
 * Who may act on the bank page right now. Pure state, so it is unit tested without a device.
 *
 * <p>Two independent inputs:
 * <ul>
 *   <li>{@code personAllowed}: the Refresh screen lets the person use the page (it shares the page
 *       with automation the whole run). Off by default: watch-only.</li>
 *   <li>{@code loginLock}: the app is typing a credential (user ID, password, a CAPTCHA or OTP it
 *       fills) and tapping the bank's Log In or Submit. While it is held no touch, key or Back
 *       reaches the page, whatever {@code personAllowed} says, because a keystroke mixed into the
 *       password submits a wrong password, and that counts toward the bank's lockout.</li>
 * </ul>
 *
 * <p>Automation's own fill is allowed only while the lock is held: the host takes it before every
 * fill, so a fill can never run while the person's keys could reach the field. A click that the
 * host marks as part of a login (the submit) is allowed only while the lock is held too.
 */
final class PageGate {

    private boolean personAllowed;
    private boolean loginLock;

    void setPersonAllowed(boolean on) {
        personAllowed = on;
    }

    boolean personAllowed() {
        return personAllowed;
    }

    void setLoginLock(boolean on) {
        loginLock = on;
    }

    boolean loginLocked() {
        return loginLock;
    }

    /** Touches, keys, the mouse and focus reach the bank page only when the person may use it and no login is being typed. */
    boolean touchesReachPage() {
        return personAllowed && !loginLock;
    }

    /** Back goes back in the bank page except while a login is typed (Back would leave the form half filled). */
    boolean backNavigatesPage() {
        return !loginLock;
    }

    /** Automation types only while the login lock is held. */
    boolean mayFill() {
        return loginLock;
    }

    /** A click the host marks as part of a login needs the lock; any other click does not. */
    boolean mayClick(boolean requireLock) {
        return !requireLock || loginLock;
    }

    /** A closed session starts the next one watch-only and unlocked. */
    void reset() {
        personAllowed = false;
        loginLock = false;
    }
}
