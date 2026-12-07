package com.itsluminous.bankroll.bankwebview;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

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
 * <p>A notice is not matched by its exact text, because the bank may reword it (kupraki,
 * 2026-12-07), and never by a generic line such as "click on OK to proceed" alone, which other bank
 * messages (a password expiry, a new-device or fraud warning) end with as well. The locker reminder
 * is matched by its words: every word must be one a nomination reminder uses, it must say
 * "register (a) nominee" or "nominee registration" in that order, "not" and "registered" may only
 * say a nomination is not (yet) registered, and it may hold no digit, address or unusual sign. A reworded reminder
 * still counts, while any other word (accessed, cancelled, rent, available, you, requested, ...)
 * shows the message to the person. A rewording outside these rules (a possessive, "A/c", a word
 * not listed) also stops that login after the person taps OK: it is never accepted unseen.
 */
final class PageDialogs {

    /** One accepted notice. Texts are compared lower case with all whitespace collapsed. */
    static final class Notice {
        /** Phrase rule: every one of these must appear. */
        final List<String> required;
        /** Phrase rule: at least {@code minTopics} of these must appear too. */
        final List<String> topics;
        final int minTopics;
        /** Word rule (null for a phrase rule): every word of the text must be in it. */
        final Set<String> vocabulary;
        /** Word rule: each group must have one of its words in the text. */
        final List<List<String>> needed;
        /** Word rule: the text must contain a match of this, and none of {@code refuse}. */
        final Pattern must;
        final Pattern refuse;
        /** Longer text is not this notice (0: only the global MAX_LENGTH). */
        final int maxLength;

        private Notice(List<String> required, List<String> topics, int minTopics, Set<String> vocabulary,
                List<List<String>> needed, Pattern must, Pattern refuse, int maxLength) {
            this.required = required;
            this.topics = topics;
            this.minTopics = minTopics;
            this.vocabulary = vocabulary;
            this.needed = needed;
            this.must = must;
            this.refuse = refuse;
            this.maxLength = maxLength;
        }

        /** Every {@code required} phrase, plus at least {@code minTopics} of the {@code topics}. */
        static Notice phrases(List<String> required, List<String> topics, int minTopics) {
            if (required.isEmpty() && minTopics < 1) throw new IllegalArgumentException("a notice needs a phrase");
            return new Notice(normaliseAll(required), normaliseAll(topics), minTopics, null,
                Collections.<List<String>>emptyList(), null, null, 0);
        }

        /**
         * Every word of the text is in {@code vocabulary}, each group of {@code needed} has one of
         * its words in the text, the text matches {@code must} and not {@code refuse} (either may be
         * null), it has only letters, spaces and plain punctuation (no digit, no address), and it is
         * at most {@code maxLength} long.
         */
        static Notice words(Set<String> vocabulary, List<List<String>> needed, Pattern must, Pattern refuse, int maxLength) {
            if (needed.isEmpty()) throw new IllegalArgumentException("a notice needs a word");
            Set<String> v = new HashSet<>();
            for (String w : vocabulary) v.add(normalise(w));
            List<List<String>> g = new ArrayList<>();
            for (List<String> group : needed) g.add(normaliseAll(group));
            return new Notice(Collections.<String>emptyList(), Collections.<String>emptyList(), 0,
                Collections.unmodifiableSet(v), Collections.unmodifiableList(g), must, refuse, maxLength);
        }

        private static List<String> normaliseAll(List<String> in) {
            List<String> out = new ArrayList<>();
            for (String s : in) out.add(normalise(s));
            return Collections.unmodifiableList(out);
        }

        boolean matches(String text) {
            if (maxLength > 0 && text.length() > maxLength) return false;
            if (vocabulary != null) return wordsMatch(text);
            for (String p : required) if (!text.contains(p)) return false;
            int n = 0;
            for (String t : topics) if (text.contains(t)) n++;
            return n >= minTopics;
        }

        private boolean wordsMatch(String text) {
            // A number (an amount, a phone, a date), an address or any unusual sign is not in a reminder.
            if (!PLAIN.matcher(text).matches() || ADDRESS.matcher(text).find()) return false;
            List<String> words = new ArrayList<>();
            Matcher m = WORD.matcher(text);
            while (m.find()) words.add(m.group());
            if (words.isEmpty()) return false;
            // The phrase rules see the words alone, one space apart: punctuation between two words
            // ("register, for") cannot split a refused phrase.
            StringBuilder sb = new StringBuilder();
            for (String w : words) {
                if (sb.length() > 0) sb.append(' ');
                sb.append(w);
            }
            String joined = sb.toString();
            if (must != null && !must.matcher(joined).find()) return false;
            if (refuse != null && refuse.matcher(joined).find()) return false;
            for (String w : words) if (!vocabulary.contains(w)) return false;
            for (List<String> group : needed) {
                boolean met = false;
                for (String w : group) {
                    if (words.contains(w)) {
                        met = true;
                        break;
                    }
                }
                if (!met) return false;
            }
            return true;
        }
    }

    /** A word: letters only. A digit, an apostrophe or any other mark ends it and is ignored. */
    private static final Pattern WORD = Pattern.compile("\\p{L}+");
    /** Letters, spaces and plain punctuation only: no digit, no @, /, dot leader or full-width sign. */
    private static final Pattern PLAIN = Pattern.compile("[\\p{L} ,.:;!?'()\\-]*");
    /**
     * A web address: a dot not followed by a space or the end, a dot after a space ("pnb . bank"), or
     * one word between dots ("pnb. bank. in"). A one-word sentence such as "Thanks." between two
     * dots is refused too (fail-safe: shown to the person).
     */
    private static final Pattern ADDRESS = Pattern.compile("\\.(?! |$)| \\.|\\. ?\\p{L}+ ?\\.");

    /** Longer text is never accepted (a notice is a few lines). */
    static final int MAX_LENGTH = 4000;

    static final String PNB_RETAIL = "https://iretail.pnb.bank.in";

    /**
     * Every word a locker nomination reminder may use. Today's text (dashboard script, 2026-12-07):
     * "If nomination is not registered in your locker Account, Please contact your branch to
     * register nominee at the earliest: PNB". Words that would report something happening (added,
     * changed, accessed, cancelled, rejected, was, has, been, this, rent, ...) are deliberately not
     * here: a message with one of them is shown to the person.
     */
    static final Set<String> LOCKER_WORDS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        "if", "nomination", "nominations", "nominee", "nominees", "is", "not", "yet", "registered", "register",
        "registration", "in", "your", "locker", "lockers", "safe", "deposit", "account", "accounts", "please",
        "kindly", "contact", "visit", "approach", "branch", "nearest", "at", "the", "earliest", "soon", "as",
        "pnb", "punjab", "national", "bank", "dear", "customer", "customers", "sir", "madam", "to", "a", "an",
        "for", "of", "or", "and", "with", "mandatory", "required", "rbi", "guidelines", "per",
        "thanks", "regards")));

    /** It asks to register a nominee: "register (a/the/your) nominee", "nominee registration", "registration of ... nominee". */
    static final Pattern LOCKER_MUST = Pattern.compile(
        "\\bregister (?:a |the |your )?nomin|\\bnomin(?:ee|ees|ation|ations) registration\\b|\\bregistration of (?:a |the |your )?nomin");

    /**
     * Refused even in allowed words:
     * - "not" except a nomination's "not (yet) registered" (never a locker or account "not ...");
     * - "registered" except after that "not (yet)" (a report that a nominee was registered);
     * - registering anything but a nominee ("register your locker", "register for", "for
     *   registration", "registration of your locker", "locker registration");
     * - "deposit" except in "safe deposit" (deposit money);
     * - "registration" except a nominee's ("nominee registration", "registration of a nominee");
     * - "is" except in "is not (yet) registered" and a registration's or nomination's "is mandatory"
     *   or "is required" (no report of a state, no other thing required);
     * - "visit", "contact", "approach" except as a request ("visit your/the ..."), not a noun.
     */
    static final Pattern LOCKER_REFUSE = Pattern.compile(alternatives(
        "(?<!\\bnomination is |\\bnominee is |\\bnomination |\\bnominee )\\bnot\\b",
        "\\bnot\\b(?! (?:yet )?registered\\b)",
        "(?<!\\bnot |\\bnot yet )\\bregistered\\b",
        "\\bregister\\b(?! (?:a |the |your )?nomin)", "\\bfor registration\\b",
        "\\bregistration of (?!(?:a |the |your )?nomin)", "\\blockers? registration\\b",
        "(?<!\\bsafe )\\bdeposit\\b",
        "(?<!\\bnominee |\\bnominees |\\bnomination |\\bnominations )\\bregistration\\b(?! of (?:a |the |your )?nomin)",
        "\\bis\\b(?! (?:not|mandatory|required)\\b)",
        "(?<!\\bregistration |\\bnomination )\\bis (?:mandatory|required)\\b",
        "\\b(?:visit|contact|approach)\\b(?! (?:your|the) )"));

    private static String alternatives(String... a) {
        StringBuilder sb = new StringBuilder();
        for (String x : a) {
            if (sb.length() > 0) sb.append('|');
            sb.append(x);
        }
        return sb.toString();
    }

    /**
     * PNB Retail's two notices, never matched by exact text (kupraki):
     * - The locker reminder: only LOCKER_WORDS, with "locker", a nomination word and a
     *   registration word, LOCKER_MUST and not LOCKER_REFUSE, plain text, at most 300 characters.
     * - The notice list (not captured verbatim): its OK line plus all three topics the capture
     *   notes name (challenge questions, debit card, malware), so a warning that names one or two
     *   of them and ends in the same OK line is shown instead.
     */
    static final PageDialogs BANKS = new PageDialogs(Collections.singletonMap(PNB_RETAIL, Arrays.asList(
        Notice.phrases(Collections.singletonList("click on ok to proceed"), Arrays.asList("challenge question", "debit card", "malware"), 3),
        // The nomination and registration groups repeat LOCKER_MUST's words, as a plain second check.
        Notice.words(LOCKER_WORDS, Arrays.asList(Arrays.asList("locker", "lockers"),
            Arrays.asList("nominee", "nominees", "nomination", "nominations"), Arrays.asList("register", "registration")),
            LOCKER_MUST, LOCKER_REFUSE, 300))));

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

    /** Lower case; every run of whitespace, including no-break and other Unicode spaces, becomes one space. */
    static String normalise(String s) {
        return s.toLowerCase(Locale.ROOT).replaceAll("[\\s\\p{Z}]+", " ").trim();
    }
}
