package com.itsluminous.bankroll.bankwebview;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pulls the one-time code out of an SMS the person allowed the app to read.
 * The message itself is never kept, logged or returned: only the code is.
 */
public final class OtpExtractor {

    private static final Pattern CODE = Pattern.compile("(?<![0-9A-Za-z])([0-9]{4,8})(?![0-9A-Za-z])");
    /**
     * Text just before a number that marks it as something else: an account or
     * card ending, an amount, a phone or reference number, or part of a date
     * or time ("05-12-2026", "10:30").
     */
    private static final Pattern NOT_A_CODE = Pattern.compile(
        "((?:^|[^a-z0-9])(x{2,}|a/c|acct|account|card|ending|ends with|rs|inr|amount|amt|call|tel|ph|ref|id|no)\\W{0,3}$)"
            + "|(\\*{2,}\\W{0,3}$)|(\u20b9\\s{0,2}$)|([0-9][-/.:]$)",
        Pattern.CASE_INSENSITIVE);
    /** Words that introduce the code. */
    private static final Pattern KEYWORD = Pattern.compile("(otp|one[- ]time|code|passcode|password|pin)", Pattern.CASE_INSENSITIVE);

    private OtpExtractor() {}

    /**
     * The one-time code in the message, or null when it is not clear which
     * number it is, so a wrong number is never filled; the person types it
     * instead. Numbers that follow "XX", "a/c", "ending", "Rs", "call" and
     * similar are skipped. If several distinct numbers remain, the one that
     * sits next to an OTP keyword (within 30 characters before or after it)
     * wins; otherwise null.
     */
    public static String extract(CharSequence message) {
        if (message == null || message.length() > 2000) return null;
        String text = message.toString();
        Matcher m = CODE.matcher(text);
        java.util.LinkedHashSet<String> all = new java.util.LinkedHashSet<>();
        java.util.LinkedHashSet<String> nearKeyword = new java.util.LinkedHashSet<>();
        while (m.find()) {
            String before = text.substring(Math.max(0, m.start() - 16), m.start());
            if (NOT_A_CODE.matcher(before).find()) continue;
            String c = m.group(1);
            all.add(c);
            String lead = text.substring(Math.max(0, m.start() - 30), m.start());
            String tail = text.substring(m.end(), Math.min(text.length(), m.end() + 30));
            if (KEYWORD.matcher(lead).find() || KEYWORD.matcher(tail).find()) nearKeyword.add(c);
        }
        if (all.size() == 1) return all.iterator().next();
        if (nearKeyword.size() == 1) return nearKeyword.iterator().next();
        return null;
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
