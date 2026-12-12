package com.itsluminous.bankroll.bankwebview;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.Collections;
import java.util.Map;

import org.junit.Test;

public class DiagFactsTest {

    @Test
    public void blockedCarriesOnlyTheMaintenanceFlag() {
        Map<String, Object> m = DiagFacts.blocked(true);
        assertEquals(Collections.singleton("maintenance"), m.keySet());
        assertEquals(Boolean.TRUE, m.get("maintenance"));
        assertEquals(Boolean.FALSE, DiagFacts.blocked(false).get("maintenance"));
    }

    @Test
    public void netErrorCarriesOnlyAnErrorConstant() {
        assertEquals(-8, DiagFacts.netError(-8).get("code"));
        assertEquals(-16, DiagFacts.netError(-16).get("code"));
        assertEquals(-1, DiagFacts.netError(-1).get("code"));
        // Outside WebViewClient's ERROR_* range: reported as ERROR_UNKNOWN.
        assertEquals(-1, DiagFacts.netError(0).get("code"));
        assertEquals(-1, DiagFacts.netError(404).get("code"));
        assertEquals(-1, DiagFacts.netError(-17).get("code"));
        assertEquals(Collections.singleton("code"), DiagFacts.netError(-2).keySet());
    }

    @Test
    public void rendererGoneCarriesNothing() {
        assertTrue(DiagFacts.rendererGone().isEmpty());
    }
}
