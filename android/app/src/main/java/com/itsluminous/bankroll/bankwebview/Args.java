package com.itsluminous.bankroll.bankwebview;

import java.util.ArrayList;
import java.util.List;

/** Checks on arguments that arrive over the bridge. Messages never echo the argument. */
public final class Args {

    public static final int MAX_SELECTOR = 512;
    public static final int MAX_VALUE = 256;
    public static final int MAX_BLOCKERS = 16;
    /** The engine's longest wait is the 5-minute window for a person. */
    public static final long MAX_TIMEOUT_MS = 5 * 60 * 1000L;

    private Args() {}

    /** Thrown for a bad argument; its message is a fixed code. */
    public static final class BadArgument extends Exception {
        public BadArgument() {
            super(Codes.BAD_ARGUMENT);
        }
    }

    public static String selector(String s) throws BadArgument {
        if (s == null || s.trim().isEmpty() || s.length() > MAX_SELECTOR) throw new BadArgument();
        return s;
    }

    public static String value(String v) throws BadArgument {
        if (v == null || v.length() > MAX_VALUE) throw new BadArgument();
        return v;
    }

    public static List<String> blockers(List<String> in) throws BadArgument {
        List<String> out = new ArrayList<>();
        if (in == null) return out;
        if (in.size() > MAX_BLOCKERS) throw new BadArgument();
        for (String b : in) out.add(selector(b));
        return out;
    }

    /** The most characters a filled-field wait may ask for (a CAPTCHA or OTP is a few). */
    public static final int MAX_MIN_LENGTH = 64;

    public static int minLength(Integer n) throws BadArgument {
        if (n == null || n < 1 || n > MAX_MIN_LENGTH) throw new BadArgument();
        return n;
    }

    public static long timeout(long ms) {
        if (ms < 0) return 0;
        return Math.min(ms, MAX_TIMEOUT_MS);
    }

    /**
     * Where the bank page lies relative to its clipped container, in CSS px:
     * offsets 0 or less (the part cut off above or left), size at least 1.
     */
    public static int[] page(double offsetX, double offsetY, double w, double h) throws BadArgument {
        double[] all = {offsetX, offsetY, w, h};
        for (double d : all) {
            if (Double.isNaN(d) || Double.isInfinite(d) || d < -100_000 || d > 100_000) throw new BadArgument();
        }
        if (offsetX > 0 || offsetY > 0 || w < 1 || h < 1) throw new BadArgument();
        return new int[] {(int) Math.round(offsetX), (int) Math.round(offsetY), (int) Math.round(w), (int) Math.round(h)};
    }

    /** A rectangle in CSS px of the app's WebView; width and height at least 1. */
    public static int[] rect(double x, double y, double w, double h) throws BadArgument {
        double[] all = {x, y, w, h};
        for (double d : all) {
            if (Double.isNaN(d) || Double.isInfinite(d) || d < 0 || d > 100_000) throw new BadArgument();
        }
        if (w < 1 || h < 1) throw new BadArgument();
        return new int[] {(int) Math.round(x), (int) Math.round(y), (int) Math.round(w), (int) Math.round(h)};
    }
}
