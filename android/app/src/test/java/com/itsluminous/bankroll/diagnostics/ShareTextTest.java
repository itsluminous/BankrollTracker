package com.itsluminous.bankroll.diagnostics;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;

import org.junit.Test;

public class ShareTextTest {

    @Test
    public void sharesAnyNonEmptyTextUpToTheLimit() {
        assertNull(ShareText.check("Balance Tracker refresh log (format 1)\nRun ..."));
        StringBuilder max = new StringBuilder();
        for (int i = 0; i < ShareText.MAX_CHARS; i++) max.append('a');
        assertNull(ShareText.check(max.toString()));
    }

    @Test
    public void refusesMissingBlankOrOversizedText() {
        assertEquals("BAD_ARGUMENT", ShareText.check(null));
        assertEquals("BAD_ARGUMENT", ShareText.check(""));
        assertEquals("BAD_ARGUMENT", ShareText.check("  \n "));
        StringBuilder over = new StringBuilder();
        for (int i = 0; i <= ShareText.MAX_CHARS; i++) over.append('a');
        assertEquals("BAD_ARGUMENT", ShareText.check(over.toString()));
    }

    @Test
    public void keepsAShortOneLineTitleElseTheDefault() {
        assertEquals("Refresh log · Sat 12 Dec, 09:14", ShareText.title("Refresh log · Sat 12 Dec, 09:14", "Refresh log"));
        assertEquals("Refresh log", ShareText.title(null, "Refresh log"));
        assertEquals("Refresh log", ShareText.title("", "Refresh log"));
        assertEquals("Refresh log", ShareText.title("two\nlines", "Refresh log"));
        StringBuilder long_ = new StringBuilder();
        for (int i = 0; i <= ShareText.MAX_TITLE_CHARS; i++) long_.append('t');
        assertEquals("Refresh log", ShareText.title(long_.toString(), "Refresh log"));
    }

    @Test
    public void versionsKeepOnlyTheirLeadingNumbers() {
        assertEquals("0.1.14", ShareText.version("0.1.14"));
        assertEquals("14", ShareText.version("14"));
        assertEquals("131.0.6778.135", ShareText.version("131.0.6778.135"));
        assertEquals("131.0.6778.135", ShareText.version("131.0.6778.135-beta"));
        assertEquals("1.0", ShareText.version("1.0 (debug build of someone)"));
        assertNull(ShareText.version(null));
        assertNull(ShareText.version(""));
        assertNull(ShareText.version("Pixel 7"));
        assertNull(ShareText.version("1.2.3.4.5"));
        assertNull(ShareText.version("12345.1"));
    }

    @Test
    public void theShareIsPlainTextThroughAChooserWithTheTextUnchanged() {
        String text = "Balance Tracker refresh log (format 1)\nRun 3f9c2a71 \u00b7 cancelled\n";
        ShareText.Spec s = ShareText.spec(text, "Refresh log \u00b7 Sat 12 Dec, 09:14");
        assertEquals("android.intent.action.SEND", s.action);
        assertEquals("text/plain", s.type);
        assertSame(text, s.text);
        assertEquals("Refresh log \u00b7 Sat 12 Dec, 09:14", s.subject);
        assertEquals(s.subject, s.chooserTitle);
        // The two extras the plugin puts are Intent's own keys.
        assertEquals("android.intent.extra.TEXT", ShareText.EXTRA_TEXT);
        assertEquals("android.intent.extra.SUBJECT", ShareText.EXTRA_SUBJECT);
        assertEquals("Refresh log", ShareText.spec(text, "two\nlines").chooserTitle);
        assertNull(ShareText.spec(" ", "x"));
        assertNull(ShareText.spec(null, "x"));
    }
}
