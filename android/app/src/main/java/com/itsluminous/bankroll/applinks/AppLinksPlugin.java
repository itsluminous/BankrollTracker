package com.itsluminous.bankroll.applinks;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Links to the public site that open the app (App Links, AndroidManifest.xml). The launch intent
 * reaches handleOnNewIntent too (BridgeActivity.load), so a cold start and a link that arrives while
 * the app runs (singleTask: onNewIntent) take the same path. An in-app link is kept until the page
 * takes it (takePending), so one that arrives before the page is ready, while signed out or while
 * the app lock is up is applied later, once; "appLink" tells a running page to take it. A sign-in
 * link goes to the browser (AppLink.Kind.BROWSER). A launch from recent apps re-delivers the old
 * intent and is ignored.
 */
@CapacitorPlugin(name = "AppLinks")
public class AppLinksPlugin extends Plugin {

    private final Object lock = new Object();
    private String pending;

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return;
        if ((intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        String link = intent.getDataString();
        switch (AppLink.classify(link)) {
            case IN_APP:
                synchronized (lock) {
                    pending = link;
                }
                notifyListeners("appLink", new JSObject());
                break;
            case BROWSER:
                openInBrowser(link);
                break;
            default:
                break;
        }
    }

    /** The in-app link not yet taken by the page, for MainActivity to keep across a re-creation. */
    public String peekPending() {
        synchronized (lock) {
            return pending;
        }
    }

    /**
     * Puts back a link that was waiting when the activity was re-created (MainActivity restores it
     * from the saved state, since the re-created activity no longer gets the launch intent). It is
     * checked again; a newer link that already arrived wins.
     */
    public void restorePending(String link) {
        if (AppLink.classify(link) != AppLink.Kind.IN_APP) return;
        synchronized (lock) {
            if (pending == null) pending = link;
        }
    }

    @PluginMethod
    public void takePending(PluginCall call) {
        String link;
        synchronized (lock) {
            link = pending;
            pending = null;
        }
        JSObject r = new JSObject();
        r.put("url", link);
        call.resolve(r);
    }

    /**
     * The app is the verified handler for the site, so a plain ACTION_VIEW would come straight back
     * here. The browser selector sends the link to the person's browser instead.
     */
    private void openInBrowser(String link) {
        Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(link));
        view.addCategory(Intent.CATEGORY_BROWSABLE);
        view.setSelector(Intent.makeMainSelectorActivity(Intent.ACTION_MAIN, Intent.CATEGORY_APP_BROWSER));
        view.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(view);
        } catch (ActivityNotFoundException | SecurityException e) {
            // No browser: the app stays open where it was.
        }
    }
}
