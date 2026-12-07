package com.itsluminous.bankroll.bankwebview;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * The set of exact https origins a bank adapter declared. The bank WebView
 * loads a main-frame page only when its origin is in this set, and injects
 * script only into a page whose origin is in it. Pure Java (no android.*),
 * so it runs in JVM unit tests.
 */
public final class OriginPolicy {

    /** Refuses everything; the state before the engine opens a bank. */
    public static final OriginPolicy NONE = new OriginPolicy(Collections.<String>emptySet());

    private final Set<String> origins;

    private OriginPolicy(Set<String> origins) {
        this.origins = origins;
    }

    /**
     * Builds a policy from the adapter's origins. Each entry must already be
     * an exact, canonical https origin ("https://host" or "https://host:port"
     * with a non-default port).
     *
     * @throws IllegalArgumentException if any entry is not.
     */
    public static OriginPolicy of(List<String> declared) {
        if (declared == null || declared.isEmpty() || declared.size() > 16) {
            throw new IllegalArgumentException("origins");
        }
        Set<String> set = new LinkedHashSet<>();
        for (String o : declared) {
            String canonical = originOf(o);
            if (canonical == null || !canonical.equals(o)) {
                throw new IllegalArgumentException("origins");
            }
            set.add(canonical);
        }
        return new OriginPolicy(Collections.unmodifiableSet(set));
    }

    public boolean allows(String url) {
        String origin = originOf(url);
        return origin != null && origins.contains(origin);
    }

    public List<String> origins() {
        return new java.util.ArrayList<>(origins);
    }

    public boolean isEmpty() {
        return origins.isEmpty();
    }

    public boolean sameAs(OriginPolicy other) {
        return other != null && origins.equals(other.origins);
    }

    /**
     * The canonical https origin of a URL, or null when the URL is not an
     * https URL this policy can reason about: other schemes, user info,
     * missing or non-ASCII host (an IDN must be declared and served in its
     * punycode form), or a malformed URL.
     */
    public static String originOf(String url) {
        if (url == null || url.length() > 8192) return null;
        final URI uri;
        try {
            uri = new URI(url);
        } catch (URISyntaxException e) {
            return null;
        }
        String scheme = uri.getScheme();
        if (scheme == null || !scheme.toLowerCase(Locale.ROOT).equals("https")) return null;
        if (uri.getRawUserInfo() != null) return null;
        // An authority that java.net.URI could not split into host and port is refused.
        String host = uri.getHost();
        if (host == null || host.isEmpty()) return null;
        for (int i = 0; i < host.length(); i++) {
            char c = host.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
                || c == '-' || c == '.';
            if (!ok) return null;
        }
        if (host.startsWith(".") || host.endsWith(".") || host.contains("..")) return null;
        int port = uri.getPort();
        if (port == 0 || port > 65535) return null;
        String h = host.toLowerCase(Locale.ROOT);
        return (port == -1 || port == 443) ? "https://" + h : "https://" + h + ":" + port;
    }

    /** about:blank is where a new window starts before the page loads its target. */
    public static boolean isBlank(String url) {
        return url == null || url.isEmpty() || url.equals("about:blank");
    }
}
