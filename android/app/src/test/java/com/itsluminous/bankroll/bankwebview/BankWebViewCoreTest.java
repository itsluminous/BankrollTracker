package com.itsluminous.bankroll.bankwebview;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;

import org.junit.Test;

public class BankWebViewCoreTest {

    private static final List<String> ORIGINS = Arrays.asList("https://bank.example", "https://m.bank.example");
    private static final OriginPolicy BANK = OriginPolicy.of(Arrays.asList("https://bank.example", "https://m.bank.example"));

    // ---- OriginPolicy -------------------------------------------------------------

    @Test
    public void exactHttpsOriginsAreAllowed() {
        assertTrue(BANK.allows("https://bank.example/login?x=1#y"));
        assertTrue(BANK.allows("https://BANK.example:443/"));
        assertTrue(BANK.allows("https://m.bank.example/"));
    }

    @Test
    public void everythingElseIsRefused() {
        String[] refused = {
            "http://bank.example/",
            "https://bank.example.evil.test/",
            "https://evilbank.example/",
            "https://bank.example:8443/",
            "https://user@bank.example/",
            "https://bank.example@evil.test/",
            "https://evil.test/?https://bank.example/",
            "javascript:alert(1)",
            "data:text/html,hi",
            "file:///sdcard/x.html",
            "content://x/y",
            "intent://bank.example#Intent;end",
            "https://bänk.example/",
            "https://bank.example./",
            "about:blank",
            "",
            "not a url",
        };
        for (String u : refused) assertFalse(u, BANK.allows(u));
        assertFalse(BANK.allows(null));
        assertFalse(OriginPolicy.NONE.allows("https://bank.example/"));
    }

    @Test
    public void declaredOriginsMustBeCanonical() {
        for (String bad : new String[] {"https://bank.example/", "http://bank.example", "https://Bank.example", "https://bank.example:443", "bank.example"}) {
            try {
                OriginPolicy.of(Collections.singletonList(bad));
                fail(bad);
            } catch (IllegalArgumentException expected) {
                assertEquals("origins", expected.getMessage());
            }
        }
        try {
            OriginPolicy.of(Collections.<String>emptyList());
            fail();
        } catch (IllegalArgumentException expected) {
            // empty scope refused
        }
        assertEquals("https://bank.example:8443", OriginPolicy.originOf("https://bank.example:8443/a"));
        assertTrue(OriginPolicy.of(Arrays.asList("https://m.bank.example", "https://bank.example")).sameAs(BANK));
    }

    // ---- Json ------------------------------------------------------------------------

    @Test
    public void quotedStringsCannotEscapeTheirLiteral() throws Exception {
        String nasty = "\"});alert(1);({\"a\":\"\\</script><!--\u2028\u2029\u0000'&>";
        String q = Json.quote(nasty);
        assertFalse(q.contains("</script"));
        assertFalse(q.contains("\u2028"));
        assertFalse(q.contains("\u2029"));
        assertFalse(q.substring(1, q.length() - 1).replace("\\\"", "").contains("\""));
        assertEquals(nasty, Json.parse(q));
    }

    @Test
    public void parsesScriptResults() throws Exception {
        Map<String, Object> m = Json.parseObject("{\"h\":\"<p>a\\u00e9</p>\",\"x\":1.5,\"ok\":true,\"l\":[1,\"b\",null],\"n\":null}");
        assertEquals("<p>a\u00e9</p>", Json.str(m, "h"));
        assertEquals(1.5, Json.num(m, "x", 0), 0);
        assertTrue(Json.bool(m, "ok"));
        assertEquals(3, ((List<?>) m.get("l")).size());
        for (String bad : new String[] {"", "{", "{\"a\":}", "[1,]", "\"\\q\"", "{\"a\":1}x"}) {
            try {
                Json.parse(bad);
                fail(bad);
            } catch (Json.ParseException e) {
                assertEquals("malformed JSON", e.getMessage());
            }
        }
    }

    // ---- ScriptBuilder -----------------------------------------------------------

    @Test
    public void everyScriptChecksOriginFirstAndCarriesArgsAsData() throws Exception {
        String sel = "#u');document.cookie='x";
        String val = "p@ss\"w0rd</script>";
        List<String> blockers = Collections.singletonList("[data-modal=\"reset\"]");
        String[] scripts = {
            ScriptBuilder.snapshot("https://bank.example"),
            ScriptBuilder.fill("https://bank.example", "123.4", sel, val, blockers, ORIGINS),
            ScriptBuilder.click("https://bank.example", "123.4", sel, blockers, ORIGINS),
            ScriptBuilder.blockers("https://bank.example", "123.4", blockers),
            ScriptBuilder.navigate("https://bank.example", "123.4", "https://bank.example/next');x('", blockers, ORIGINS),
            ScriptBuilder.hasSelector("https://bank.example", sel),
            ScriptBuilder.rect("https://bank.example", "123.4", sel),
            ScriptBuilder.hasValue("https://bank.example", sel, 6),
        };
        for (String s : scripts) {
            assertTrue(s.startsWith("(function(A){'use strict';try{if(location.origin!==A.o)return {e:'PAGE_CHANGED'};"));
            // The function body is fixed; arguments appear only in the final call's JSON object.
            int call = s.lastIndexOf("})(");
            String body = s.substring(0, call);
            assertFalse(body.contains("bank.example"));
            assertFalse(body.contains("#u"));
            assertFalse(body.contains("p@ss"));
            Map<String, Object> args = Json.parseObject(s.substring(call + 3, s.length() - 1));
            assertEquals("https://bank.example", args.get("o"));
        }
        Map<String, Object> fillArgs = Json.parseObject(scripts[1].substring(scripts[1].lastIndexOf("})(") + 3, scripts[1].length() - 1));
        assertEquals(val, fillArgs.get("v"));
        assertEquals(sel, fillArgs.get("s"));
        assertEquals("123.4", fillArgs.get("d"));
    }

    @Test
    public void actingScriptsCheckTheDocumentAndBlockers() {
        List<String> b = Collections.singletonList(".modal");
        for (String s : new String[] {
            ScriptBuilder.fill("https://bank.example", "1", "#a", "v", b, ORIGINS),
            ScriptBuilder.click("https://bank.example", "1", "#a", b, ORIGINS),
        }) {
            assertTrue(s.contains("String(performance.timeOrigin)!==A.d"));
            assertTrue(s.contains("A.b.length"));
            assertTrue(s.contains("getComputedStyle"));
        }
        String fill = ScriptBuilder.fill("https://bank.example", "1", "#a", "v", b, ORIGINS);
        assertTrue(fill.contains("A.v=null"));
        // The form the field belongs to must post to an allowed origin; read through Element.prototype
        // so a field named "action" or "getAttribute" cannot change the answer.
        for (String s : new String[] {fill, ScriptBuilder.click("https://bank.example", "1", "#a", b, ORIGINS)}) {
            assertTrue(s.contains("if(!formOk(el))return {e:'OUT_OF_SCOPE'}"));
            assertTrue(s.contains("Element.prototype.getAttribute"));
            assertTrue(s.contains("\"a\":[\"https://bank.example\",\"https://m.bank.example\"]"));
        }
    }

    @Test
    public void theNavigateScriptChecksDocumentBlockersAndOriginBeforeThePageLeaves() throws Exception {
        List<String> b = Collections.singletonList(".modal");
        String s = ScriptBuilder.navigate("https://bank.example", "1", "https://bank.example/a?x=1", b, ORIGINS);
        assertTrue(s.contains("String(performance.timeOrigin)!==A.d"));
        assertTrue(s.contains(ScriptBuilder.SHOWS));
        // The URL is data, checked for https and an allowed origin, and only then assigned.
        int check = s.indexOf("A.a.indexOf(u.origin)<0");
        int blockers = s.indexOf("A.b.length");
        int go = s.indexOf("location.assign(u.href)");
        assertTrue(blockers >= 0 && check > blockers && go > check);
        assertTrue(s.contains("u.protocol!=='https:'"));
        Map<String, Object> args = Json.parseObject(s.substring(s.lastIndexOf("})(") + 3, s.length() - 1));
        assertEquals("https://bank.example/a?x=1", args.get("u"));
        assertFalse(s.substring(0, s.lastIndexOf("})(")).contains("bank.example/a"));
    }

    @Test
    public void blockersCountOnlyWhileRenderedAndErrTowardStopping() {
        List<String> b = Collections.singletonList("[aria-modal=\"true\"]");
        for (String s : new String[] {
            ScriptBuilder.fill("https://bank.example", "1", "#a", "v", b, ORIGINS),
            ScriptBuilder.click("https://bank.example", "1", "#a", b, ORIGINS),
            ScriptBuilder.blockers("https://bank.example", "1", b),
        }) {
            assertTrue(s.contains(ScriptBuilder.SHOWS));
            // Every match of every selector is judged, not only the first one.
            assertTrue(s.contains("var m=document.querySelectorAll(A.b[i]);for(var j=0;j<m.length;j++){if(shows(m[j]))return {e:'PAGE_CHANGED'};}"));
            assertFalse("presence alone no longer refuses", s.contains("if(document.querySelector(A.b[i]))"));
        }
        String shows = ScriptBuilder.SHOWS;
        // Not rendered: display none on the element or an ancestor, checked before anything else.
        assertTrue(shows.contains("for(var a=el;a;a=a.parentElement){if(cs(a).display==='none')return false;}"));
        // Rendered: a box with computed visibility 'visible' (the layout box counts too, so a scale(0)
        // start does not hide a prompt), CSS content, or a text line box.
        assertTrue(shows.contains("visibility==='visible'"));
        assertTrue(shows.contains("(r.width>0&&r.height>0)||(n instanceof HTMLElement&&OW.call(n)>0&&OH.call(n)>0)"));
        assertTrue(shows.contains("cs(n,'::before').content,cs(n,'::after').content"));
        // Empty or blank CSS content (a clearfix's "" or " ") is not a prompt.
        assertTrue(shows.contains("!/^(none|normal|\"\\s*\"|'\\s*')$/.test(pc[p])"));
        assertTrue(shows.contains("document.createTreeWalker(el,4)"));
        // Layout is read through the prototypes, never through members a named form control can shadow.
        assertTrue(shows.contains("var P=Element.prototype,R=P.getClientRects,B=P.getBoundingClientRect"));
        assertFalse(shows.contains("n.getClientRects()"));
        // Opacity is never a reason to let an action through; any error, or a huge subtree, stops it.
        assertFalse(shows.contains("opacity"));
        assertTrue(shows.endsWith("return false;}catch(x){return true;}}"));
        assertTrue(shows.contains("if(d.length>" + ScriptBuilder.MAX_BLOCKER_NODES + ")return true;"));
        assertTrue("the display check comes before the size cap",
            shows.indexOf("display==='none'") < shows.indexOf("d.length>" + ScriptBuilder.MAX_BLOCKER_NODES));
    }

    @Test
    public void fillReleasesAKeyButSendsNoEnter() {
        String fill = ScriptBuilder.fill("https://bank.example", "1", "#a", "v", Collections.<String>emptyList(), ORIGINS);
        int input = fill.indexOf("new Event('input'");
        int keyup = fill.indexOf("new KeyboardEvent('keyup',{bubbles:true})");
        assertTrue(input > 0 && keyup > input);
        for (String banned : new String[] {"Enter", "keyCode", "keydown", "keypress", "'key'", "key:"}) {
            assertFalse(banned, fill.contains(banned));
        }
        assertFalse(ScriptBuilder.click("https://bank.example", "1", "#a", Collections.<String>emptyList(), ORIGINS).contains("KeyboardEvent"));
    }

    @Test
    public void fillFocusesAsATapWouldWhileThePageLacksFocusAndAlwaysChecksAgainBeforeTyping() {
        List<String> b = Collections.singletonList(".modal");
        String fill = ScriptBuilder.fill("https://bank.example", "1", "#a", "v", b, ORIGINS);
        String focus = ScriptBuilder.FOCUS;
        assertTrue(fill.contains(focus));
        // The focus (and its events) come after every check and right before the value is set.
        assertTrue(fill.indexOf("if(!formOk(el))return {e:'OUT_OF_SCOPE'}") < fill.indexOf(focus));
        assertTrue(fill.indexOf(focus) + focus.length() == fill.indexOf("set.call(el,A.v);A.v=null;"));
        // Events only while the page has no focus and the target holds focus now.
        assertTrue(focus.startsWith("var pa=document.activeElement,hf=document.hasFocus();el.focus();if(!hf&&document.activeElement===el){"));
        // A tap's order: blur and focusout on another element that held focus, then focus and focusin on the target.
        int blur = focus.indexOf("new FocusEvent('blur'");
        int focusout = focus.indexOf("new FocusEvent('focusout',{bubbles:true");
        int onFocus = focus.indexOf("new FocusEvent('focus',");
        int focusin = focus.indexOf("new FocusEvent('focusin',{bubbles:true");
        assertTrue(blur > 0 && focusout > blur && onFocus > focusout && focusin > onFocus);
        assertTrue(focus.contains("pa!==el&&pa!==document.body"));
        // After the page's focus listeners ran, in BOTH focus states (outside the if): same document,
        // no blocker showing, target still connected, actionable, writable and in an allowed form.
        String endOfEvents = "el.dispatchEvent(new FocusEvent('focusin',{bubbles:true,relatedTarget:pr}));}";
        int recheck = focus.indexOf("String(performance.timeOrigin)!==A.d");
        assertTrue(focus.indexOf(endOfEvents) > 0 && recheck == focus.indexOf(endOfEvents) + endOfEvents.length() + "if(location.origin!==A.o||".length());
        assertTrue(focus.indexOf("if(shows(fm[fj]))return {e:'PAGE_CHANGED'}") > recheck);
        assertTrue(focus.contains("if(!el.isConnected||el.readOnly||!act(el))return {e:'NOT_ACTIONABLE'};"));
        assertTrue(focus.endsWith("if(!formOk(el))return {e:'OUT_OF_SCOPE'};"));
        // Nothing is typed, clicked or submitted by the focus step, and no key is sent.
        for (String banned : new String[] {"click(", "submit", "KeyboardEvent", "addEventListener", "A.v"}) {
            assertFalse(banned, focus.contains(banned));
        }
        // Click is unchanged: it does not focus.
        assertFalse(ScriptBuilder.click("https://bank.example", "1", "#a", b, ORIGINS).contains("FocusEvent"));
    }

    @Test
    public void snapshotStripsScriptsAndSensitiveValues() {
        String s = ScriptBuilder.snapshot("https://bank.example");
        assertTrue(s.contains("querySelectorAll('script')"));
        // Every field value is dropped (not only password and hidden), plus textarea text and data-* on fields.
        assertTrue(s.contains("querySelectorAll('input,textarea,select')"));
        assertTrue(s.contains("keep.indexOf(t)<0&&!shown)el.removeAttribute('value')"));
        assertTrue("display fields that look like credentials still lose their value", s.contains("pass|otp|pin|cvv|user|login|cust|captcha"));
        assertTrue(s.contains("el.textContent=''"));
        assertTrue(s.contains("indexOf('data-')===0"));
        assertFalse(s.contains("addEventListener"));
        assertFalse(s.contains("XMLHttpRequest"));
        assertFalse(s.contains("fetch("));
    }

    @Test
    public void noScriptUsesAnAppBridge() {
        String all = ScriptBuilder.snapshot("https://a.b") + ScriptBuilder.fill("https://a.b", "1", "#a", "v", Collections.<String>emptyList(), ORIGINS)
            + ScriptBuilder.click("https://a.b", "1", "#a", Collections.<String>emptyList(), ORIGINS) + ScriptBuilder.rect("https://a.b", "1", "#a");
        for (String banned : new String[] {"Capacitor", "androidBridge", "postMessage", "window.open", "localStorage", "document.cookie"}) {
            assertFalse(banned, all.contains(banned));
        }
    }

    // ---- WindowState -------------------------------------------------------------

    @Test
    public void guardMatchesOnlyTheSameSettledDocument() {
        WindowState w = new WindowState("win-1");
        w.navigationRequested(0);
        w.documentStarted();
        w.documentFinished();
        String load = w.loadId();
        WindowState.Guard g = new WindowState.Guard("https://bank.example", load, w.navSeq(), null);
        String url = "https://bank.example/home";
        assertFalse("no snapshot yet", w.matches(g, url, BANK));
        w.learnDocToken(load, "1700000000000.5");
        assertTrue(w.matches(g, url, BANK));
        assertFalse(w.matches(g, "https://m.bank.example/home", BANK));
        assertFalse(w.matches(g, url, OriginPolicy.NONE));
        assertFalse(w.matches(new WindowState.Guard("https://bank.example", "other", w.navSeq(), null), url, BANK));
        assertFalse(w.matches(new WindowState.Guard("https://bank.example", load, w.navSeq() - 1, null), url, BANK));
        assertFalse(w.matches(null, url, BANK));

        w.navigationRequested(0); // the person pressed Enter
        assertTrue(w.pending());
        assertFalse(w.matches(new WindowState.Guard("https://bank.example", load, w.navSeq(), null), url, BANK));
        w.documentStarted();
        assertFalse(load.equals(w.loadId()));
        assertNull(w.docToken(w.loadId()));
        w.learnDocToken(load, "stale"); // a late result for the old load is ignored
        assertNull(w.docToken(w.loadId()));
    }

    @Test
    public void aLateFinishOfTheOldDocumentDoesNotClearANewerNavigation() {
        WindowState w = new WindowState("win-1");
        w.navigationRequested(0);
        w.documentStarted();      // A commits
        w.navigationRequested(5); // B requested (the person pressed Enter)
        w.documentFinished();     // A's late onPageFinished
        assertTrue("B is still in flight", w.pending());
        w.documentStarted();      // B commits
        w.documentFinished();
        assertFalse(w.pending());
    }

    @Test
    public void aRequestThatNeverCommitsEndsByCallbackOrGoesStale() {
        WindowState w = new WindowState("win-1");
        w.navigationRequested(0);
        w.documentStarted();
        w.documentFinished();
        w.navigationRequested(1000); // a download, a 204 or a refused redirect: no document follows
        assertTrue(w.pending());
        w.expireStale(1000 + WindowState.STALE_MS - 1, true);
        assertTrue("not stale yet", w.pending());
        w.expireStale(1000 + WindowState.STALE_MS, false);
        assertTrue("the view is still loading", w.pending());
        w.expireStale(1000 + WindowState.STALE_MS, true);
        assertFalse(w.pending());
        w.navigationRequested(2000);
        w.navigationEnded(); // download listener or refused redirect
        assertFalse(w.pending());
    }

    @Test
    public void guardedNavigateNeedsOnlyTheNativeHalfOfTheGuard() {
        WindowState w = new WindowState("win-1");
        w.navigationRequested(0);
        w.documentStarted();
        w.documentFinished();
        WindowState.Guard g = new WindowState.Guard("https://bank.example", w.loadId(), w.navSeq(), null);
        // Built from windows() on a page never snapshotted (user_types login): no document token.
        assertFalse(w.matches(g, "https://bank.example/login", BANK));
        assertTrue(w.matchesNative(g, "https://bank.example/login", BANK));
        w.navigationRequested(1);
        assertFalse(w.matchesNative(g, "https://bank.example/login", BANK));
    }

    // ---- LayoutInfo, Args ------------------------------------------------------------

    @Test
    public void layoutIsMobileForPhonesAndDesktopForWideNonMobile() {
        String phoneUa = "Mozilla/5.0 (Linux; Android 16; wv) AppleWebKit/537.36 Chrome/133 Mobile Safari/537.36";
        String tabletUa = "Mozilla/5.0 (Linux; Android 16; wv) AppleWebKit/537.36 Chrome/133 Safari/537.36";
        LayoutInfo phone = LayoutInfo.of(phoneUa, 1080, 1600, 2.625f);
        assertEquals("mobile", phone.layout);
        assertEquals(411, phone.widthCssPx);
        assertEquals("mobile", LayoutInfo.of(phoneUa, 2400, 1080, 2.625f).layout);
        assertEquals("desktop", LayoutInfo.of(tabletUa, 2560, 1600, 2f).layout);
        assertEquals("mobile", LayoutInfo.of(tabletUa, 1200, 1920, 2f).layout);
        assertEquals("desktop", LayoutInfo.of(tabletUa, 1280, 800, 0f).layout);
    }

    @Test
    public void aPageCutToItsVisiblePartLiesAtZeroOrAboveLeft() throws Exception {
        assertArrayEquals(new int[] {0, -70, 280, 256}, Args.page(0, -70.2, 280, 256));
        for (double[] p : new double[][] {{1, 0, 10, 10}, {0, 0.6, 10, 10}, {0, 0, 0, 10}, {0, Double.NaN, 10, 10}, {0, -1e9, 10, 10}}) {
            try {
                Args.page(p[0], p[1], p[2], p[3]);
                fail();
            } catch (Args.BadArgument expected) {
                // refused
            }
        }
    }

    @Test
    public void theFilledFieldCheckReturnsOnlyTrueOrFalseAndTakesItsLengthAsData() throws Exception {
        String s = ScriptBuilder.hasValue("https://bank.example", "[id=\"AuthenticationFG.ENTERED_CAPTCHA_CODE\"]", 6);
        int call = s.lastIndexOf("})(");
        String body = s.substring(0, call);
        Map<String, Object> args = Json.parseObject(s.substring(call + 3, s.length() - 1));
        assertEquals(6.0, ((Number) args.get("n")).doubleValue(), 0);
        assertEquals("[id=\"AuthenticationFG.ENTERED_CAPTCHA_CODE\"]", args.get("s"));
        // The only result is {f:boolean}: no value, no length, no page text leaves the page.
        assertTrue(body.contains("return {f:typeof v==='string'&&v.length>=A.n}"));
        assertFalse(body.contains("{v:"));
        assertFalse(body.contains("{l:"));
        assertFalse(body.contains("v.length}"));
        // It reads the value through the prototype getter, so a page cannot fake it with an own property.
        assertTrue(body.contains("Object.getOwnPropertyDescriptor(P,'value').get.call(el)"));
        // It does not act on the page: no focus, click, dispatch or set.
        for (String act : new String[] {".focus(", ".click(", "dispatchEvent", ".set.call", "scrollIntoView"}) assertFalse(act, body.contains(act));
    }

    @Test
    public void aFilledFieldWaitLengthIsBounded() throws Exception {
        assertEquals(1, Args.minLength(1));
        assertEquals(64, Args.minLength(64));
        for (Integer bad : new Integer[] {null, 0, -1, 65, Integer.MAX_VALUE}) {
            try {
                Args.minLength(bad);
                fail(String.valueOf(bad));
            } catch (Args.BadArgument e) {
                assertEquals(Codes.BAD_ARGUMENT, e.getMessage());
            }
        }
    }

    @Test
    public void argumentsAreBoundedAndMessagesNeverEchoThem() throws Exception {
        assertEquals("#a", Args.selector("#a"));
        String secret = "hunter2-very-secret";
        for (String bad : new String[] {null, "", "   ", new String(new char[600]).replace('\0', 'a')}) {
            try {
                Args.selector(bad);
                fail();
            } catch (Args.BadArgument e) {
                assertEquals(Codes.BAD_ARGUMENT, e.getMessage());
            }
        }
        try {
            Args.value(secret + new String(new char[300]).replace('\0', 'x'));
            fail();
        } catch (Args.BadArgument e) {
            assertFalse(String.valueOf(e.getMessage()).contains(secret));
        }
        assertEquals(Args.MAX_TIMEOUT_MS, Args.timeout(Long.MAX_VALUE));
        assertEquals(0, Args.timeout(-5));
        assertEquals(10, Args.rect(0, 0, 10.4, 20)[2]);
        for (double[] r : new double[][] {{0, 0, 0, 10}, {-1, 0, 10, 10}, {0, 0, Double.NaN, 10}, {0, 0, 1e9, 10}}) {
            try {
                Args.rect(r[0], r[1], r[2], r[3]);
                fail();
            } catch (Args.BadArgument expected) {
                // refused
            }
        }
        try {
            Args.blockers(Collections.nCopies(17, ".x"));
            fail();
        } catch (Args.BadArgument expected) {
            // too many
        }
    }

    @Test
    public void scriptErrorCodesAreMappedToKnownCodesOnly() {
        assertEquals(Codes.PAGE_CHANGED, Codes.fromScript("PAGE_CHANGED"));
        assertEquals(Codes.NOT_ACTIONABLE, Codes.fromScript("NOT_ACTIONABLE"));
        assertEquals(Codes.SCRIPT_ERROR, Codes.fromScript("<b>anything the page said</b>"));
        assertEquals(Codes.SCRIPT_ERROR, Codes.fromScript(null));
    }

    // ---- OtpExtractor ------------------------------------------------------------

    @Test
    public void extractsOnlyAnUnambiguousCode() {
        assertEquals("482915", OtpExtractor.extract("482915 is your OTP for login. Do not share it. -Bank"));
        assertEquals("4829", OtpExtractor.extract("Your one time password is 4829"));
        assertEquals("123456", OtpExtractor.extract("OTP 123456. Repeat: 123456"));
        assertEquals("482915", OtpExtractor.extract("OTP 482915 for txn of Rs 25000 on a/c XX1234"));
        assertEquals("482915", OtpExtractor.extract("Dear customer, 482915 is the OTP. A/c ending 4321. Call 18001234 for help"));
        assertNull("the code is not numeric; the account ending must not be used",
            OtpExtractor.extract("Your OTP is AB12CD. A/c XX 4321"));
        assertNull("two plain numbers, no keyword", OtpExtractor.extract("482915 and 731402"));
        assertEquals("731402", OtpExtractor.extract("Ref 482915. Your one-time password is 731402"));
        // OTP-first messages with a second number (review round 2): the second number must never win.
        assertEquals("482915", OtpExtractor.extract("482915 is your OTP for card 4321"));
        assertEquals("482915", OtpExtractor.extract("482915 is the OTP for A/c no. 50100123"));
        assertEquals("482915", OtpExtractor.extract("482915 is your OTP. Valid till 10:30 on 05-12-2026. Ref ID 7788"));
        assertEquals("482915", OtpExtractor.extract("Use OTP 482915 for Rs. 2500 at AMAZON on card ending 4321"));
        assertEquals("482915", OtpExtractor.extract("OTP for txn of \u20b9 2500 is 482915"));
        assertNull("both numbers sit next to an OTP keyword", OtpExtractor.extract("OTP 482915 or code 731402"));
        assertNull(OtpExtractor.extract("No code here"));
        assertNull(OtpExtractor.extract("123"));
        assertNull(OtpExtractor.extract("call 1800123456789"));
        assertNull(OtpExtractor.extract(null));
    }

    @Test
    public void consentIntentMustGoToPlayServicesWithoutUriGrants() {
        assertTrue(OtpExtractor.isSafeConsentIntent("com.google.android.gms", 0));
        assertTrue(OtpExtractor.isSafeConsentIntent("com.google.android.gms", 0x10000000));
        assertFalse(OtpExtractor.isSafeConsentIntent("com.evil", 0));
        assertFalse(OtpExtractor.isSafeConsentIntent(null, 0));
        assertFalse(OtpExtractor.isSafeConsentIntent("com.google.android.gms", 0x1));
        assertFalse(OtpExtractor.isSafeConsentIntent("com.google.android.gms", 0x2));
        assertFalse(OtpExtractor.isSafeConsentIntent("com.google.android.gms", 0x40));
        assertFalse(OtpExtractor.isSafeConsentIntent("com.google.android.gms", 0x80));
    }

    // ---- captureRect ---------------------------------------------------------------

    @Test
    public void captureRectMeasuresInThePartOfThePageOnScreen() {
        String s = ScriptBuilder.rect("https://bank.example", "1", "#c");
        // A page wider than the phone widens the layout viewport: offsets and width come from the visual viewport.
        assertTrue(s.contains("x:r.left-v.offsetLeft,y:r.top-v.offsetTop,w:r.width,h:r.height,vw:v.width,vh:v.height"));
        assertTrue(s.contains("vw:window.innerWidth"));
    }

    @Test
    public void aCropOfOneColourIsUniform() {
        ColourRange none = new ColourRange();
        assertTrue("nothing drawn", none.isUniform());

        // PNB's page background, with the slight shading a page or the drawing adds.
        ColourRange flat = new ColourRange();
        flat.add(new int[] {0xfff3f3f4, 0xfff3f3f4, 0xfff9f9f9, 0xfffafafa, 0xffeeeeee}, 5);
        assertTrue(flat.isUniform());

        ColourRange white = new ColourRange();
        int[] row = new int[400];
        Arrays.fill(row, 0xffffffff);
        for (int y = 0; y < 140; y++) white.add(row, row.length);
        assertTrue(white.isUniform());

        // Dark characters on a light background, as every CAPTCHA has.
        ColourRange text = new ColourRange();
        text.add(new int[] {0xfff3f3f4, 0xfff3f3f4, 0xff3e2723, 0xfff3f3f4}, 4);
        assertFalse(text.isUniform());

        // A red stroke on a grey ground: green and blue far apart, red the same.
        ColourRange red = new ColourRange();
        red.add(new int[] {0xffdddddd, 0xffdd2020}, 2);
        assertFalse(red.isUniform());

        // Only the first n pixels count; n past the array or below zero is cut to the array.
        ColourRange part = new ColourRange();
        part.add(new int[] {0xffffffff, 0xff000000}, 1);
        assertTrue(part.isUniform());
        ColourRange over = new ColourRange();
        over.add(new int[] {0xffffffff}, 5);
        over.add(new int[] {0xff000000}, -1);
        assertTrue(over.isUniform());
        over.add(new int[] {0xff000000}, 1);
        assertFalse(over.isUniform());

        // Exactly the limit apart is still one colour; one more is not.
        ColourRange edge = new ColourRange();
        edge.add(new int[] {0xff808080, 0xff808080 + (ColourRange.MAX_SPREAD << 16)}, 2);
        assertTrue(edge.isUniform());
        edge.add(new int[] {0xff808080 + ((ColourRange.MAX_SPREAD + 1) << 16)}, 1);
        assertFalse(edge.isUniform());
    }
}
