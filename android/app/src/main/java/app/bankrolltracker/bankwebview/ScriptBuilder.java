package app.bankrolltracker.bankwebview;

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

    private static final String BLOCKERS =
        "for(var i=0;i<A.b.length;i++){if(document.querySelector(A.b[i]))return {e:'PAGE_CHANGED'};}";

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

    /** Sets the value of one text field through the native setter and fires input and change. */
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
                + "el.focus();set.call(el,A.v);A.v=null;"
                + "el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));"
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

    /** Used before a guarded in-page navigation: refuses if the bank's security prompt is showing. */
    public static String blockers(String origin, String docToken, List<String> blockers) {
        String args = "{\"o\":" + Json.quote(origin) + ",\"d\":" + Json.quote(docToken) + ",\"b\":" + Json.array(blockers) + "}";
        return wrap(args, true, BLOCKERS + "return {ok:true};");
    }

    public static String hasSelector(String origin, String selector) {
        String args = "{\"o\":" + Json.quote(origin) + ",\"s\":" + Json.quote(selector) + "}";
        return wrap(args, false, "return {f:!!document.querySelector(A.s)};");
    }

    /** Scrolls the element into view and returns its rectangle in CSS pixels of the viewport. */
    public static String rect(String origin, String docToken, String selector) {
        String args = "{\"o\":" + Json.quote(origin) + ",\"d\":" + Json.quote(docToken) + ",\"s\":" + Json.quote(selector) + "}";
        String body =
            "var el=document.querySelector(A.s);if(!el)return {e:'NOT_FOUND'};"
                + "el.scrollIntoView({block:'center',inline:'center',behavior:'instant'});"
                + "var r=el.getBoundingClientRect();if(r.width<1||r.height<1)return {e:'NOT_ACTIONABLE'};"
                + "return {x:r.left,y:r.top,w:r.width,h:r.height,vw:window.innerWidth,vh:window.innerHeight};";
        return wrap(args, true, body);
    }
}
