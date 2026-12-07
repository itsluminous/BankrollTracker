package com.itsluminous.bankroll.probe;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class ProbeUrlsTest {

    @Test
    public void defaultUrlIsHttpsAndLoadable() {
        assertTrue(ProbeUrls.DEFAULT_URL.startsWith("https://"));
        assertEquals(ProbeUrls.DEFAULT_URL, ProbeUrls.toLoadableUrl(ProbeUrls.DEFAULT_URL));
    }

    @Test
    public void acceptsHttpAndHttpsWithHost() {
        assertEquals("https://example.com", ProbeUrls.toLoadableUrl("  https://example.com  "));
        assertEquals("http://10.0.2.2:54399/probe-test.html",
            ProbeUrls.toLoadableUrl("http://10.0.2.2:54399/probe-test.html"));
        assertEquals("HTTPS://EXAMPLE.COM/", ProbeUrls.toLoadableUrl("HTTPS://EXAMPLE.COM/"));
    }

    @Test
    public void rejectsBlankAndNull() {
        assertNull(ProbeUrls.toLoadableUrl(null));
        assertNull(ProbeUrls.toLoadableUrl(""));
        assertNull(ProbeUrls.toLoadableUrl("   "));
    }

    @Test
    public void rejectsNonWebSchemes() {
        assertNull(ProbeUrls.toLoadableUrl("javascript:alert(1)"));
        assertNull(ProbeUrls.toLoadableUrl("file:///sdcard/x.html"));
        assertNull(ProbeUrls.toLoadableUrl("content://com.itsluminous.bankroll.fileprovider/x"));
        assertNull(ProbeUrls.toLoadableUrl("intent://scan/#Intent;scheme=zxing;end"));
        assertNull(ProbeUrls.toLoadableUrl("data:text/html,hi"));
    }

    @Test
    public void rejectsRelativeOrHostless() {
        assertNull(ProbeUrls.toLoadableUrl("example.com"));
        assertNull(ProbeUrls.toLoadableUrl("https://"));
        assertNull(ProbeUrls.toLoadableUrl("https:///path-only"));
        assertNull(ProbeUrls.toLoadableUrl("http://exa mple.com"));
    }

    @Test
    public void schemeCheck() {
        assertTrue(ProbeUrls.isWebScheme("https"));
        assertTrue(ProbeUrls.isWebScheme("HTTP"));
        assertFalse(ProbeUrls.isWebScheme("intent"));
        assertFalse(ProbeUrls.isWebScheme("javascript"));
        assertFalse(ProbeUrls.isWebScheme(null));
    }
}
