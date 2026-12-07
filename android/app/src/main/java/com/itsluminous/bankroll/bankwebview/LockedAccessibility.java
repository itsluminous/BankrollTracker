package com.itsluminous.bankroll.bankwebview;

import android.content.Context;
import android.os.Build;
import android.os.Bundle;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityNodeProvider;
import android.webkit.WebView;

import java.util.List;
import java.util.function.BooleanSupplier;

/**
 * A bank WebView whose accessibility actions are refused while the login lock is held:
 * accessibility services (TalkBack, Voice Access, Switch Access) cannot act on the bank page,
 * neither on the WebView nor on the page's own nodes, so none of them can tap Log In or type into
 * a field while the app types the login. Reading is left alone; only actions are refused, and only
 * during the lock.
 */
final class LockedAccessibility {
    private LockedAccessibility() {}

    static WebView webView(Context context, BooleanSupplier locked) {
        return new WebView(context) {
            @Override
            public boolean performAccessibilityAction(int action, Bundle arguments) {
                return !locked.getAsBoolean() && super.performAccessibilityAction(action, arguments);
            }

            @Override
            public AccessibilityNodeProvider getAccessibilityNodeProvider() {
                AccessibilityNodeProvider page = super.getAccessibilityNodeProvider();
                // Outside the lock the page's own provider, untouched; inside it, the refusing wrapper.
                return page == null || !locked.getAsBoolean() ? page : wrap(page, locked);
            }
        };
    }

    /** The page's own nodes, readable as before, with every action refused while locked. */
    static AccessibilityNodeProvider wrap(AccessibilityNodeProvider page, BooleanSupplier locked) {
        return new AccessibilityNodeProvider() {
            @Override
            public AccessibilityNodeInfo createAccessibilityNodeInfo(int virtualViewId) {
                return page.createAccessibilityNodeInfo(virtualViewId);
            }

            @Override
            public List<AccessibilityNodeInfo> findAccessibilityNodeInfosByText(String text, int virtualViewId) {
                return page.findAccessibilityNodeInfosByText(text, virtualViewId);
            }

            @Override
            public AccessibilityNodeInfo findFocus(int focus) {
                return page.findFocus(focus);
            }

            @Override
            public boolean performAction(int virtualViewId, int action, Bundle arguments) {
                return !locked.getAsBoolean() && page.performAction(virtualViewId, action, arguments);
            }

            @Override
            public void addExtraDataToAccessibilityNodeInfo(int virtualViewId, AccessibilityNodeInfo info, String extraDataKey, Bundle arguments) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) page.addExtraDataToAccessibilityNodeInfo(virtualViewId, info, extraDataKey, arguments);
            }
        };
    }
}
