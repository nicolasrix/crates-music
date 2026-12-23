import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { flushSync } from "react-dom";

import { EASE, MOVE_MS, reducedMotion } from "../motion/timing";

const DROP_MS = 180;
/** Near the top and bottom of the page, the page scrolls along. */
const EDGE_PX = 70;
const SCROLL_PX = 11;

/** Drags a row of equal-height rows by its handle. The others make room as it
 *  passes; `onMove` is called once, when it is put down. */
export function useReorder({
  list,
  keys,
  skipMotion,
  onMove,
}: {
  list: { current: HTMLElement | null };
  keys: readonly string[];
  /** From useListMotion: the rows are already where they belong. */
  skipMotion: { current: boolean };
  onMove: (key: string, to: number) => void;
}) {
  const latest = useRef({ keys, onMove });
  useEffect(() => {
    latest.current = { keys, onMove };
  });
  const cancel = useRef<(() => void) | null>(null);
  // The queue moved on under the hand: positions no longer mean the same.
  const order = keys.join("\n");
  useEffect(() => () => cancel.current?.(), [order]);

  const grab = (e: PointerEvent<HTMLElement>, key: string) => {
    const row = e.currentTarget.closest<HTMLElement>("[data-row]");
    const main = row?.closest("main");
    if (e.button !== 0 || !row || !main || cancel.current) return;
    e.preventDefault();
    const rows = [...list.current!.querySelectorAll<HTMLElement>(":scope > [data-row]")];
    const start = rows.indexOf(row);
    const height = row.offsetHeight;
    const from = { y: e.clientY, scroll: main.scrollTop };
    let y = e.clientY;
    let to = start;
    let frame = 0;
    const ease = reducedMotion() ? "none" : `transform ${MOVE_MS / 2}ms ${EASE}`;
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    row.classList.add("is-held");

    const place = () => {
      const by = y - from.y + main.scrollTop - from.scroll;
      const most = (rows.length - 1 - start) * height;
      const held = Math.min(most, Math.max(-start * height, by));
      row.style.transform = `translateY(${held}px)`;
      to = start + Math.round(held / height);
      rows.forEach((r, i) => {
        if (r === row) return;
        const step = i > start && i <= to ? -1 : i < start && i >= to ? 1 : 0;
        r.style.transition = ease;
        r.style.transform = step ? `translateY(${step * height}px)` : "";
      });
    };
    const tick = () => {
      const box = main.getBoundingClientRect();
      const by = y < box.top + EDGE_PX ? -SCROLL_PX : y > box.bottom - EDGE_PX ? SCROLL_PX : 0;
      if (by) {
        main.scrollTop += by;
        place();
      }
      frame = requestAnimationFrame(tick);
    };
    const release = () => {
      cancelAnimationFrame(frame);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", drop);
      handle.removeEventListener("pointercancel", drop);
    };
    const clear = () => {
      cancel.current = null;
      row.classList.remove("is-held");
      for (const r of rows) {
        r.style.removeProperty("transition");
        r.style.removeProperty("transform");
      }
    };
    const move = (ev: globalThis.PointerEvent) => {
      y = ev.clientY;
      place();
    };
    const drop = () => {
      release();
      const put = () => {
        if (cancel.current !== abort) return;
        cancel.current = null;
        if (to !== start) {
          skipMotion.current = true;
          flushSync(() => latest.current.onMove(key, to));
          skipMotion.current = false;
        }
        clear();
      };
      row.style.transition = reducedMotion() ? "none" : `transform ${DROP_MS}ms ${EASE}`;
      row.style.transform = `translateY(${(to - start) * height}px)`;
      setTimeout(put, reducedMotion() ? 0 : DROP_MS);
    };
    const abort = () => {
      release();
      clear();
    };
    cancel.current = abort;
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", drop);
    handle.addEventListener("pointercancel", drop);
    frame = requestAnimationFrame(tick);
  };

  const step = (e: KeyboardEvent, key: string) => {
    const by = { ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (!by) return;
    e.preventDefault();
    const to = latest.current.keys.indexOf(key) + by;
    if (to >= 0 && to < latest.current.keys.length) latest.current.onMove(key, to);
  };
  return { grab, step };
}
