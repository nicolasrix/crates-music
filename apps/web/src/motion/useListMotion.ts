import { useLayoutEffect, useRef } from "react";

import { listChange } from "./listChange";
import { EASE, MOVE_MS, reducedMotion, STAGGER_MS } from "./timing";

interface Row {
  key: string;
  el: HTMLElement;
  top: number;
  height: number;
}

const TIMING = { duration: MOVE_MS, easing: EASE };

/** Moves the rows of a list (its children with `data-row`) when it changes.
 *  Rows are solid: a row that goes is covered by the ones closing up behind it.
 *  Set the returned ref to skip the next change, when a hand already moved it. */
export function useListMotion(
  ref: { current: HTMLElement | null },
  keys: readonly string[],
) {
  const last = useRef<Row[] | null>(null);
  const ghosts = useRef<HTMLElement[]>([]);
  const skip = useRef(false);
  const order = keys.join("\n");
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    ghosts.current.forEach((g) => g.remove());
    ghosts.current = [];
    const before = last.current;
    const now = rowsOf(list);
    last.current = now;
    const skipped = skip.current;
    skip.current = false;
    if (!before || skipped || reducedMotion() || document.hidden) return;
    const change = listChange(before.map((r) => r.key), now.map((r) => r.key));
    if (change.kind === "same") return;

    const listTop = list.getBoundingClientRect().top;
    const seen = (top: number, height: number) =>
      listTop + top + height > 0 && listTop + top < innerHeight;
    const haunt = (row: Row, el: HTMLElement) => {
      el.setAttribute("aria-hidden", "true");
      el.inert = true;
      el.classList.add("is-ghost");
      delete el.dataset.row;
      Object.assign(el.style, {
        position: "absolute",
        inset: `${row.top}px 0 auto`,
        zIndex: "-1",
        transform: "",
      });
      list.append(el);
      ghosts.current.push(el);
      return el;
    };
    const bury = (el: HTMLElement, run: Animation) => {
      run.onfinish = () => el.remove();
    };

    if (change.kind === "swap") {
      const push = (el: HTMLElement, from: number, to: number, nth: number) =>
        el.animate(
          { transform: [`translateX(${from}%)`, `translateX(${to}%)`] },
          { ...TIMING, delay: nth * STAGGER_MS, fill: "both" },
        );
      const old = before.filter((r) => seen(r.top, r.height));
      old.forEach((r, i) => {
        const el = haunt(r, r.el.cloneNode(true) as HTMLElement);
        bury(el, push(el, 0, -100, i));
      });
      now
        .filter((r) => seen(r.top, r.height))
        .forEach((r, i) => {
          r.el.getAnimations().forEach((a) => a.cancel());
          const run = push(r.el, 100, 0, i);
          run.onfinish = () => run.cancel();
        });
      return;
    }

    const known = new Map(before.map((r) => [r.key, r]));
    const kept = new Set(now.map((r) => r.key));
    for (const row of now) {
      const was = known.get(row.key);
      if (!was) continue;
      const top = was.top + shiftOf(row.el);
      row.el.getAnimations().forEach((a) => a.cancel());
      const by = top - row.top;
      if (by === 0 || !(seen(top, row.height) || seen(row.top, row.height))) continue;
      const run = row.el.animate(
        { transform: [`translateY(${by}px)`, "translateY(0)"] },
        TIMING,
      );
      if (row.key === change.carried) {
        row.el.style.zIndex = "2";
        run.onfinish = run.oncancel = () => row.el.style.removeProperty("z-index");
      }
    }
    // Where nothing slides over a row, it is wiped away or in.
    const wipe = (el: HTMLElement, away: boolean) => {
      const shown = ["inset(0)", "inset(0 0 100%)"];
      return el.animate({ clipPath: away ? shown : shown.reverse() }, TIMING);
    };
    before.forEach((row, i) => {
      if (kept.has(row.key) || !seen(row.top, row.height)) return;
      const el = haunt(row, row.el);
      const covered = before.slice(i).some((r) => kept.has(r.key));
      bury(el, covered ? el.animate({}, TIMING) : wipe(el, true));
    });
    now.forEach((row, i) => {
      if (known.has(row.key) || !seen(row.top, row.height)) return;
      if (!now.slice(i).some((r) => known.has(r.key))) wipe(row.el, false);
    });
  }, [ref, order]);
  return skip;
}

function rowsOf(list: HTMLElement): Row[] {
  return [...list.querySelectorAll<HTMLElement>(":scope > [data-row]")].map((el) => ({
    key: el.dataset.row!,
    el,
    top: el.offsetTop,
    height: el.offsetHeight,
  }));
}

/** How far a row still is from its place, if it is on its way. */
function shiftOf(el: HTMLElement): number {
  if (el.getAnimations().length === 0) return 0;
  return new DOMMatrixReadOnly(getComputedStyle(el).transform).m42;
}
