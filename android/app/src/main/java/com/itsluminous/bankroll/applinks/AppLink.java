package com.itsluminous.bankroll.applinks;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

/**
 * What the app does with a link it was opened with (the App Links intent filter in
 * AndroidManifest.xml claims https://my-balance-tracker.vercel.app). Plain Java (java.net.URI, not
 * android.net.Uri) so the JVM unit tests run it as is.
 *
 * - {@link Kind#IN_APP}: handed to the page (AppLinksPlugin.takePending), which reads only its path
 *   and its date value; the WebView never loads the link.
 * - {@link Kind#BROWSER}: a sign-in link (a Supabase callback such as the password reset's ?code=,
 *   an error, or a token in the fragment) or a page under /auth/. Those belong to the browser: the
 *   PKCE code verifier of a reset lives there, and the app does not reset passwords.
 * - {@link Kind#IGNORE}: anything else (another host, scheme or port, user info, a malformed or
 *   over-long link). The app just opens.
 */
public final class AppLink {
    public static final String HOST = "my-balance-tracker.vercel.app";
    static final int MAX_LENGTH = 4096;

    /** Query keys of a Supabase auth redirect. A share link carries only date. */
    private static final String[] AUTH_KEYS = {
        "code", "error", "error_code", "error_description", "token_hash", "access_token", "refresh_token",
    };

    public enum Kind { IN_APP, BROWSER, IGNORE }

    private AppLink() {}

    public static Kind classify(String link) {
        if (link == null || link.isEmpty() || link.length() > MAX_LENGTH) return Kind.IGNORE;
        URI u;
        try {
            u = new URI(link);
        } catch (URISyntaxException e) {
            return Kind.IGNORE;
        }
        String scheme = u.getScheme();
        String host = u.getHost();
        if (scheme == null || !scheme.toLowerCase(Locale.ROOT).equals("https")) return Kind.IGNORE;
        if (host == null || !host.toLowerCase(Locale.ROOT).equals(HOST)) return Kind.IGNORE;
        if (u.getRawUserInfo() != null) return Kind.IGNORE;
        if (u.getPort() != -1 && u.getPort() != 443) return Kind.IGNORE;

        String fragment = u.getRawFragment();
        if (fragment != null && !fragment.isEmpty()) return Kind.BROWSER;
        if (hasAuthKey(u.getRawQuery())) return Kind.BROWSER;
        String path = u.getRawPath() == null ? "" : u.getRawPath().toLowerCase(Locale.ROOT);
        if (path.equals("/auth") || path.startsWith("/auth/") || path.startsWith("/auth.")) return Kind.BROWSER;
        return Kind.IN_APP;
    }

    private static boolean hasAuthKey(String rawQuery) {
        if (rawQuery == null || rawQuery.isEmpty()) return false;
        for (String part : rawQuery.split("&")) {
            int eq = part.indexOf('=');
            String key = (eq < 0 ? part : part.substring(0, eq)).toLowerCase(Locale.ROOT);
            for (String k : AUTH_KEYS) {
                if (key.equals(k)) return true;
            }
        }
        return false;
    }
}
