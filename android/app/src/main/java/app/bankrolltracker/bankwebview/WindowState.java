package app.bankrolltracker.bankwebview;

import java.util.Collections;
import java.util.List;
import java.util.UUID;

/**
 * Load and navigation state of one bank window, updated from the native
 * WebView callbacks (no script). Thread-safe: shouldInterceptRequest runs on
 * a WebView background thread, everything else on the main thread.
 *
 * - navSeq counts navigations: it goes up when a main-frame request starts
 *   (shouldInterceptRequest, which also sees POST submits) and again when a
 *   document commits (onPageStarted).
 * - loadId changes on every committed document.
 * - pending is true from the start of a main-frame navigation until it
 *   finishes, so an Enter the person pressed is noticed before the new page
 *   arrives.
 * - docToken is the document's performance.timeOrigin, learned from the
 *   first snapshot of this load; fill, click and captureRect scripts compare
 *   it in the page, so a document that replaced the one the engine read is
 *   refused even if it arrived after the native check.
 */
public final class WindowState {

    public final String id;
    private String loadId;
    private int navSeq;
    private boolean pending;
    private String docToken;
    private String docTokenLoadId;

    public WindowState(String id) {
        this.id = id;
        this.loadId = newLoadId();
    }

    private static String newLoadId() {
        return "load-" + UUID.randomUUID();
    }

    public synchronized void navigationRequested() {
        navSeq++;
        pending = true;
    }

    public synchronized void documentStarted() {
        navSeq++;
        pending = true;
        loadId = newLoadId();
        docToken = null;
        docTokenLoadId = null;
    }

    public synchronized void documentFinished() {
        pending = false;
    }

    /** A main-frame load was refused or failed: nothing is in flight any more. */
    public synchronized void navigationEnded() {
        pending = false;
    }

    public synchronized String loadId() {
        return loadId;
    }

    public synchronized int navSeq() {
        return navSeq;
    }

    public synchronized boolean pending() {
        return pending;
    }

    /** Records the document token only if the load it was read in is still current. */
    public synchronized void learnDocToken(String forLoadId, String token) {
        if (token != null && forLoadId.equals(loadId)) {
            docToken = token;
            docTokenLoadId = forLoadId;
        }
    }

    /** The document token for `forLoadId`, or null if this load was never read. */
    public synchronized String docToken(String forLoadId) {
        return forLoadId.equals(docTokenLoadId) ? docToken : null;
    }

    /** The engine's ActGuard, as received over the bridge. */
    public static final class Guard {
        public final String origin;
        public final String loadId;
        public final int navSeq;
        public final List<String> blockers;

        public Guard(String origin, String loadId, int navSeq, List<String> blockers) {
            this.origin = origin;
            this.loadId = loadId;
            this.navSeq = navSeq;
            this.blockers = blockers == null ? Collections.<String>emptyList() : blockers;
        }
    }

    /**
     * The native half of the guard: same document, no navigation since the
     * snapshot, nothing in flight, the expected origin, and that origin in
     * scope. The page-side half (blockers, same document) runs in the script.
     */
    public synchronized boolean matches(Guard g, String currentUrl, OriginPolicy scope) {
        if (g == null || g.origin == null || g.loadId == null) return false;
        String origin = OriginPolicy.originOf(currentUrl);
        return !pending
            && g.loadId.equals(loadId)
            && g.navSeq == navSeq
            && g.origin.equals(origin)
            && scope.allows(currentUrl)
            && docToken(g.loadId) != null;
    }
}
