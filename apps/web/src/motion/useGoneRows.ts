import { useLayoutEffect, useRef } from "react";

import { EASE, MOVE_MS, reducedMotion } from "./timing";
import { isTravelling } from "./travel";

/** Planks at the bottom that are no longer needed are pulled out to the left.
 *  React has let go of them by then, so they are put back just for that. */
export function useGoneRows(ref: { current: HTMLElement | null }, rows: unknown) {
  const last = useRef<HTMLElement[]>([]);
  const ghosts = useRef<HTMLElement[]>([]);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    ghosts.current.forEach((g) => g.remove());
    const now = [...box.children] as HTMLElement[];
    const gone = last.current.filter((el) => !el.isConnected);
    last.current = now;
    ghosts.current = [];
    if (gone.length === 0 || reducedMotion() || isTravelling()) return;
    const bottom = box.getBoundingClientRect().bottom;
    let height = 0;
    for (const el of gone) {
      if (bottom + height > innerHeight) return;
      height += parseFloat(el.style.height) || 0;
      el.inert = true;
      el.classList.add("is-ghost");
      box.append(el);
      ghosts.current.push(el);
      el.animate(
        { transform: ["none", "translateX(-100%)"] },
        { duration: MOVE_MS, easing: EASE, fill: "forwards" },
      ).onfinish = () => el.remove();
    }
  }, [ref, rows]);
}
