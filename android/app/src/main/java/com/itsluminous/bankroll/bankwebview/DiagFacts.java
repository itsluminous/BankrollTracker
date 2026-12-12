package com.itsluminous.bankroll.bankwebview;

import java.util.Collections;
import java.util.HashMap;
import java.util.Map;

/**
 * The fixed facts a bank-window event may carry to the app for the refresh log. Only booleans and
 * the WebViewClient ERROR_* constants (-1 to -16) are ever put here: never a URL, a page title, an
 * error description or anything the page wrote.
 */
public final class DiagFacts {
    /** WebViewClient.ERROR_UNKNOWN; any value outside the documented ERROR_* range is reported as this. */
    static final int ERROR_UNKNOWN = -1;
    static final int LOWEST_ERROR = -16;

    private DiagFacts() {
    }

    /** navigationBlocked: whether the refused page was one of the bank's maintenance pages. */
    public static Map<String, Object> blocked(boolean maintenance) {
        Map<String, Object> m = new HashMap<>();
        m.put("maintenance", maintenance);
        return m;
    }

    /** netError: a main-frame load failed with this WebViewClient ERROR_* constant. */
    public static Map<String, Object> netError(int errorCode) {
        Map<String, Object> m = new HashMap<>();
        m.put("code", errorCode <= ERROR_UNKNOWN && errorCode >= LOWEST_ERROR ? errorCode : ERROR_UNKNOWN);
        return m;
    }

    /** rendererGone: the bank page's renderer stopped; the window is dropped. No fact. */
    public static Map<String, Object> rendererGone() {
        return Collections.emptyMap();
    }
}
