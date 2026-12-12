package com.itsluminous.bankroll.navigation;

import java.net.URI;

/**
 * Where Android's Back goes in the app's own WebView. Settings is a list of pages
 * (/settings and /settings/bank-logins, app-lock, vault, refresh-logs): on any of them Back first
 * asks the page (settings-back.ts), which closes an open dialog, or says "pass" while the app lock
 * covers it; otherwise Back returns to the page before it in the WebView's history, as the page's
 * own back arrow does. Everywhere else Back keeps Android's default (the app closes), as before
 * Settings had pages of its own. Pure Java, so the JVM tests cover it.
 */
public final class BackNavigation {
    /** The page's hook (settings-back.ts SETTINGS_BACK_HOOK); "back" when the page has none. */
    public static final String ASK_PAGE_SCRIPT =
        "(function(){var f=window.__bankrollSettingsBack;return typeof f==='function'?f():'back';})()";

    public enum Action { GO_BACK, DONE, PASS }

    private BackNavigation() {
    }

    /** True when Back on this app URL goes back in the WebView's history (when it has one). */
    public static boolean goesBack(String url) {
        if (url == null) return false;
        String path;
        try {
            path = new URI(url).getPath();
        } catch (Exception e) {
            return false;
        }
        if (path == null) return false;
        if (path.endsWith("/") && path.length() > 1) path = path.substring(0, path.length() - 1);
        // The static export serves /settings/vault as /settings/vault.html as well.
        if (path.endsWith(".html")) path = path.substring(0, path.length() - ".html".length());
        return path.equals("/settings") || path.startsWith("/settings/");
    }

    /**
     * What to do with the page's answer (evaluateJavascript gives it JSON-encoded, "\"closed\"").
     * Anything not understood counts as "back", so an old page keeps the plain behaviour.
     */
    public static Action decide(String pageAnswer, boolean canGoBack) {
        String a = pageAnswer == null ? "" : pageAnswer.replace("\"", "").trim();
        if (a.equals("closed")) return Action.DONE;
        if (a.equals("pass")) return Action.PASS;
        return canGoBack ? Action.GO_BACK : Action.PASS;
    }
}
