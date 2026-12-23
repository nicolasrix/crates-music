import { useLayoutEffect, useRef } from "react";

import { between, startOf, type Places } from "./rowPlaces";
import { EASE, MOVE_MS, reducedMotion } from "./timing";

/** How dark a cover is when it stands edge on. */
const SHADE = 0.55;

interface Run {
  layout: unknown;
  from: Places;
  to: Places;
  clock: Animation | null;
}

export const placeStyle = ({ x, open }: { x: number; open: number }) =>
  open === 1 ? `translateX(${x}px) scaleX(1)` : `translateX(${x}px) scaleX(${open})`;

/** Moves the children of a shelf row (found by `data-place`) whenever `places`
 *  changes. A new turn starts from wherever the last one had got to. A new
 *  `layout` is a different row, and simply appears. */
export function useRowMotion(
  ref: { current: HTMLElement | null },
  layout: unknown,
  places: Places,
  onSettled: () => void,
) {
  const run = useRef<Run | null>(null);
  const settled = useRef(onSettled);
  useLayoutEffect(() => {
    settled.current = onSettled;
  });
  useLayoutEffect(() => {
    const row = ref.current;
    const last = run.current;
    if (!row || last?.to === places) return;
    if (!last || last.layout !== layout || reducedMotion()) {
      run.current = { layout, from: places, to: places, clock: null };
      settled.current();
      return;
    }
    // Null once it has finished.
    const progress = last.clock?.effect?.getComputedTiming().progress ?? 1;
    const from = startOf(between(last.from, last.to, progress), places);
    const timing = { duration: MOVE_MS, easing: EASE };
    for (const el of row.querySelectorAll<HTMLElement>(":scope > [data-place]")) {
      const key = el.dataset.place!;
      const [a, b] = [from.get(key), places.get(key)];
      if (!a || !b) continue;
      el.getAnimations().forEach((x) => x.cancel());
      if (a.x === b.x && a.open === b.open) continue;
      el.animate({ transform: [placeStyle(a), placeStyle(b)] }, timing);
      el.querySelector(".shelf-shade")?.animate(
        { opacity: [SHADE * (1 - a.open), SHADE * (1 - b.open)] },
        timing,
      );
    }
    const clock = new Animation(new KeyframeEffect(row, null, timing));
    clock.onfinish = () => {
      if (run.current?.clock === clock) settled.current();
    };
    clock.play();
    run.current = { layout, from, to: places, clock };
  }, [ref, layout, places]);
}
