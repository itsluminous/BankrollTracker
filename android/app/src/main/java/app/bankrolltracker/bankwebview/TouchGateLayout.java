package app.bankrolltracker.bankwebview;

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
 * injected script, which this does not affect. Accessibility actions are left alone, so a screen reader can still
 * read the page.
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
