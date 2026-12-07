package com.itsluminous.bankroll.bankwebview;

/**
 * How far apart the colours of a crop are, channel by channel. A crop whose every pixel lies
 * within {@link #MAX_SPREAD} of the others in red, green and blue holds no picture: the page
 * drew nothing there (a background, an image not drawn, or the wrong place). A CAPTCHA always
 * has characters that stand out from its background, so it is far wider than that.
 */
final class ColourRange {

    /** Largest difference in any one channel (0-255) that still counts as a single colour. */
    static final int MAX_SPREAD = 16;

    private int minR = 255;
    private int minG = 255;
    private int minB = 255;
    private int maxR = 0;
    private int maxG = 0;
    private int maxB = 0;
    private long count;

    /** Adds the first n ARGB pixels of px. Alpha is ignored: crops are drawn over opaque white. */
    void add(int[] px, int n) {
        n = Math.max(0, Math.min(n, px.length));
        for (int i = 0; i < n; i++) {
            int p = px[i];
            int r = (p >> 16) & 0xff;
            int g = (p >> 8) & 0xff;
            int b = p & 0xff;
            if (r < minR) minR = r;
            if (r > maxR) maxR = r;
            if (g < minG) minG = g;
            if (g > maxG) maxG = g;
            if (b < minB) minB = b;
            if (b > maxB) maxB = b;
        }
        count += n;
    }

    /** True when no pixel was added, or all of them are one colour within MAX_SPREAD. */
    boolean isUniform() {
        if (count == 0) return true;
        return maxR - minR <= MAX_SPREAD && maxG - minG <= MAX_SPREAD && maxB - minB <= MAX_SPREAD;
    }
}
