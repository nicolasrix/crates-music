import { useLayoutEffect, useState } from "react";

const PHONE_MAX = 768;

/** Row height for a page this wide in a window this tall. */
function rowHeight(width: number): number {
  const [low, share, high] =
    width <= PHONE_MAX ? [170, 0.25, 230] : [190, 0.295, 330];
  return Math.round(Math.min(high, Math.max(low, window.innerHeight * share)));
}

/** Width of an element, and the shelf height that suits it. */
export function useShelfSize(
  ref: { current: HTMLElement | null },
  /** Share of the usual height. */
  scale = 1,
) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth;
      const height = Math.round(rowHeight(width) * scale);
      setSize((s) =>
        s.width === width && s.height === height ? s : { width, height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, scale]);
  return size;
}
