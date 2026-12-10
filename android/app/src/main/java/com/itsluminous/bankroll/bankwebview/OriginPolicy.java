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
 * script only into a page whose origin is in it. It also holds the bank's
 * maintenance pages (outside the origins): a refused redirect to one marks
 * its window, so the login stops as the bank being down. Pure Java (no
 * android.*), so it runs in JVM unit tests.
 */
public final class OriginPolicy {

    /** Refuses everything; the state before the engine opens a bank. */
    public static final OriginPolicy NONE = new OriginPolicy(Collections.<String>emptySet(), Collections.<String>emptySet());

    /** At most this many maintenance pages per bank. */
    static final int MAX_MAINTENANCE_PAGES = 8;

    private final Set<String> origins;
    /** The maintenance pages, each as its canonical origin followed by its raw path. */
    private final Set<String> maintenance;

    private OriginPolicy(Set<String> origins, Set<String> maintenance) {
        this.origins = origins;
        this.maintenance = maintenance;
    }

    /**
     * Builds a policy from the adapter's origins. Each entry must already be
     * an exact, canonical https origin ("https://host" or "https://host:port"
     * with a non-default port).
     *
     * @throws IllegalArgumentException if any entry is not.
     */
    public static OriginPolicy of(List<String> declared) {
        return of(declared, Collections.<String>emptyList());
    }

    /**
     * As {@link #of(List)}, with the bank's maintenance pages: each an https URL
     * on an origin outside `declared`, with a path and no query, fragment or
     * user info, at most {@link #MAX_MAINTENANCE_PAGES}.
     *
     * @throws IllegalArgumentException if an origin or a maintenance page is not valid.
     */
    public static OriginPolicy of(List<String> declared, List<String> maintenancePages) {
        OriginPolicy base = originsOnly(declared);
        if (maintenancePages == null || maintenancePages.size() > MAX_MAINTENANCE_PAGES) {
            throw new IllegalArgumentException("maintenancePages");
        }
        Set<String> pages = new LinkedHashSet<>();
        for (String p : maintenancePages) {
            String key = pageKey(p);
            // The exact page only: written in canonical form, and on a site the bank's pages never load from.
            if (key == null || !key.equals(p) || base.origins.contains(originOf(p))) {
                throw new IllegalArgumentException("maintenancePages");
            }
            pages.add(key);
        }
        return new OriginPolicy(base.origins, Collections.unmodifiableSet(pages));
    }

    private static OriginPolicy originsOnly(List<String> declared) {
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
        return new OriginPolicy(Collections.unmodifiableSet(set), Collections.<String>emptySet());
    }

    /** True when the URL is one of the maintenance pages (same origin and path; query and fragment ignored). */
    public boolean isMaintenancePage(String url) {
        if (maintenance.isEmpty()) return false;
        String key = pageKey(url);
        return key != null && maintenance.contains(key);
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

    /**
     * The URL's canonical https origin followed by its raw path ("/" when it has none), or null when
     * it has no such origin (see {@link #originOf}). Query and fragment are left out.
     */
    static String pageKey(String url) {
        String origin = originOf(url);
        if (origin == null) return null;
        final String path;
        try {
            path = new URI(url).getRawPath();
        } catch (URISyntaxException e) {
            return null;
        }
        return origin + (path == null || path.isEmpty() ? "/" : path);
    }

    /** about:blank is where a new window starts before the page loads its target. */
    public static boolean isBlank(String url) {
        return url == null || url.isEmpty() || url.equals("about:blank");
    }
}
