package app.bankrolltracker.bankwebview;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.Supplier;

/**
 * One WebView profile per bank login session. A profile has its own cookie
 * jar, web storage (localStorage, IndexedDB), cache and service workers, so a
 * new session starts with none of an earlier login's data, and the app's own
 * WebView (the default profile, which holds the app's Supabase session) is
 * never touched.
 *
 * {@link #begin()} retires the current session and creates a profile under a
 * name no profile has. A retired profile has its cookies and web storage
 * cleared at once. WebView cannot delete a profile it loaded in this process
 * ("Cannot delete in-use profile", even after every WebView using it was
 * destroyed), so retired profiles stay pending and are deleted by the first
 * {@link #begin()} of a later run, together with any other session profile
 * left on disk. Only names with {@link #PREFIX} are ever cleared or deleted.
 *
 * Pure Java (no android.*), so it runs in JVM unit tests. Main thread only.
 */
final class BankSessions {

    static final String PREFIX = "bank-session-";

    /** The profile operations this class needs (ProfileStore on a device). */
    interface Store {
        List<String> names();

        void create(String name);

        /** Deletes the profile's cookies and web storage (it stays usable and on disk). */
        void clear(String name);

        /** Deletes the profile. Returns false, and changes nothing, while a WebView still uses it. */
        boolean delete(String name);
    }

    private final Store store;
    private final Supplier<String> ids;
    private final Set<String> retired = new LinkedHashSet<>();
    private String current;
    private boolean sweptEarlierRuns;

    BankSessions(Store store) {
        this(store, () -> UUID.randomUUID().toString());
    }

    BankSessions(Store store, Supplier<String> ids) {
        this.store = store;
        this.ids = ids;
    }

    /** The profile name of the open session, or null when none is open. */
    String current() {
        return current;
    }

    /** Session profiles waiting to be deleted. */
    List<String> pending() {
        return new ArrayList<>(retired);
    }

    /**
     * Ends the open session (its windows must already be destroyed) and starts
     * a new one in a profile that did not exist before this call.
     */
    String begin() {
        if (!sweptEarlierRuns) {
            for (String n : store.names()) {
                if (n.startsWith(PREFIX)) retired.add(n);
            }
            sweptEarlierRuns = true;
        }
        end();
        Set<String> taken = new HashSet<>(store.names());
        taken.addAll(retired);
        String name;
        do {
            name = PREFIX + ids.get();
        } while (taken.contains(name));
        store.create(name);
        current = name;
        return name;
    }

    /** Ends the open session, if any (its windows must already be destroyed): clears its data, deletes what it can. */
    boolean end() {
        if (current != null) {
            String done = current;
            current = null;
            retired.add(done);
            store.clear(done);
        }
        return sweep();
    }

    /** Deletes every retired profile no WebView uses any more. True when none is left pending. */
    boolean sweep() {
        for (String n : new ArrayList<>(retired)) {
            if (store.delete(n)) retired.remove(n);
        }
        return retired.isEmpty();
    }
}
