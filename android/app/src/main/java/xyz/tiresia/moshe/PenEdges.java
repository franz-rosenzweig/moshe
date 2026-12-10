package xyz.tiresia.moshe;

import android.graphics.Rect;
import android.view.MotionEvent;
import android.view.View;
import java.util.Collections;

/**
 * Android's back gesture, a swipe in from the left or right edge, took a pen
 * stroke that started there too: writing left to right near the page's left
 * edge went back instead. An app may keep the gesture off a stretch of each
 * edge (200dp of it, Android's limit), so while the pen is over the glass near
 * an edge, that stretch is kept where the pen is: the pen writes there, and a
 * finger anywhere else on the edge still goes back. Kept a few seconds after
 * the pen's last move, for the next stroke.
 */
final class PenEdges {
    private static final int SPAN_DP = 196;     // Android keeps the gesture off no more than 200dp of an edge
    private static final int NEAR_DP = 160;     // the pen this close to an edge
    private static final int STRIP_DP = 48;     // the gesture's strip, at its widest
    private static final int STEP_DP = 24;      // moved less than this, the stretch stays where it is
    private static final long KEEP_MS = 3000;

    private final View view;
    private final float d;
    private final int[] at = new int[2];
    private final Runnable clear = this::clear;
    private Rect kept;

    PenEdges(View view) {
        this.view = view;
        this.d = view.getResources().getDisplayMetrics().density;
    }

    /** A pen event, over the glass or on it, in the window's coordinates. */
    void pen(MotionEvent ev) {
        if (ev.getPointerCount() == 0) return;
        int tool = ev.getToolType(0);
        if (tool != MotionEvent.TOOL_TYPE_STYLUS && tool != MotionEvent.TOOL_TYPE_ERASER) return;
        int w = view.getWidth(), h = view.getHeight();
        if (w == 0 || h == 0) return;
        view.getLocationInWindow(at);
        float x = ev.getX() - at[0], y = ev.getY() - at[1];
        int near = Math.round(NEAR_DP * d), span = Math.min(h, Math.round(SPAN_DP * d)), strip = Math.round(STRIP_DP * d);
        boolean left = x < near, right = x > w - near;
        if (!left && !right) {
            if (kept != null) clear();
            return;
        }
        int top = Math.max(0, Math.min(h - span, Math.round(y) - span / 2));
        Rect r = left ? new Rect(0, top, strip, top + span) : new Rect(w - strip, top, w, top + span);
        if (kept == null || kept.left != r.left || Math.abs(kept.top - r.top) >= STEP_DP * d) {
            kept = r;
            view.setSystemGestureExclusionRects(Collections.singletonList(r));
        }
        view.removeCallbacks(clear);
        view.postDelayed(clear, KEEP_MS);
    }

    private void clear() {
        view.removeCallbacks(clear);
        kept = null;
        view.setSystemGestureExclusionRects(Collections.emptyList());
    }
}
