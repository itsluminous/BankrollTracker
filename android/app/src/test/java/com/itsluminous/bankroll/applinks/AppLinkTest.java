package com.itsluminous.bankroll.applinks;

import static org.junit.Assert.assertEquals;

import com.itsluminous.bankroll.applinks.AppLink.Kind;

import org.junit.Test;

public class AppLinkTest {

    private static final String SITE = "https://my-balance-tracker.vercel.app";

    @Test
    public void sharedDayLinksOpenInTheApp() {
        assertEquals(Kind.IN_APP, AppLink.classify(SITE + "/?date=2026-11-28"));
        assertEquals(Kind.IN_APP, AppLink.classify(SITE + "?date=2026-11-28"));
        assertEquals(Kind.IN_APP, AppLink.classify(SITE + "/"));
        assertEquals(Kind.IN_APP, AppLink.classify(SITE));
        assertEquals(Kind.IN_APP, AppLink.classify("HTTPS://My-Balance-Tracker.Vercel.App/?date=2026-11-28"));
        assertEquals(Kind.IN_APP, AppLink.classify(SITE + ":443/?date=2026-11-28"));
    }

    @Test
    public void badDatesUnknownPathsAndJunkStillOpenInTheAppWhichCorrectsThem() {
        assertEquals(Kind.IN_APP, AppLink.classify(SITE + "/?date=garbage"));
        assertEquals(Kind.IN_APP, AppLink.classify(SITE + "/?date=2099-01-01&utm_source=x&view=trend"));
        assertEquals(Kind.IN_APP, AppLink.classify(SITE + "/no-such-page?date=2026-11-28"));
        assertEquals(Kind.IN_APP, AppLink.classify(SITE + "/settings"));
        assertEquals(Kind.IN_APP, AppLink.classify(SITE + "/?codex=1&mycode=2"));
    }

    @Test
    public void junkThatJavaNetUriRejectsStillOpensInTheApp() {
        assertEquals(Kind.IN_APP, AppLink.classify(SITE + "/?date=<bad"));
        assertEquals(Kind.IN_APP, AppLink.classify(SITE + "/?date={date}"));
        assertEquals(Kind.IN_APP, AppLink.classify(SITE + "/?date=28%"));
        assertEquals(Kind.IN_APP, AppLink.classify(SITE + "/?date=2026-11-28|x"));
        assertEquals(Kind.IN_APP, AppLink.classify(SITE + "/{page}?date=2026-11-28"));
        assertEquals(Kind.BROWSER, AppLink.classify(SITE + "/?code={x}"));
        assertEquals(Kind.BROWSER, AppLink.classify(SITE + "/?date={x}#access_token=abc"));
        assertEquals(Kind.BROWSER, AppLink.classify(SITE + "/auth/{x}"));
        assertEquals(Kind.IGNORE, AppLink.classify("https://evil.example/?date={x}"));
        assertEquals(Kind.IGNORE, AppLink.classify("https://evil.example@my-balance-tracker.vercel.app/?date={x}"));
        assertEquals(Kind.IGNORE, AppLink.classify("https://evil.example#@my-balance-tracker.vercel.app/{x}"));
        assertEquals(Kind.IGNORE, AppLink.classify("https://my-balance-tracker.vercel.app\\@evil.example/{x}"));
        assertEquals(Kind.IGNORE, AppLink.classify(SITE + ":8443/?date={x}"));
        assertEquals(Kind.IGNORE, AppLink.classify("not a link {x}"));
    }

    @Test
    public void signInLinksGoToTheBrowser() {
        assertEquals(Kind.BROWSER, AppLink.classify(SITE + "/?code=abc"));
        assertEquals(Kind.BROWSER, AppLink.classify(SITE + "/?date=2026-11-28&code=abc"));
        assertEquals(Kind.BROWSER, AppLink.classify(SITE + "/?CODE=abc"));
        assertEquals(Kind.BROWSER, AppLink.classify(SITE + "/?error=access_denied&error_code=otp_expired&error_description=x"));
        assertEquals(Kind.BROWSER, AppLink.classify(SITE + "/?token_hash=abc&type=recovery"));
        assertEquals(Kind.BROWSER, AppLink.classify(SITE + "/#access_token=abc&type=recovery"));
        assertEquals(Kind.BROWSER, AppLink.classify(SITE + "/?date=2026-11-28#x"));
        assertEquals(Kind.BROWSER, AppLink.classify(SITE + "/auth/update-password"));
        assertEquals(Kind.BROWSER, AppLink.classify(SITE + "/auth/login.html"));
        assertEquals(Kind.BROWSER, AppLink.classify(SITE + "/AUTH/login"));
    }

    @Test
    public void otherLinksAreIgnored() {
        assertEquals(Kind.IGNORE, AppLink.classify(null));
        assertEquals(Kind.IGNORE, AppLink.classify(""));
        assertEquals(Kind.IGNORE, AppLink.classify("http://my-balance-tracker.vercel.app/?date=2026-11-28"));
        assertEquals(Kind.IGNORE, AppLink.classify("https://evil.example/?date=2026-11-28"));
        assertEquals(Kind.IGNORE, AppLink.classify("https://my-balance-tracker.vercel.app.evil.example/"));
        assertEquals(Kind.IGNORE, AppLink.classify("https://evil.example@my-balance-tracker.vercel.app/"));
        assertEquals(Kind.IGNORE, AppLink.classify("https://user@my-balance-tracker.vercel.app/"));
        assertEquals(Kind.IGNORE, AppLink.classify(SITE + ":8443/"));
        assertEquals(Kind.IGNORE, AppLink.classify("javascript:alert(1)"));
        assertEquals(Kind.IGNORE, AppLink.classify("intent://my-balance-tracker.vercel.app/#Intent;scheme=https;end"));
        StringBuilder huge = new StringBuilder(SITE + "/?date=");
        while (huge.length() <= AppLink.MAX_LENGTH) huge.append('1');
        assertEquals(Kind.IGNORE, AppLink.classify(huge.toString()));
    }
}
