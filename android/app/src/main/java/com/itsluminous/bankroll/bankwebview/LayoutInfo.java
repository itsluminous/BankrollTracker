package com.itsluminous.bankroll.bankwebview;

/**
 * Whether the bank is likely to serve its mobile or its desktop site, from
 * native facts only (no script): the WebView user agent and the width of the
 * bank view in dp (CSS px at the default zoom). Adapters still classify the
 * page itself; this is a hint for picking a flow before a page is read.
 */
public final class LayoutInfo {

    /** Narrower than this (in CSS px) counts as mobile, matching common bank breakpoints. */
    public static final int MOBILE_MAX_WIDTH = 768;

    public final String layout;
    public final boolean mobileUserAgent;
    public final int widthCssPx;
    public final int heightCssPx;

    private LayoutInfo(String layout, boolean mobileUserAgent, int widthCssPx, int heightCssPx) {
        this.layout = layout;
        this.mobileUserAgent = mobileUserAgent;
        this.widthCssPx = widthCssPx;
        this.heightCssPx = heightCssPx;
    }

    public static LayoutInfo of(String userAgent, int widthPx, int heightPx, float density) {
        float d = density > 0 ? density : 1f;
        int w = Math.round(widthPx / d);
        int h = Math.round(heightPx / d);
        boolean mobileUa = userAgent != null && userAgent.contains("Mobile");
        String layout = (mobileUa || w < MOBILE_MAX_WIDTH) ? "mobile" : "desktop";
        return new LayoutInfo(layout, mobileUa, w, h);
    }
}
