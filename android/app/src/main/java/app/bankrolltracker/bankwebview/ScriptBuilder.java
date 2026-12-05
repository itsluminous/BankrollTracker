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
                + "var n=c.querySelectorAll('input');for(var j=0;j<n.length;j++){var t=(n[j].getAttribute('type')||'').toLowerCase();"
                + "var a=(n[j].getAttribute('autocomplete')||'').toLowerCase();"
                + "if(t==='password'||t==='hidden'||a.indexOf('one-time-code')>=0||a.indexOf('password')>=0)n[j].removeAttribute('value');}"
                + "var h='<!DOCTYPE html>'+c.outerHTML;if(h.length>A.m)return {e:'TOO_LARGE'};"
                + "return {h:h,t:String(document.title||''),d:String(performance.timeOrigin)};";
        return wrap(args, false, body);
    }

    /** Sets the value of one text field through the native setter and fires input and change. */
    public static String fill(String origin, String docToken, String selector, String value, List<String> blockers) {
        String args = "{\"o\":" + Json.quote(origin) + ",\"d\":" + Json.quote(docToken) + ",\"s\":" + Json.quote(selector)
            + ",\"b\":" + Json.array(blockers) + ",\"v\":" + Json.quote(value) + "}";
        String body =
            ACTIONABLE + BLOCKERS
                + "var el=document.querySelector(A.s);if(!el)return {e:'NOT_FOUND'};"
                + "var tag=el.tagName,t=(el.getAttribute('type')||'text').toLowerCase();"
                + "var ok=tag==='TEXTAREA'||(tag==='INPUT'&&['text','password','tel','number','email','search','url',''].indexOf(t)>=0);"
                + "if(!ok||el.readOnly||!act(el))return {e:'NOT_ACTIONABLE'};"
                + "var p=tag==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;"
                + "var set=Object.getOwnPropertyDescriptor(p,'value').set;"
                + "el.focus();set.call(el,A.v);A.v=null;"
                + "el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}));"
                + "return {ok:true};";
        return wrap(args, true, body);
    }

    public static String click(String origin, String docToken, String selector, List<String> blockers) {
        String args = "{\"o\":" + Json.quote(origin) + ",\"d\":" + Json.quote(docToken) + ",\"s\":" + Json.quote(selector)
            + ",\"b\":" + Json.array(blockers) + "}";
        String body =
            ACTIONABLE + BLOCKERS
                + "var el=document.querySelector(A.s);if(!el)return {e:'NOT_FOUND'};"
                + "if(!act(el))return {e:'NOT_ACTIONABLE'};"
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
