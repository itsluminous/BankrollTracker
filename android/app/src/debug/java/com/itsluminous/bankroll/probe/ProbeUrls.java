package com.itsluminous.bankroll.probe;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

/**
 * URL rules for the debug bank probe. Pure Java (java.net.URI, not
 * android.net.Uri) so it can be unit tested on the JVM.
 */
final class ProbeUrls {
    /** Prefilled in the URL field; nothing loads until the user taps Open. */
    static final String DEFAULT_URL = "https://netbanking.hdfcbank.com/netbanking/";

    private ProbeUrls() {}

    /** True for http and https only; every other scheme stays out of the WebView. */
    static boolean isWebScheme(String scheme) {
        if (scheme == null) return false;
        String s = scheme.toLowerCase(Locale.ROOT);
        return s.equals("http") || s.equals("https");
    }

    /**
     * Returns the URL to load for what the user typed, or null when it is not
     * an absolute http(s) URL with a host.
     */
    static String toLoadableUrl(String typed) {
        if (typed == null) return null;
        String trimmed = typed.trim();
        if (trimmed.isEmpty()) return null;
        try {
            URI uri = new URI(trimmed);
            if (!isWebScheme(uri.getScheme())) return null;
            String host = uri.getHost();
            if (host == null || host.isEmpty()) return null;
            return uri.toString();
        } catch (URISyntaxException e) {
            return null;
        }
    }
}
