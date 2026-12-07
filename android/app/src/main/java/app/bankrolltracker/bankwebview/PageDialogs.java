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
 * dismissed. PNB shows two notices after login, each ending in an OK button and asking nothing:
 * a list of security notices ("click on OK to proceed") and a locker nomination reminder. Any
 * other alert, and every {@code confirm()} and {@code prompt()}, is left to the person (see
 * BankWebViewController.Chrome); the app never answers a question the bank asks.
 */
final class PageDialogs {

    /** One accepted notice: every phrase must appear in the alert text (lower case, spaces collapsed). */
    static final class Notice {
        final List<String> phrases;

        Notice(String... phrases) {
            this.phrases = Collections.unmodifiableList(Arrays.asList(phrases));
        }
    }

    /** Longer text is never accepted (a notice is a few lines). */
    static final int MAX_LENGTH = 4000;

    static final String PNB_RETAIL = "https://iretail.pnb.bank.in";

    /** PNB Retail's two post-login notices (2026-12-07 capture notes). */
    static final PageDialogs BANKS = new PageDialogs(Collections.singletonMap(PNB_RETAIL, Arrays.asList(
        new Notice("click on ok to proceed"),
        new Notice("locker", "nominat"))));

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
        for (Notice n : notices) {
            boolean all = true;
            for (String p : n.phrases) {
                if (!text.contains(p)) {
                    all = false;
                    break;
                }
            }
            if (all) return true;
        }
        return false;
    }

    static String normalise(String s) {
        return s.toLowerCase(Locale.ROOT).replaceAll("\\s+", " ").trim();
    }
}
