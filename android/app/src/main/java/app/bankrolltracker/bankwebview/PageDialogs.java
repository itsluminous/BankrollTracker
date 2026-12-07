package app.bankrolltracker.bankwebview;

import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Which page {@code alert()} the app accepts by itself during a login session: only a bank's known
 * informational notice, from that bank's own origin. Pure, so it is unit tested without a device.
 *
 * <p>An alert blocks the page's script, and with it every read the app makes, until it is
 * dismissed. PNB shows two notices around login, each with only an OK button: a list of security
 * notices ending "click on OK to proceed" (shown as the login completes) and a locker nomination
 * reminder (the logged-in dashboard's onload). Any other alert, and every {@code confirm()} and
 * {@code prompt()}, is left to the person (see BankWebViewController.Chrome); the app never
 * answers a question the bank asks.
 *
 * <p>A notice is recognised by its whole text (when it was captured verbatim) or by several of its
 * distinctive phrases, never by a generic line such as "click on OK to proceed" alone, which other
 * bank messages (a password expiry, a new-device or fraud warning) can end with as well.
 */
final class PageDialogs {

    /** One accepted notice. Texts are compared lower case with spaces collapsed. */
    static final class Notice {
        /** The whole text, when the notice was captured verbatim; null otherwise. */
        final String exact;
        /** Every one of these must appear. */
        final List<String> required;
        /** At least {@code minTopics} of these must appear too. */
        final List<String> topics;
        final int minTopics;

        private Notice(String exact, List<String> required, List<String> topics, int minTopics) {
            this.exact = exact;
            this.required = required;
            this.topics = topics;
            this.minTopics = minTopics;
        }

        static Notice exactly(String text) {
            return new Notice(normalise(text), Collections.<String>emptyList(), Collections.<String>emptyList(), 0);
        }

        /** Every {@code required} phrase, plus at least {@code minTopics} of the {@code topics}. */
        static Notice phrases(List<String> required, List<String> topics, int minTopics) {
            if (required.isEmpty() && minTopics < 1) throw new IllegalArgumentException("a notice needs a phrase");
            return new Notice(null, normaliseAll(required), normaliseAll(topics), minTopics);
        }

        private static List<String> normaliseAll(List<String> in) {
            List<String> out = new java.util.ArrayList<>();
            for (String s : in) out.add(normalise(s));
            return Collections.unmodifiableList(out);
        }

        boolean matches(String text) {
            if (exact != null) return exact.equals(text);
            for (String p : required) if (!text.contains(p)) return false;
            int n = 0;
            for (String t : topics) if (text.contains(t)) n++;
            return n >= minTopics;
        }
    }

    /** Longer text is never accepted (a notice is a few lines). */
    static final int MAX_LENGTH = 4000;

    static final String PNB_RETAIL = "https://iretail.pnb.bank.in";

    /**
     * PNB Retail's two notices. The locker reminder is its whole text from the logged-in dashboard's
     * own script (2026-12-07 capture). The notice list was seen but not captured verbatim: its OK
     * line plus all three topics the capture notes name (challenge questions, debit card, malware),
     * so a warning that names one or two of them and ends in the same OK line is shown instead.
     */
    static final PageDialogs BANKS = new PageDialogs(Collections.singletonMap(PNB_RETAIL, Arrays.asList(
        Notice.phrases(Collections.singletonList("click on ok to proceed"), Arrays.asList("challenge question", "debit card", "malware"), 3),
        Notice.exactly("If nomination is not registered in your locker Account, Please contact your branch to register nominee at the earliest: PNB"))));

    private final Map<String, List<Notice>> byOrigin;

    PageDialogs(Map<String, List<Notice>> byOrigin) {
        this.byOrigin = Collections.unmodifiableMap(new HashMap<>(byOrigin));
    }

    /** True when {@code message}, shown by a page of {@code origin}, is one of that origin's known notices. */
    boolean isKnownNotice(String origin, String message) {
        if (origin == null || message == null || message.length() > MAX_LENGTH) return false;
        List<Notice> notices = byOrigin.get(origin);
        if (notices == null) return false;
        String text = normalise(message);
        for (Notice n : notices) if (n.matches(text)) return true;
        return false;
    }

    static String normalise(String s) {
        return s.toLowerCase(Locale.ROOT).replaceAll("\\s+", " ").trim();
    }
}
