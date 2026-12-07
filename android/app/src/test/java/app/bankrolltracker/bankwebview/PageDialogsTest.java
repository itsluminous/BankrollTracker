package app.bankrolltracker.bankwebview;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Arrays;
import java.util.Collections;

import org.junit.Test;

public class PageDialogsTest {

    private static final String PNB = PageDialogs.PNB_RETAIL;

    private static boolean known(String text) {
        return PageDialogs.BANKS.isKnownNotice(PNB, text);
    }

    @Test
    public void pnbsNoticeListIsKnown() {
        // The shape of PNB's notice list (capture notes): numbered notices on its topics, then the OK line.
        assertTrue(known("Dear Customer,\n1. Enroll for Challenge Questions.\n2. Block your Debit Card if lost.\n"
            + "3. Beware of malware.\n\nPlease click   on OK to proceed."));
        // Two of the three topics are not: a fraud warning can name two and end in the same OK line.
        assertFalse(known("Malware detected on your device. Your Debit Card has been blocked. Click on OK to proceed."));
    }

    @Test
    public void pnbsLockerReminderIsKnownByItsWholeText() {
        // Its text from the logged-in dashboard's own script (2026-12-07 capture).
        assertTrue(known("If nomination is not registered in your locker Account, Please contact your branch to register nominee at the earliest: PNB"));
        assertTrue(known("  If nomination is not registered in your  locker account, please contact your branch to register nominee at the earliest: PNB "));
    }

    @Test
    public void otherPnbMessagesEndingInTheOkLineAreNot() {
        // The independent review's probes: Finacle ends many messages with the same OK line.
        assertFalse(known("Your password will expire in 2 days. Please change it. Click on OK to proceed."));
        assertFalse(known("You have logged in from a new device. If this was not you, call 1800. Click on OK to proceed."));
        assertFalse(known("Your daily transfer limit has been increased to 10,00,000. Click on OK to proceed."));
        assertFalse(known("Warning: do NOT click on OK to proceed if you did not initiate this transaction"));
        // One topic word is not enough.
        assertFalse(known("Malware was found on your device. Click on OK to proceed."));
    }

    @Test
    public void otherLockerMessagesAreNot() {
        assertFalse(known("Your locker nomination request has been rejected. Contact branch."));
        assertFalse(known("A nomination was added to your locker by another user."));
        assertFalse(known("If nomination is not registered in your locker Account, Please contact your branch to register nominee at the earliest: PNB. Your locker is frozen."));
    }

    @Test
    public void anyOtherAlertIsNot() {
        assertFalse(known("Your account is locked. Contact your branch."));
        assertFalse(known("Invalid password"));
        assertFalse(known(""));
        assertFalse(known(null));
    }

    @Test
    public void theNoticeCountsOnlyFromItsOwnBank() {
        String text = "Challenge Questions, Debit Card, malware. Click on OK to proceed.";
        assertTrue(PageDialogs.BANKS.isKnownNotice(PNB, text));
        assertFalse(PageDialogs.BANKS.isKnownNotice("https://ibanking.pnb.bank.in", text));
        assertFalse(PageDialogs.BANKS.isKnownNotice("https://netbanking.hdfcbank.com", text));
        assertFalse(PageDialogs.BANKS.isKnownNotice("https://iretail.pnb.bank.in.example.com", text));
        assertFalse(PageDialogs.BANKS.isKnownNotice(null, text));
    }

    @Test
    public void overlongTextIsNotAccepted() {
        char[] pad = new char[PageDialogs.MAX_LENGTH];
        Arrays.fill(pad, 'x');
        assertFalse(known(new String(pad) + " challenge question, debit card, malware. click on OK to proceed"));
    }

    @Test
    public void everyRequiredPhraseAndEnoughTopicsMustAppear() {
        // Phrases are compared as normalised too, whatever case they are written in.
        PageDialogs d = new PageDialogs(Collections.singletonMap("https://a.example", Collections.singletonList(
            PageDialogs.Notice.phrases(Collections.singletonList("First"), Arrays.asList("x", "Y", "z"), 2))));
        assertTrue(d.isKnownNotice("https://a.example", "FIRST then y and z"));
        assertFalse(d.isKnownNotice("https://a.example", "first and y only"));
        assertFalse(d.isKnownNotice("https://a.example", "x y z without the other"));
    }
}
