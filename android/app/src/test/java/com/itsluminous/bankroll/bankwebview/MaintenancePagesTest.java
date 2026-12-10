package com.itsluminous.bankroll.bankwebview;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

import org.junit.Test;

/** A bank's maintenance pages in its scope (OriginPolicy.of(origins, maintenancePages)). */
public class MaintenancePagesTest {

    private static final List<String> PNB = Arrays.asList("https://iretail.pnb.bank.in", "https://ibanking.pnb.bank.in");
    private static final String PAGE = "https://netbanking.netpnb.com/error/MaintenancePage.html";
    private static final OriginPolicy SCOPE = OriginPolicy.of(PNB, Collections.singletonList(PAGE));

    @Test
    public void matchesThePageOnOriginAndPathWhateverTheQuery() {
        assertTrue(SCOPE.isMaintenancePage(PAGE));
        assertTrue(SCOPE.isMaintenancePage(PAGE + "?from=iretail#top"));
        assertTrue(SCOPE.isMaintenancePage("https://NETBANKING.netpnb.com:443/error/MaintenancePage.html"));
    }

    @Test
    public void doesNotMatchAnythingElse() {
        assertFalse(SCOPE.isMaintenancePage("https://netbanking.netpnb.com/error/Other.html"));
        assertFalse(SCOPE.isMaintenancePage("https://netbanking.netpnb.com/error/maintenancepage.html"));
        // Only the exact page: a trailing slash is another path.
        assertFalse(SCOPE.isMaintenancePage(PAGE + "/"));
        assertFalse(SCOPE.isMaintenancePage("https://evil.example/error/MaintenancePage.html"));
        assertFalse(SCOPE.isMaintenancePage("http://netbanking.netpnb.com/error/MaintenancePage.html"));
        assertFalse(SCOPE.isMaintenancePage("about:blank"));
        assertFalse(SCOPE.isMaintenancePage(null));
        assertFalse(SCOPE.isMaintenancePage("not a url"));
    }

    @Test
    public void stillAllowsOnlyTheBankOrigins() {
        assertTrue(SCOPE.allows("https://iretail.pnb.bank.in/corp/AuthenticationController"));
        assertFalse(SCOPE.allows(PAGE));
    }

    @Test
    public void scopesWithoutPagesMatchNone() {
        assertFalse(OriginPolicy.of(PNB).isMaintenancePage(PAGE));
        assertFalse(OriginPolicy.NONE.isMaintenancePage(PAGE));
    }

    @Test
    public void refusesPagesThatAreNotOneExactHttpsPageOutsideTheOrigins() {
        String[] bad = {
            "http://netbanking.netpnb.com/error/MaintenancePage.html",
            "https://netbanking.netpnb.com/error/MaintenancePage.html?x=1",
            "https://netbanking.netpnb.com/error/MaintenancePage.html#x",
            "https://user@netbanking.netpnb.com/error/MaintenancePage.html",
            // Not written in canonical form (an upper-case host still matches at run time; see above).
            "https://NETBANKING.netpnb.com/error/MaintenancePage.html",
            "https://netbanking.netpnb.com",
            "https://iretail.pnb.bank.in/error/MaintenancePage.html",
            "javascript:alert(1)",
            "",
        };
        for (String b : bad) {
            try {
                OriginPolicy.of(PNB, Collections.singletonList(b));
                fail("accepted " + b);
            } catch (IllegalArgumentException expected) {
                // refused
            }
        }
    }

    @Test
    public void refusesTooManyPagesOrNone() {
        try {
            OriginPolicy.of(PNB, null);
            fail("accepted null");
        } catch (IllegalArgumentException expected) {
            // refused
        }
        List<String> many = Collections.nCopies(OriginPolicy.MAX_MAINTENANCE_PAGES + 1, PAGE);
        try {
            OriginPolicy.of(PNB, many);
            fail("accepted too many");
        } catch (IllegalArgumentException expected) {
            // refused
        }
    }
}
