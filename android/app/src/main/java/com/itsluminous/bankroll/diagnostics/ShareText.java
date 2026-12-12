package com.itsluminous.bankroll.diagnostics;

import java.util.regex.Pattern;

/**
 * Checks for the refresh-log share sheet and the app facts the log carries. Pure Java, so the JVM
 * tests cover it. The text shared is exactly what the preview dialog showed: it is passed through
 * unchanged, and only refused when it is empty or too long for an Intent extra.
 */
public final class ShareText {
    /**
     * A refresh log is at most 64 KB as stored and its text about as long; 100,000 characters
     * (about 200 KB as UTF-16 in the Intent) stays far under Binder's 1 MB transaction limit.
     */
    public static final int MAX_CHARS = 100_000;
    public static final int MAX_TITLE_CHARS = 120;
    static final String BAD_ARGUMENT = "BAD_ARGUMENT";

    private static final Pattern VERSION = Pattern.compile("^\\d{1,4}(\\.\\d{1,4}){0,3}$");

    /** android.content.Intent.ACTION_SEND, EXTRA_TEXT and EXTRA_SUBJECT (their constant values). */
    public static final String ACTION_SEND = "android.intent.action.SEND";
    public static final String EXTRA_TEXT = "android.intent.extra.TEXT";
    public static final String EXTRA_SUBJECT = "android.intent.extra.SUBJECT";
    public static final String MIME_TYPE = "text/plain";

    /**
     * Everything the share Intent carries, as plain values the plugin applies one to one: the
     * action, the type, exactly two extras (the text unchanged and the subject), no component,
     * package or flag, and the chooser's title. So the JVM test pins down what leaves the app.
     */
    public static final class Spec {
        public final String action = ACTION_SEND;
        public final String type = MIME_TYPE;
        public final String text;
        public final String subject;
        public final String chooserTitle;

        Spec(String text, String title) {
            this.text = text;
            this.subject = title;
            this.chooserTitle = title;
        }
    }

    private ShareText() {
    }

    /** The share of `text`, or null when it cannot be shared (check). */
    public static Spec spec(String text, String title) {
        if (check(text) != null) return null;
        return new Spec(text, title(title, "Refresh log"));
    }

    /** Null when `text` can be shared, else the fixed code the call is rejected with. */
    public static String check(String text) {
        if (text == null || text.trim().isEmpty() || text.length() > MAX_CHARS) return BAD_ARGUMENT;
        return null;
    }

    /** The chooser's title: the given one when it is short and on one line, else the default. */
    public static String title(String title, String fallback) {
        if (title == null || title.isEmpty() || title.length() > MAX_TITLE_CHARS || title.indexOf('\n') >= 0 || title.indexOf('\r') >= 0) {
            return fallback;
        }
        return title;
    }

    /**
     * A version name as the log may carry it (1 to 4 dot-separated numbers), else null. A build's
     * version name or a WebView package version with a suffix ("131.0.6778.135-beta") is cut to its
     * leading numbers; anything else is dropped, so no free text from a package reaches the log.
     */
    public static String version(String raw) {
        if (raw == null) return null;
        int end = 0;
        while (end < raw.length() && (Character.isDigit(raw.charAt(end)) || raw.charAt(end) == '.')) end++;
        String v = raw.substring(0, end);
        while (v.endsWith(".")) v = v.substring(0, v.length() - 1);
        return VERSION.matcher(v).matches() ? v : null;
    }
}
