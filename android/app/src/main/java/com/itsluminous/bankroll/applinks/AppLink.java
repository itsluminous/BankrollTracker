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
 * - {@link Kind#IGNORE}: anything else (another host, scheme or port, user info, an over-long link,
 *   or one whose scheme and host cannot be read). The app just opens.
 *
 * A link whose path or query java.net.URI rejects (a brace, a bar, a stray %) is still the site's:
 * Android matched it with the lenient android.net.Uri. Its scheme and host are checked on their own
 * and it goes to the page, which re-reads it with the WHATWG URL parser and shows the bad-link
 * notice.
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
            return classifyUnparsed(link);
        }
        if (!isSite(u)) return Kind.IGNORE;
        return byContent(u.getRawPath(), u.getRawQuery(), u.getRawFragment());
    }

    /** A link java.net.URI rejects: its scheme and host must still parse on their own. */
    private static Kind classifyUnparsed(String link) {
        int start = link.indexOf("://");
        if (start < 0) return Kind.IGNORE;
        int end = link.length();
        for (char c : new char[] {'/', '?', '#'}) {
            int i = link.indexOf(c, start + 3);
            if (i >= 0 && i < end) end = i;
        }
        URI origin;
        try {
            origin = new URI(link.substring(0, end));
        } catch (URISyntaxException e) {
            return Kind.IGNORE;
        }
        if (!isSite(origin)) return Kind.IGNORE;
        String rest = link.substring(end);
        int hash = rest.indexOf('#');
        String fragment = hash >= 0 ? rest.substring(hash + 1) : null;
        String beforeHash = hash >= 0 ? rest.substring(0, hash) : rest;
        int q = beforeHash.indexOf('?');
        String path = q >= 0 ? beforeHash.substring(0, q) : beforeHash;
        String query = q >= 0 ? beforeHash.substring(q + 1) : null;
        return byContent(path, query, fragment);
    }

    /** https, this host, the default port, no user info. */
    private static boolean isSite(URI u) {
        String scheme = u.getScheme();
        String host = u.getHost();
        if (scheme == null || !scheme.toLowerCase(Locale.ROOT).equals("https")) return false;
        if (host == null || !host.toLowerCase(Locale.ROOT).equals(HOST)) return false;
        if (u.getRawUserInfo() != null) return false;
        return u.getPort() == -1 || u.getPort() == 443;
    }

    private static Kind byContent(String rawPath, String rawQuery, String rawFragment) {
        if (rawFragment != null && !rawFragment.isEmpty()) return Kind.BROWSER;
        if (hasAuthKey(rawQuery)) return Kind.BROWSER;
        String path = rawPath == null ? "" : rawPath.toLowerCase(Locale.ROOT);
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
