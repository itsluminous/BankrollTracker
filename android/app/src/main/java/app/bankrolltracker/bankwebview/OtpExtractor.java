package app.bankrolltracker.bankwebview;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pulls the one-time code out of an SMS the person allowed the app to read.
 * The message itself is never kept, logged or returned: only the code is.
 */
public final class OtpExtractor {

    private static final Pattern CODE = Pattern.compile("(?<![0-9])([0-9]{4,8})(?![0-9])");

    private OtpExtractor() {}

    /**
     * The single 4-8 digit run in the message, or null when there is none or
     * more than one distinct candidate (amounts, account endings), so a wrong
     * number is never filled; the person types it instead.
     */
    public static String extract(CharSequence message) {
        if (message == null || message.length() > 2000) return null;
        Matcher m = CODE.matcher(message);
        String found = null;
        while (m.find()) {
            String c = m.group(1);
            if (found == null) {
                found = c;
            } else if (!found.equals(c)) {
                return null;
            }
        }
        return found;
    }

    /** Google Play services: the only package allowed to answer the consent request. */
    public static final String GMS_PACKAGE = "com.google.android.gms";
    private static final int FLAG_GRANT_READ_URI_PERMISSION = 0x00000001;
    private static final int FLAG_GRANT_WRITE_URI_PERMISSION = 0x00000002;
    private static final int FLAG_GRANT_PERSISTABLE_URI_PERMISSION = 0x00000040;
    private static final int FLAG_GRANT_PREFIX_URI_PERMISSION = 0x00000080;

    /**
     * The consent Intent arrives inside a broadcast; it is launched only when
     * it resolves to Play services and grants no URI access (the guidance in
     * the SMS User Consent docs against intent redirection).
     */
    public static boolean isSafeConsentIntent(String resolvedPackage, int flags) {
        int grants = FLAG_GRANT_READ_URI_PERMISSION | FLAG_GRANT_WRITE_URI_PERMISSION
            | FLAG_GRANT_PERSISTABLE_URI_PERMISSION | FLAG_GRANT_PREFIX_URI_PERMISSION;
        return GMS_PACKAGE.equals(resolvedPackage) && (flags & grants) == 0;
    }
}
