package com.itsluminous.bankroll.bankwebview;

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
 * name no profile has. The clear of a retired profile's cookies and web
 * storage is requested at once (it completes asynchronously, on a profile no
 * window uses). WebView cannot delete a profile it loaded in this process
 * ("Cannot delete in-use profile", even after every WebView using it was
 * destroyed), so no profile created in this process, by any instance, is
 * deleted or treated as a leftover here; retired profiles stay pending and
 * are deleted by the first {@link #begin()} of a later run, which deletes
 * every session profile it finds left on disk. A leftover that cannot be
 * deleted is cleared instead, stays pending and never stops a new session.
 * Only names with {@link #PREFIX} are ever cleared or deleted.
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
    /** What one app process knows, shared by every instance in it. */
    static final class ProcessState {
        /** Profiles loaded in this process: WebView will not delete them, and they are never leftovers here. */
        final Set<String> loaded = new HashSet<>();
        /** Retired profiles whose cookies and web storage must still be cleared. */
        final Set<String> needsClear = new LinkedHashSet<>();
    }

    private static final ProcessState THIS_PROCESS = new ProcessState();

    private final Set<String> loaded;
    private final Set<String> needsClear;
    private String current;
    private boolean sweptEarlierRuns;

    BankSessions(Store store) {
        this(store, () -> UUID.randomUUID().toString());
    }

    BankSessions(Store store, Supplier<String> ids) {
        this(store, ids, THIS_PROCESS);
    }

    /** Tests: a new ProcessState is a new run of the app. */
    BankSessions(Store store, Supplier<String> ids, ProcessState process) {
        this.store = store;
        this.ids = ids;
        this.loaded = process.loaded;
        this.needsClear = process.needsClear;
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
                // Another instance's profile in this process may be in use: never a leftover.
                if (n.startsWith(PREFIX) && !loaded.contains(n)) retired.add(n);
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
        loaded.add(name);
        try {
            store.create(name);
        } catch (RuntimeException e) {
            // It may exist half made: retired, so a later run deletes it.
            retired.add(name);
            throw e;
        }
        current = name;
        return name;
    }

    /** Ends the open session, if any (its windows must already be destroyed): clears its data, deletes what it can. */
    boolean end() {
        if (current != null) {
            retired.add(current);
            needsClear.add(current);
            current = null;
        }
        return sweep();
    }

    /**
     * Deletes every retired profile this process did not load, as far as WebView allows; empties
     * every retired profile that stays (clearing loads it, so it then waits for a later run, and a
     * clear that failed is tried again here). True when nothing is left to delete or clear now.
     */
    boolean sweep() {
        for (String n : new ArrayList<>(retired)) {
            if (loaded.contains(n)) continue;
            boolean deleted;
            try {
                deleted = store.delete(n);
            } catch (RuntimeException e) {
                deleted = false;
            }
            if (deleted) retired.remove(n);
            // A leftover that will not go may still hold an earlier login's data.
            else needsClear.add(n);
        }
        // Process-wide, so an earlier instance's failed clear is retried here too.
        for (String n : new ArrayList<>(needsClear)) {
            try {
                store.clear(n);
                needsClear.remove(n);
                loaded.add(n);
            } catch (RuntimeException e) {
                // Tried again at the next sweep; deleted by a later run.
            }
        }
        for (String n : retired) {
            if (!loaded.contains(n)) return false;
        }
        return needsClear.isEmpty();
    }
}
