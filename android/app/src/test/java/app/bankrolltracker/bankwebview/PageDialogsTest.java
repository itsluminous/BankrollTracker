package app.bankrolltracker.bankwebview;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.Collections;

import org.junit.Test;

public class PageDialogsTest {

    private static final String PNB = PageDialogs.PNB_RETAIL;

    @Test
    public void pnbsNoticeListIsKnown() {
        // The shape of PNB's post-login notice list: several numbered notices, then the OK line.
        String text = "Dear Customer,\n1. Never share your password or OTP.\n2. Beware of malware.\n\n"
            + "Please click   on OK to proceed.";
        assertTrue(PageDialogs.BANKS.isKnownNotice(PNB, text));
    }

    @Test
    public void pnbsLockerNominationReminderIsKnown() {
        assertTrue(PageDialogs.BANKS.isKnownNotice(PNB, "Dear Customer, please register the Nomination for your LOCKER."));
    }

    @Test
    public void anyOtherAlertIsNot() {
        assertFalse(PageDialogs.BANKS.isKnownNotice(PNB, "Your account is locked. Contact your branch."));
        assertFalse(PageDialogs.BANKS.isKnownNotice(PNB, "Invalid password"));
        assertFalse(PageDialogs.BANKS.isKnownNotice(PNB, "Locker rent is due"));
        assertFalse(PageDialogs.BANKS.isKnownNotice(PNB, ""));
        assertFalse(PageDialogs.BANKS.isKnownNotice(PNB, null));
    }

    @Test
    public void theNoticeCountsOnlyFromItsOwnBank() {
        String text = "Dear customer, click on OK to proceed.";
        assertFalse(PageDialogs.BANKS.isKnownNotice("https://ibanking.pnb.bank.in", text));
        assertFalse(PageDialogs.BANKS.isKnownNotice("https://netbanking.hdfcbank.com", text));
        assertFalse(PageDialogs.BANKS.isKnownNotice("https://iretail.pnb.bank.in.example.com", text));
        assertFalse(PageDialogs.BANKS.isKnownNotice(null, text));
    }

    @Test
    public void overlongTextIsNotAccepted() {
        char[] pad = new char[PageDialogs.MAX_LENGTH];
        Arrays.fill(pad, 'x');
        assertFalse(PageDialogs.BANKS.isKnownNotice(PNB, new String(pad) + " click on OK to proceed"));
    }

    @Test
    public void everyPhraseOfANoticeMustAppear() {
        PageDialogs d = new PageDialogs(Collections.singletonMap("https://a.example",
            Collections.singletonList(new PageDialogs.Notice("first", "second"))));
        assertTrue(d.isKnownNotice("https://a.example", "Second, then FIRST"));
        assertFalse(d.isKnownNotice("https://a.example", "first only"));
    }
}
