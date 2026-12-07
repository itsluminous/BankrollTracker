package com.itsluminous.bankroll.bankwebview;

import android.annotation.SuppressLint;
import android.content.Context;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.ViewGroup;
import android.view.inputmethod.InputMethodManager;
import android.widget.FrameLayout;

/**
 * The container of the bank windows. While the Refresh screen shows the bank
 * page watch-only, touches stop here: none reaches the bank page, and the
 * bank windows cannot take focus (so no keyboard opens on them). Watch-only is
 * the default; the Refresh screen lets touches through while it shares the
 * page with the person, except while the app types a login (the controller
 * passes the combined state, see PageGate). Automation types and taps through
 * injected script, which this does not affect. Accessibility actions are left alone while
 * watch-only, so a screen reader can still read the page; while a login is typed the page is
 * hidden from accessibility services too (see setGate), and LockedAccessibility refuses their
 * actions on it, so no service can tap or type into it then.
 */
final class TouchGateLayout extends FrameLayout {

    private boolean interactive = false;

    TouchGateLayout(Context context) {
        super(context);
        setDescendantFocusability(ViewGroup.FOCUS_BLOCK_DESCENDANTS);
    }

    void setInteractive(boolean on) {
        interactive = on;
        setDescendantFocusability(on ? ViewGroup.FOCUS_AFTER_DESCENDANTS : ViewGroup.FOCUS_BLOCK_DESCENDANTS);
        if (!on) {
            android.view.View f = findFocus();
            if (f != null) {
                InputMethodManager imm = (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
                if (imm != null) imm.hideSoftInputFromWindow(f.getWindowToken(), 0);
                f.clearFocus();
            }
        }
    }

    /**
     * {@code open}: touches, keys, drags and focus reach the bank page. {@code loginLocked}: the app
     * is typing a login, so the page is also hidden from accessibility services for that moment.
     */
    void setGate(boolean open, boolean loginLocked) {
        setInteractive(open);
        setImportantForAccessibility(loginLocked ? IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS : IMPORTANT_FOR_ACCESSIBILITY_AUTO);
    }

    /** A drag (text dropped from another app in split screen) is not taken while closed. */
    @Override
    public boolean dispatchDragEvent(android.view.DragEvent event) {
        return interactive && super.dispatchDragEvent(event);
    }

    boolean isInteractive() {
        return interactive;
    }

    /** Keys (a hardware keyboard, a key the IME sends late) are stopped too while closed. */
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        return !interactive || super.dispatchKeyEvent(event);
    }

    @Override
    public boolean onInterceptTouchEvent(MotionEvent ev) {
        return !interactive || super.onInterceptTouchEvent(ev);
    }

    /** Mouse wheel, trackpad and hover (a phone in a desktop mode) are stopped too. */
    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent ev) {
        return !interactive || super.dispatchGenericMotionEvent(ev);
    }

    @Override
    public boolean onInterceptHoverEvent(MotionEvent ev) {
        return !interactive || super.onInterceptHoverEvent(ev);
    }

    @SuppressLint("ClickableViewAccessibility")
    @Override
    public boolean onTouchEvent(MotionEvent ev) {
        // Watch-only: consume the touch so it neither reaches the bank page nor the app below.
        return !interactive || super.onTouchEvent(ev);
    }
}
