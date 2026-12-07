package com.itsluminous.bankroll.bankwebview;

import java.util.List;

/**
 * Builds the one small script each operation injects. Every script:
 * - is a self-contained function called with ONE JSON argument object, so a
 *   selector or value is always data and never part of the script source;
 * - first checks that the page is still on the expected origin (and, for
 *   fill, click and captureRect, the same document), and returns a code
 *   without touching the page otherwise;
 * - returns a small object, never an exception message, page text or value.
 *
 * Nothing here installs a listener, a global or a persistent hook.
 */
public final class ScriptBuilder {

    /** Snapshots larger than this are refused (characters of HTML). */
    public static final int MAX_SNAPSHOT_CHARS = 4_000_000;

    private ScriptBuilder() {}

    private static final String ACTIONABLE =
        "function act(el){"
            + "if(el.matches(':disabled')||el.getAttribute('aria-disabled')==='true'||el.closest('[inert]'))return false;"
            + "for(var n=el;n&&n.nodeType===1;n=n.parentElement){var s=getComputedStyle(n);"
            + "if(s.display==='none'||s.visibility==='hidden'||s.visibility==='collapse'||parseFloat(s.opacity)===0)return false;}"
            + "var r=el.getBoundingClientRect();return r.width>=1&&r.height>=1;}";

    /**
     * The form the target would submit must post to an allowed origin, so a
     * credential never goes into a form whose action points elsewhere (and a
     * 307 redirect cannot be relied on to stop it). A.a holds the allowed origins.
     */
    private static final String FORM_SCOPE =
        "function frm(x){var P=[HTMLButtonElement,HTMLInputElement,HTMLSelectElement,HTMLTextAreaElement];"
            + "for(var i=0;i<P.length;i++)if(x instanceof P[i])return Object.getOwnPropertyDescriptor(P[i].prototype,'form').get.call(x);return null;}"
            + "function okUrl(a){if(!a)return true;var u;try{u=new URL(a,location.href);}catch(x){return false;}"
            + "if(u.protocol==='javascript:')return true;return A.a.indexOf(u.origin)>=0;}"
            + "function one(x){if(!x)return true;var g=Element.prototype.getAttribute,h=Element.prototype.hasAttribute,f=frm(x);"
            + "if(!f)return true;return okUrl(h.call(x,'formaction')?g.call(x,'formaction'):g.call(f,'action'));}"
            // The target, the button or field it sits in (a span inside a submit button), and a label's control.
            + "function formOk(el){var lb=el.closest('label');"
            + "return one(el)&&one(el.closest('button,input'))&&one(lb?lb.control:null);}";

    /**
     * A blocker (the bank's security prompt) stops the action only while it is RENDERED. Not
     * rendered: the matched element or an ancestor has computed display none (a closed dialog, a
     * hidden template), or nothing in it draws. Rendered: the element or an element inside it has
     * a box with width and height above zero and computed visibility 'visible'; or a text node
     * inside it has a visible line box (text overflowing a zero-height wrapper); or a box-less
     * element inside it has ::before/::after content that is not empty or blank (a prompt drawn by
     * CSS; a clearfix's "" or " " is not). A
     * wrapper a page keeps in its markup but does not show (an empty or zero-height div whose
     * content is hidden, as HDFC's sign-in page always has) does not stop every fill and click.
     * Every match of each selector is checked, not only the first. It errs toward stopping:
     * opacity and off-screen position are ignored (a prompt that is fading in, or scrolled away,
     * still stops the action), the layout box also counts so a scale(0) animation start does not
     * hide a prompt, an element that is not display none but holds more than MAX_BLOCKER_NODES
     * elements counts as rendered unchecked, and any error counts as rendered. Layout is read through the prototypes,
     * so a form control named like a method cannot change the answer (it would only throw: stop).
     */
    static final int MAX_BLOCKER_NODES = 5000;

    static final String SHOWS =
        "function shows(el){try{var P=Element.prototype,R=P.getClientRects,B=P.getBoundingClientRect,cs=window.getComputedStyle;"
            + "for(var a=el;a;a=a.parentElement){if(cs(a).display==='none')return false;}"
            + "var d=P.querySelectorAll.call(el,'*');if(d.length>" + MAX_BLOCKER_NODES + ")return true;"
            + "var H=HTMLElement.prototype,OW=Object.getOwnPropertyDescriptor(H,'offsetWidth').get,OH=Object.getOwnPropertyDescriptor(H,'offsetHeight').get;"
            + "for(var k=-1;k<d.length;k++){var n=k<0?el:d[k];if(!R.call(n).length)continue;var s=cs(n);"
            + "if(s.visibility==='visible'){var r=B.call(n);"
            + "if((r.width>0&&r.height>0)||(n instanceof HTMLElement&&OW.call(n)>0&&OH.call(n)>0))return true;}"
            + "var pc=[cs(n,'::before').content,cs(n,'::after').content];"
            + "for(var p=0;p<2;p++){if(pc[p]&&!/^(none|normal|\"\\s*\"|'\\s*')$/.test(pc[p]))return true;}}"
            + "var w=document.createTreeWalker(el,4),t,g=document.createRange();"
            + "while((t=w.nextNode())){if(!/\\S/.test(t.data))continue;var pe=t.parentElement;"
            + "if(!pe||cs(pe).visibility!=='visible')continue;g.selectNodeContents(t);var q=g.getClientRects();"
            + "for(var x=0;x<q.length;x++){if(q[x].width>0&&q[x].height>0)return true;}}"
            + "return false;}catch(x){return true;}}";

    private static final String BLOCKERS =
        SHOWS
            + "for(var i=0;i<A.b.length;i++){var m=document.querySelectorAll(A.b[i]);"
            + "for(var j=0;j<m.length;j++){if(shows(m[j]))return {e:'PAGE_CHANGED'};}}";

    private static String wrap(String argsJson, boolean checkDocument, String body) {
        return "(function(A){'use strict';try{"
            + "if(location.origin!==A.o)return {e:'PAGE_CHANGED'};"
            + (checkDocument ? "if(String(performance.timeOrigin)!==A.d)return {e:'PAGE_CHANGED'};" : "")
            + body
            + "}catch(x){return {e:(x&&x.name==='SyntaxError')?'BAD_SELECTOR':'SCRIPT_ERROR'};}})("
            + argsJson + ")";
    }

    /** Serialized DOM without scripts and without values of password, hidden or one-time-code inputs. */
    public static String snapshot(String origin) {
        String args = "{\"o\":" + Json.quote(origin) + ",\"m\":" + MAX_SNAPSHOT_CHARS + "}";
        String body =
            "var c=document.documentElement.cloneNode(true);"
                + "var k=c.querySelectorAll('script');for(var i=0;i<k.length;i++)k[i].remove();"
                // Field values are never sent: every value attribute except on buttons and toggles, textarea
                // contents, and data-* attributes of form fields (pages sometimes mirror typed values there).
                + "var keep=['button','submit','reset','image','checkbox','radio'];"
                + "var n=c.querySelectorAll('input,textarea,select');for(var j=0;j<n.length;j++){var el=n[j];"
                + "var t=(el.getAttribute('type')||'').toLowerCase();"
                // Read-only or disabled display fields (some banks show balances this way) keep their value
                // unless they look like a credential.
                + "var nm2=((el.getAttribute('name')||'')+' '+(el.id||'')+' '+(el.getAttribute('autocomplete')||'')).toLowerCase();"
                + "var shown=(el.hasAttribute('readonly')||el.hasAttribute('disabled'))&&['','text','number'].indexOf(t)>=0"
                + "&&!/pass|otp|pin|cvv|user|login|cust|captcha|one-time|token|secret/.test(nm2);"
                + "if(el.tagName==='TEXTAREA')el.textContent='';else if(el.tagName==='INPUT'&&keep.indexOf(t)<0&&!shown)el.removeAttribute('value');"
                + "for(var q=el.attributes.length-1;q>=0;q--){var nm=el.attributes[q].name;if(nm.indexOf('data-')===0)el.removeAttribute(nm);}}"
                + "var h='<!DOCTYPE html>'+c.outerHTML;if(h.length>A.m)return {e:'TOO_LARGE'};"
                + "return {h:h,t:String(document.title||''),d:String(performance.timeOrigin)};";
        return wrap(args, false, body);
    }

    /**
     * Focuses the target as a person's tap would, then checks the page again before anything is
     * typed. The watch-only bank view never holds input focus (TouchGateLayout blocks it), and
     * Chromium then moves document.activeElement on focus() but fires no focus event, so a page
     * that reacts to focus never sees it (HDFC opens its password step from the Customer ID
     * field's focus listener). While the page lacks focus and the target now holds it, the script
     * sends the events a tap sends: blur and focusout on the element that held focus before (if
     * another), then focus and focusin on the target. It sends them even when the target already
     * held focus, because in an unfocused page that focus (a page script's focus(), autofocus)
     * fired no event either. A page that has focus gets the browser's own events only; when the
     * view later gains focus Chromium may send one more focus, which a page sees as a second tap.
     * After the page's focus listeners ran, whatever the focus state: same origin and document, no
     * blocker showing, the target still connected, actionable, writable and in an allowed form, so
     * a listener that showed a prompt or moved the field stops the fill before anything is typed.
     */
    static final String FOCUS =
        "var pa=document.activeElement,hf=document.hasFocus();el.focus();"
            + "if(!hf&&document.activeElement===el){var pr=(pa&&pa!==el&&pa!==document.body&&pa.nodeType===1)?pa:null;"
            + "if(pr){pr.dispatchEvent(new FocusEvent('blur',{relatedTarget:el}));pr.dispatchEvent(new FocusEvent('focusout',{bubbles:true,relatedTarget:el}));}"
            + "el.dispatchEvent(new FocusEvent('focus',{relatedTarget:pr}));el.dispatchEvent(new FocusEvent('focusin',{bubbles:true,relatedTarget:pr}));}"
            + "if(location.origin!==A.o||String(performance.timeOrigin)!==A.d)return {e:'PAGE_CHANGED'};"
            + "for(var fi=0;fi<A.b.length;fi++){var fm=document.querySelectorAll(A.b[fi]);for(var fj=0;fj<fm.length;fj++){if(shows(fm[fj]))return {e:'PAGE_CHANGED'};}}"
            + "if(!el.isConnected||el.readOnly||!act(el))return {e:'NOT_ACTIONABLE'};"
            + "if(!formOk(el))return {e:'OUT_OF_SCOPE'};";

    /**
     * Sets the value of one text field through the native setter and fires input, change and a
     * keyup with no key (pages that enable their submit button on a key release, as PNB's User ID
     * page does, see it as typed; no Enter or other key is sent, so nothing is submitted). The
     * field is focused first as a tap would focus it ({@link #FOCUS}).
     */
    public static String fill(String origin, String docToken, String selector, String value, List<String> blockers,
                              List<String> allowedOrigins) {
        String args = "{\"o\":" + Json.quote(origin) + ",\"d\":" + Json.quote(docToken) + ",\"s\":" + Json.quote(selector)
            + ",\"b\":" + Json.array(blockers) + ",\"a\":" + Json.array(allowedOrigins) + ",\"v\":" + Json.quote(value) + "}";
        String body =
            ACTIONABLE + FORM_SCOPE + BLOCKERS
                + "var el=document.querySelector(A.s);if(!el)return {e:'NOT_FOUND'};"
                + "var tag=el.tagName,t=(el.getAttribute('type')||'text').toLowerCase();"
                + "var ok=tag==='TEXTAREA'||(tag==='INPUT'&&['text','password','tel','number','email','search','url',''].indexOf(t)>=0);"
                + "if(!ok||el.readOnly||!act(el))return {e:'NOT_ACTIONABLE'};"
                + "if(!formOk(el))return {e:'OUT_OF_SCOPE'};"
                + "var p=tag==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;"
                + "var set=Object.getOwnPropertyDescriptor(p,'value').set;"
                + FOCUS + "set.call(el,A.v);A.v=null;"
                + "el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));"
                + "el.dispatchEvent(new KeyboardEvent('keyup',{bubbles:true}));"
                + "return {ok:true};";
        return wrap(args, true, body);
    }

    public static String click(String origin, String docToken, String selector, List<String> blockers,
                               List<String> allowedOrigins) {
        String args = "{\"o\":" + Json.quote(origin) + ",\"d\":" + Json.quote(docToken) + ",\"s\":" + Json.quote(selector)
            + ",\"b\":" + Json.array(blockers) + ",\"a\":" + Json.array(allowedOrigins) + "}";
        String body =
            ACTIONABLE + FORM_SCOPE + BLOCKERS
                + "var el=document.querySelector(A.s);if(!el)return {e:'NOT_FOUND'};"
                + "if(!act(el))return {e:'NOT_ACTIONABLE'};"
                + "if(!formOk(el))return {e:'OUT_OF_SCOPE'};"
                + "el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});el.click();return {ok:true};";
        return wrap(args, true, body);
    }

    /**
     * A guarded navigation started BY THE PAGE, as a person's tap on a link starts it: same origin
     * and document, no blocker showing, then location.assign of the URL (data, never script source).
     * Unlike WebView.loadUrl (no Referer, Sec-Fetch-Site none, as a URL typed in the address bar),
     * the request then carries the page's Referer and same-origin fetch metadata, as a tap's does:
     * PNB ended the session when its Account Summary link was loaded with loadUrl (v0.1.4; whether
     * for the missing Referer or a repeated request is not known, see the engine's single-load
     * rule). The caller has checked the URL is in scope; the page re-checks it before leaving.
     */
    public static String navigate(String origin, String docToken, String url, List<String> blockers, List<String> allowedOrigins) {
        String args = "{\"o\":" + Json.quote(origin) + ",\"d\":" + Json.quote(docToken) + ",\"u\":" + Json.quote(url)
            + ",\"b\":" + Json.array(blockers) + ",\"a\":" + Json.array(allowedOrigins) + "}";
        String body =
            BLOCKERS
                + "var u;try{u=new URL(A.u);}catch(x){return {e:'OUT_OF_SCOPE'};}"
                + "if(u.protocol!=='https:'||A.a.indexOf(u.origin)<0)return {e:'OUT_OF_SCOPE'};"
                + "location.assign(u.href);return {ok:true};";
        return wrap(args, true, body);
    }

    /** Used before a guarded in-page navigation: refuses if the bank's security prompt is showing. */
    public static String blockers(String origin, String docToken, List<String> blockers) {
        String args = "{\"o\":" + Json.quote(origin) + ",\"d\":" + Json.quote(docToken) + ",\"b\":" + Json.array(blockers) + "}";
        return wrap(args, true, BLOCKERS + "return {ok:true};");
    }

    public static String hasSelector(String origin, String selector) {
        String args = "{\"o\":" + Json.quote(origin) + ",\"s\":" + Json.quote(selector) + "}";
        return wrap(args, false, "return {f:!!document.querySelector(A.s)};");
    }

    /**
     * Whether the text field holds at least A.n characters (a CAPTCHA the person typed on the bank
     * page). Only true or false comes back: never the value or its length. A password field always
     * answers false, so this cannot tell anything about a password.
     */
    public static String hasValue(String origin, String selector, int minLength) {
        String args = "{\"o\":" + Json.quote(origin) + ",\"s\":" + Json.quote(selector) + ",\"n\":" + minLength + "}";
        return wrap(args, false,
            "var el=document.querySelector(A.s);if(!el)return {f:false};"
                + "var P=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:el instanceof HTMLInputElement?HTMLInputElement.prototype:null;"
                + "if(!P||(P===HTMLInputElement.prototype&&String(Object.getOwnPropertyDescriptor(P,'type').get.call(el)).toLowerCase()==='password'))return {f:false};"
                + "var v=Object.getOwnPropertyDescriptor(P,'value').get.call(el);"
                + "return {f:typeof v==='string'&&v.length>=A.n};");
    }

    /**
     * Scrolls the element into view and returns its rectangle in CSS pixels of the part of the
     * page on screen (the visual viewport). getBoundingClientRect is relative to the layout
     * viewport, which is the screen only on a page laid out for a phone: on a page without a
     * viewport tag that is wider than the phone (PNB's password page), Chromium widens the layout
     * viewport to the page (innerWidth 1300) and scrolls the visual viewport inside it, so both
     * the offset and the width must come from window.visualViewport.
     */
    public static String rect(String origin, String docToken, String selector) {
        String args = "{\"o\":" + Json.quote(origin) + ",\"d\":" + Json.quote(docToken) + ",\"s\":" + Json.quote(selector) + "}";
        String body =
            "var el=document.querySelector(A.s);if(!el)return {e:'NOT_FOUND'};"
                + "el.scrollIntoView({block:'center',inline:'center',behavior:'instant'});"
                + "var r=el.getBoundingClientRect();if(r.width<1||r.height<1)return {e:'NOT_ACTIONABLE'};"
                + "var v=window.visualViewport;"
                + "if(v&&v.width>0&&v.height>0)return {x:r.left-v.offsetLeft,y:r.top-v.offsetTop,w:r.width,h:r.height,vw:v.width,vh:v.height};"
                + "return {x:r.left,y:r.top,w:r.width,h:r.height,vw:window.innerWidth,vh:window.innerHeight};";
        return wrap(args, true, body);
    }
}
