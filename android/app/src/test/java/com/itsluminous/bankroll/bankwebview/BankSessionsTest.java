package com.itsluminous.bankroll.bankwebview;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Deque;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

public class BankSessionsTest {

    /** An in-memory ProfileStore. A profile in `inUse` cannot be deleted, as with a live WebView. */
    private static class FakeStore implements BankSessions.Store {
        final Set<String> profiles = new LinkedHashSet<>(Collections.singletonList("Default"));
        final Set<String> inUse = new HashSet<>();
        final Set<String> cleared = new HashSet<>();
        final List<String> log = new ArrayList<>();

        @Override
        public List<String> names() {
            return new ArrayList<>(profiles);
        }

        @Override
        public void create(String name) {
            log.add("create " + name);
            assertTrue("a new session must get a profile that did not exist", profiles.add(name));
        }

        @Override
        public void clear(String name) {
            log.add("clear " + name);
            assertTrue("only session profiles are ever cleared", name.startsWith(BankSessions.PREFIX));
            cleared.add(name);
        }

        @Override
        public boolean delete(String name) {
            log.add("delete " + name);
            assertTrue("only session profiles are ever deleted", name.startsWith(BankSessions.PREFIX));
            if (inUse.contains(name)) return false;
            profiles.remove(name);
            return true;
        }
    }

    /** A new BankSessions in a new app process (its own set of profiles loaded in the process). */
    private static BankSessions sessions(FakeStore store, String... ids) {
        return inProcess(new BankSessions.ProcessState(), store, ids);
    }

    private static BankSessions inProcess(BankSessions.ProcessState process, FakeStore store, String... ids) {
        Deque<String> q = new ArrayDeque<>(Arrays.asList(ids));
        return new BankSessions(store, q::removeFirst, process);
    }

    @Test
    public void eachLoginGetsAProfileThatDidNotExistAndTheLastOneIsClearedFirst() {
        FakeStore store = new FakeStore();
        BankSessions s = sessions(store, "a", "b");
        assertEquals("bank-session-a", s.begin());
        assertEquals("bank-session-b", s.begin());
        // A profile loaded in this process is cleared, never deleted (WebView refuses).
        assertEquals(Arrays.asList("create bank-session-a", "clear bank-session-a", "create bank-session-b"), store.log);
        assertEquals("bank-session-b", s.current());
        assertEquals(Collections.singletonList("bank-session-a"), s.pending());
    }

    @Test
    public void aNameThatAlreadyExistsOrIsPendingIsNeverReused() {
        FakeStore store = new FakeStore();
        store.profiles.add("bank-session-x");
        store.inUse.add("bank-session-x");
        BankSessions s = sessions(store, "x", "y");
        // "x" is taken (left by an earlier run and still held), so the next id is used.
        assertEquals("bank-session-y", s.begin());
        assertEquals(Collections.singletonList("bank-session-x"), s.pending());
    }

    @Test
    public void theFirstLoginDeletesSessionProfilesLeftByAnEarlierRunButNothingElse() {
        FakeStore store = new FakeStore();
        store.profiles.addAll(Arrays.asList("bank-session-old1", "bank-session-old2", "SomethingElse"));
        BankSessions s = sessions(store, "n");
        s.begin();
        assertEquals(Arrays.asList("Default", "SomethingElse", "bank-session-n"), store.names());
        // Later logins do not list the store again for leftovers.
        store.profiles.add("bank-session-late");
        s.end();
        assertTrue(store.profiles.contains("bank-session-late"));
    }

    @Test
    public void aProfileWebViewWillNotDeleteYetIsClearedAtOnceAndDeletedNextRun() {
        FakeStore store = new FakeStore();
        BankSessions s = sessions(store, "a", "b");
        s.begin();
        // WebView keeps a profile it loaded in this process.
        store.inUse.add("bank-session-a");
        s.begin();
        assertTrue("login one's cookies and storage are gone before login two opens", store.cleared.contains("bank-session-a"));
        assertTrue(store.log.indexOf("clear bank-session-a") < store.log.indexOf("create bank-session-b"));
        assertEquals(Collections.singletonList("bank-session-a"), s.pending());
        // Next run: a new process, so the profile is no longer loaded.
        store.inUse.clear();
        BankSessions nextRun = sessions(store, "c");
        nextRun.begin();
        assertEquals(Arrays.asList("Default", "bank-session-c"), store.names());
    }

    @Test
    public void aLeftoverStillHeldIsClearedOnceAndLeftForALaterRun() {
        FakeStore store = new FakeStore();
        // Plugin re-created in the same process before this fix's process-wide tracking, say.
        store.profiles.add("bank-session-old");
        store.inUse.add("bank-session-old");
        BankSessions s = sessions(store, "a");
        s.begin();
        assertEquals(Collections.singletonList("bank-session-old"), s.pending());
        assertTrue(store.cleared.contains("bank-session-old"));
        // Clearing loaded it: no more delete attempts in this process.
        store.log.clear();
        assertTrue(s.sweep());
        assertEquals(Collections.<String>emptyList(), store.log);
        // A later run deletes it.
        store.inUse.clear();
        sessions(store, "b").begin();
        assertFalse(store.profiles.contains("bank-session-old"));
    }

    @Test
    public void aClearAnEarlierInstanceCouldNotFinishIsRetriedByTheNextOne() {
        int[] clears = new int[1];
        FakeStore store = new FakeStore() {
            @Override
            public void clear(String name) {
                if (++clears[0] == 1) {
                    log.add("clear " + name);
                    throw new RuntimeException("busy");
                }
                super.clear(name);
            }
        };
        BankSessions.ProcessState process = new BankSessions.ProcessState();
        BankSessions first = inProcess(process, store, "a");
        first.begin();
        assertFalse(first.end());
        assertFalse(store.cleared.contains("bank-session-a"));
        // The plugin is re-created in the same process (activity recreation).
        inProcess(process, store, "b").begin();
        assertTrue(store.cleared.contains("bank-session-a"));
    }

    @Test
    public void aClearThatFailsForTheEndedSessionIsTriedAgain() {
        int[] clears = new int[1];
        FakeStore store = new FakeStore() {
            @Override
            public void clear(String name) {
                if (++clears[0] == 1) {
                    log.add("clear " + name);
                    throw new RuntimeException("busy");
                }
                super.clear(name);
            }
        };
        BankSessions s = sessions(store, "a");
        s.begin();
        assertFalse(s.end());
        assertTrue(s.end());
        assertEquals(2, store.log.stream().filter("clear bank-session-a"::equals).count());
    }

    @Test
    public void aSecondInstanceInTheSameProcessNeverClearsOrDeletesTheFirstOnesProfiles() {
        FakeStore store = new FakeStore();
        BankSessions.ProcessState process = new BankSessions.ProcessState();
        BankSessions first = inProcess(process, store, "a");
        first.begin();
        store.inUse.add("bank-session-a");
        BankSessions second = inProcess(process, store, "b");
        second.begin();
        assertEquals("bank-session-a", first.current());
        assertFalse(store.log.contains("clear bank-session-a"));
        assertFalse(store.log.contains("delete bank-session-a"));
        assertTrue(second.pending().isEmpty());
    }

    @Test
    public void aLeftoverWhoseClearThrowsIsClearedAgainAtTheNextSweep() {
        int[] clears = new int[1];
        FakeStore store = new FakeStore() {
            @Override
            public boolean delete(String name) {
                return false;
            }

            @Override
            public void clear(String name) {
                if (++clears[0] == 1) {
                    log.add("clear " + name);
                    throw new RuntimeException("busy");
                }
                super.clear(name);
            }
        };
        store.profiles.add("bank-session-old");
        BankSessions s = sessions(store, "a");
        s.begin();
        s.sweep();
        s.sweep();
        assertEquals(2, store.log.stream().filter("clear bank-session-old"::equals).count());
    }

    @Test
    public void aLeftoverWhoseDeleteThrowsNeverStopsANewSession() {
        FakeStore store = new FakeStore() {
            @Override
            public boolean delete(String name) {
                if (name.equals("bank-session-bad")) throw new RuntimeException("provider error");
                return super.delete(name);
            }
        };
        store.profiles.addAll(Arrays.asList("bank-session-bad", "bank-session-ok"));
        BankSessions s = sessions(store, "a", "b");
        assertEquals("bank-session-a", s.begin());
        assertEquals("bank-session-b", s.begin());
        assertFalse(store.profiles.contains("bank-session-ok"));
        assertTrue(s.pending().contains("bank-session-bad"));
        // It may hold an earlier login's data, so it is emptied, once.
        assertEquals(1, store.log.stream().filter("clear bank-session-bad"::equals).count());
    }

    @Test
    public void aProfileWhoseCreationFailsIsRetiredAndNoSessionIsOpen() {
        FakeStore store = new FakeStore() {
            @Override
            public void create(String name) {
                super.create(name);
                throw new RuntimeException("half made");
            }
        };
        BankSessions s = sessions(store, "a");
        try {
            s.begin();
            org.junit.Assert.fail("begin must fail");
        } catch (RuntimeException expected) {
            // fine
        }
        assertNull(s.current());
        assertEquals(Collections.singletonList("bank-session-a"), s.pending());
    }

    @Test
    public void endingTheSessionClearsItsProfileAndLeavesNoneOpen() {
        FakeStore store = new FakeStore();
        BankSessions s = sessions(store, "a");
        s.begin();
        // As on a device: WebView keeps the loaded profile until the process ends.
        store.inUse.add("bank-session-a");
        assertTrue(s.end());
        assertTrue(store.cleared.contains("bank-session-a"));
        assertNull(s.current());
        assertEquals(Collections.singletonList("bank-session-a"), s.pending());
        // Ending again clears nothing more, and a profile this process loaded is never deleted here.
        store.log.clear();
        assertTrue(s.end());
        assertEquals(Collections.<String>emptyList(), store.log);
    }
}
