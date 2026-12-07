package com.itsluminous.bankroll.bankwebview;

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
    public void pnbsLockerReminderIsKnownWithoutItsExactText() {
        // Today's text, from the logged-in dashboard's own script (2026-12-07 capture).
        assertTrue(known("If nomination is not registered in your locker Account, Please contact your branch to register nominee at the earliest: PNB"));
        assertTrue(known("  If nomination is not registered in your  locker account, please contact your branch to register nominee at the earliest: PNB "));
        // The bank may reword it (kupraki): rewordings in a reminder's words still count.
        assertTrue(known("Dear Customer, please register a nominee for your Locker. Visit your branch at the earliest. - PNB"));
        assertTrue(known("Nomination not registered for your locker account. Please register the nominee at your branch."));
        assertTrue(known("Kindly register your nominee for your Safe Deposit Locker at the nearest branch: PNB"));
        assertTrue(known("If nomination is not yet registered for your locker, please register a nominee at your branch."));
        assertTrue(known("Please visit your branch at the earliest for the registration of a nominee for your locker: PNB"));
        assertTrue(known("Nominee registration is mandatory for your Safe Deposit Locker as per RBI guidelines. Please visit your branch at the earliest: PNB"));
        // A no-break space (&nbsp;) is a space.
        assertTrue(known("If nomination is not registered in your locker\u00A0Account, Please contact your branch to register nominee"));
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
        // Messages that report something happening, or ask for something else, are shown to the person.
        String[] shown = {
            "Your locker nomination request has been rejected. Contact branch.",
            "A nomination was added to your locker by another user.",
            "If nomination is not registered in your locker Account, Please contact your branch to register nominee at the earliest: PNB. Your locker is frozen.",
            "Your locker nominee was changed. If this was not you, contact your branch to register a complaint.",
            "Your locker nominee details were updated through Internet Banking. If this was not you, visit your branch immediately to register a complaint.",
            "Locker rent is due. Please contact your branch to register the payment and nominee.",
            "Rent for your locker is pending. Nominee please contact your branch to register payment.",
            "Suspicious access to your locker nomination. Contact your branch to register a complaint.",
            "Your locker nominee has visited the branch and accessed your locker today.",
            "Your locker nominee registration has been cancelled. Visit your branch.",
            "Locker access suspended pending KYC. Nominee please register at branch.",
            "A nominee was registered for your locker by someone else. Contact your branch.",
            "Your locker will be broken open as per RBI norms. Nominee please visit branch to register claim.",
            "Nominee registered successfully for your locker at your branch.",
            "Locker\u00A0rent is outstanding. Nominee please visit your branch to register payment.",
            "Your locker agreement expiry: nominee please visit branch to register renewal.",
            // Only words a reminder uses, yet a report or another message (delta review round 2).
            "Nominee registered for your locker at your branch.",
            "Your locker nomination registration is done through Internet Banking. If it is not you, please contact your branch at the earliest: PNB",
            "Your locker is not available. Please contact your branch at the earliest to register nominee.",
            "If nomination is not registered in your locker Account, Please contact your branch to register nominee at the earliest: PNB. Your locker is not available.",
            "Internet Banking and Mobile Banking are not available for your account. Please visit your branch to register nominee for locker.",
            // Only allowed words, yet a warning or another request (delta review round 3).
            "Dear Customer, a nominee registration is requested for your locker. If you have not requested registration of a nominee, please contact your branch at the earliest: PNB",
            "One of your account holders requested nominee registration for your locker. If not you, please contact your branch at the earliest: PNB",
            "The nominee registered for your locker is not the one you requested. Please visit your branch at the earliest to register the nominee: PNB",
            "Your locker account is not registered to you. If you are the account holder, please visit your branch at the earliest to register nomination: PNB",
            "Your locker is not safe. Please visit your branch at the earliest to register a nominee: PNB",
            "Dear Customer, as per RBI guidelines registration of your safe deposit locker is mandatory. Please visit your branch at the earliest with your nominee: PNB",
            "Dear Customer, please visit your nearest branch to register for a Safe Deposit Locker. Nominee registration is required: PNB",
            "Your locker is not registered with PNB as per RBI guidelines. Please contact your branch at the earliest to register the locker and nominee.",
            "Dear Customer, registration of your nominee for the locker is not possible. Please approach your branch at the earliest: PNB",
            "You are requested not to register a nominee for your locker: PNB",
            "Dear Customer, nominee registration for your locker is not required. Please do not visit your branch: PNB",
            "Please register a nominee for your locker at pnb\u2024bank\u2024in or your branch.",
            "Please register a nominee for your locker at pnb\uFF0Ebank\uFF0Ein or your branch.",
            // Round 4.
            "Dear Customer, a nominee registration for your Safe Deposit Locker is registered at your branch. Thanks and regards, PNB Team.",
            "Dear Customer, your Safe Deposit Locker is not registered with PNB. Please visit your branch at the earliest to register a nominee and the locker.",
            "Your locker is not registered in your PNB account. Kindly contact your branch at the earliest to register nominee.",
            "Dear Customer, please visit your nearest branch for registration of a Safe Deposit Locker. Nominee registration is required: PNB",
            "Please visit your branch at the earliest to deposit to your locker account and register a nominee: PNB",
            "Please register a nominee for your locker at pnb . bank . in or your branch.",
            "If nomination is not, please register a nominee for your locker at your branch.",
            // Round 5.
            "Dear Customer, as per RBI guidelines please visit your branch at the earliest to register your Safe Deposit Locker and register your nominee: PNB",
            "Please visit your branch at the earliest to register your account and register a nominee for your locker: PNB",
            "Please visit your branch to register, for a Safe Deposit Locker. Nominee registration is required: PNB",
            "Please register a nominee for your locker-registration at your branch: PNB",
            "Your locker nominee advised the PNB team to register a nomination in your account. Please contact your branch at the earliest: PNB",
            // Round 6.
            "Dear Customer, registration for a Safe Deposit Locker is mandatory. Please visit your nearest branch at the earliest. Nominee registration is required: PNB",
            "Dear Customer, your PNB account registration is required. Please visit your branch at the earliest to register a nominee for your locker.",
            "Dear Customer, your registration with PNB is required. Please visit your branch at the earliest to register a nominee for your locker.",
            "Dear Customer, nominee registration for your locker account is with PNB as per your nomination. Thanks and regards, PNB",
            "Dear Customer, a nominee registration for your locker is at your branch. Kindly contact your branch at the earliest: PNB",
            "Please register a nominee for your locker at pnb. bank. in or your branch.",
            // Round 7.
            "Dear Customer, a nominee visit to your safe deposit locker at your branch. Please register your nominee at the earliest: PNB",
            "Dear Customer, your nominee is required at your nearest branch at the earliest. Please register your nominee for your locker: PNB",
            "Your visit to your nearest branch is required at the earliest for your account. Please register a nominee for your locker: PNB",
            // A reminder in other words is shown too when it leaves these rules (fail-safe: the login
            // stops after the person taps OK; it is never accepted unseen).
            "If you do not have a nominee registered for your locker, please contact your branch to register one at the earliest: PNB",
            "If nomination is not registered in your locker A/c, please contact your branch to register nominee at the earliest: PNB",
            // Digits and addresses.
            "Locker due of 5000 is pending for your account. Please visit your branch at the earliest to register nominee.",
            "Please register a nominee for your locker at your branch or call 1800 180 2222.",
            "Please register a nominee for your locker at pnb.bank.in or your branch.",
            // Missing one of locker / nomination / registration.
            "Your locker nominee visited your branch.",
            "Please register for Internet Banking at your branch.",
            "Please register a nominee for your account at your branch.",
        };
        for (String t : shown) assertFalse(t, known(t));
        // Over 300 characters, every word allowed; at 300 or under the same words are accepted.
        StringBuilder b = new StringBuilder("Please register a nominee for your locker");
        while (b.length() <= 300) b.append(" please");
        assertFalse(known(b.toString()));
        assertTrue(known(b.substring(0, b.lastIndexOf(" please"))));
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
    public void aNoBreakSpaceInsideTheOkLineIsASpace() {
        assertTrue(known("Challenge Questions, Debit Card, Malware. Click on OK\u00A0to proceed."));
    }

    @Test
    public void aWordRuleNeedsEveryStemGroup() {
        PageDialogs d = new PageDialogs(Collections.singletonMap("https://a.example", Collections.singletonList(
            PageDialogs.Notice.words(new java.util.HashSet<>(Arrays.asList("alpha", "beta", "Gamma")),
                Arrays.asList(Arrays.asList("alpha"), Arrays.asList("Gamma")), null, null, 0))));
        assertTrue(d.isKnownNotice("https://a.example", "Alpha, GAMMA!"));
        assertFalse(d.isKnownNotice("https://a.example", "alpha beta"));
        assertFalse(d.isKnownNotice("https://a.example", "alpha gamma delta"));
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
