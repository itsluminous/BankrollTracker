package com.itsluminous.bankroll.bankwebview;

/**
 * Error codes the plugin rejects with. A rejection message is always the code
 * itself, so no value, selector match, URL or page text can reach the app.
 */
public final class Codes {
    private Codes() {}

    public static final String PAGE_CHANGED = "PAGE_CHANGED";
    public static final String OUT_OF_SCOPE = "OUT_OF_SCOPE";
    public static final String NOT_FOUND = "NOT_FOUND";
    public static final String NOT_ACTIONABLE = "NOT_ACTIONABLE";
    public static final String BAD_SELECTOR = "BAD_SELECTOR";
    public static final String BAD_ARGUMENT = "BAD_ARGUMENT";
    public static final String NO_WINDOW = "NO_WINDOW";
    public static final String NOT_VISIBLE = "NOT_VISIBLE";
    public static final String TOO_LARGE = "TOO_LARGE";
    public static final String CAPTURE_FAILED = "CAPTURE_FAILED";
    public static final String SCRIPT_ERROR = "SCRIPT_ERROR";
    public static final String BUSY = "BUSY";
    public static final String CLOSED = "CLOSED";
    /** A fill, or a click marked as part of a login, while the login lock was not held: nothing was typed or tapped. */
    public static final String NOT_LOCKED = "NOT_LOCKED";
    /** This WebView cannot give a login session its own cookies and storage (no MULTI_PROFILE), so no bank opens. */
    public static final String ISOLATION_UNAVAILABLE = "ISOLATION_UNAVAILABLE";
    /** The new login session's profile could not be created, so no bank opens. */
    public static final String SESSION_FAILED = "SESSION_FAILED";
    /** The page showed an alert, confirm or prompt the app did not accept; nothing more runs in that window. */
    public static final String PAGE_DIALOG = "PAGE_DIALOG";
    /** The window's page was redirected to one of the bank's maintenance pages and it was refused; nothing more runs there. */
    public static final String BANK_MAINTENANCE = "BANK_MAINTENANCE";
    public static final String SMS_UNAVAILABLE = "SMS_UNAVAILABLE";
    public static final String SMS_DECLINED = "SMS_DECLINED";
    public static final String SMS_TIMEOUT = "SMS_TIMEOUT";
    public static final String SMS_NO_CODE = "SMS_NO_CODE";
    public static final String SMS_CANCELLED = "SMS_CANCELLED";

    private static final String[] SCRIPT_CODES = {PAGE_CHANGED, OUT_OF_SCOPE, NOT_FOUND, NOT_ACTIONABLE, BAD_SELECTOR, TOO_LARGE, SCRIPT_ERROR};

    /** Maps a code a script returned to one of ours; anything else becomes SCRIPT_ERROR. */
    public static String fromScript(String e) {
        if (e != null) {
            for (String c : SCRIPT_CODES) {
                if (c.equals(e)) return c;
            }
        }
        return SCRIPT_ERROR;
    }
}
