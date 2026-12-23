import { useEffect, useRef } from "react";

/** A finger has to travel this far before it counts as a swipe. */
const START_PX = 9;
/** Share of the way after which letting go completes the swipe. */
const ENOUGH = 0.3;
/** Pixels per millisecond that complete it earlier. */
const FLICK = 0.45;
const RECENT_MS = 90;

export interface Swipe {
  axis: "x" | "y";
  /** The distance that counts as all the way, in pixels. */
  reach: (el: HTMLElement) => number;
  /** Return false to leave this touch alone. */
  start?: (target: Element) => boolean;
  /** The finger is this far from where it started. */
  move: (by: number) => void;
  /** `done` is the direction of a completed swipe, 0 if it was not. */
  end: (by: number, done: -1 | 0 | 1) => void;
}

/** Follows a finger along one axis. Touch and pen only: a mouse has buttons for
 *  the same things. The element needs a matching `touch-action`. */
export function useSwipe(
  ref: { current: HTMLElement | null },
  swipe: Swipe,
  enabled = true,
) {
  const latest = useRef(swipe);
  useEffect(() => {
    latest.current = swipe;
  });
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let from: { id: number; x: number; y: number } | null = null;
    let going = false;
    let trail: { at: number; by: number }[] = [];
    const along = (e: PointerEvent) =>
      latest.current.axis === "x" ? e.clientX - from!.x : e.clientY - from!.y;

    const down = (e: PointerEvent) => {
      if (e.pointerType === "mouse" || !e.isPrimary || from) return;
      if (latest.current.start?.(e.target as Element) === false) return;
      from = { id: e.pointerId, x: e.clientX, y: e.clientY };
      going = false;
      trail = [];
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== from?.id) return;
      const by = along(e);
      if (!going) {
        const across =
          latest.current.axis === "x" ? e.clientY - from.y : e.clientX - from.x;
        if (Math.max(Math.abs(by), Math.abs(across)) < START_PX) return;
        if (Math.abs(across) >= Math.abs(by)) {
          from = null;
          return;
        }
        going = true;
        // From here on, so that nothing jumps by the distance already covered.
        from = { id: from.id, x: e.clientX, y: e.clientY };
        el.setPointerCapture(e.pointerId);
      }
      const now = along(e);
      trail = [...trail.filter((t) => e.timeStamp - t.at < RECENT_MS), { at: e.timeStamp, by: now }];
      latest.current.move(now);
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== from?.id) return;
      const by = going ? along(e) : 0;
      from = null;
      if (!going) return;
      going = false;
      if (e.type === "pointerup") swallowClick();
      const first = trail[0];
      const speed =
        first && e.timeStamp > first.at ? (by - first.by) / (e.timeStamp - first.at) : 0;
      const far = Math.abs(by) > latest.current.reach(el) * ENOUGH;
      const flicked = Math.abs(speed) > FLICK && Math.sign(speed) === Math.sign(by);
      const back = Math.abs(speed) > FLICK && Math.sign(speed) !== Math.sign(by);
      const done = e.type === "pointerup" && !back && (far || flicked);
      latest.current.end(by, done ? (Math.sign(by) as -1 | 1) : 0);
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
  }, [ref, enabled]);
}

/** The browser may still send a click for the finger that just swiped. */
function swallowClick() {
  const stop = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
  };
  addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => removeEventListener("click", stop, { capture: true }), 60);
}
