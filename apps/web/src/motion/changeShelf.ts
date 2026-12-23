// Another shelf: the same records in another order. Sending each one to its new
// place would shoot them through one another, so every plank is pushed along
// instead: the new row pushes the old one off, one plank after the other.

import { EASE, MOVE_MS, reducedMotion, STAGGER_MS } from "./timing";
import { clearNames, follow, name } from "./travel";

const PLANKS = ".shelf-planks > .shelf-row, .shelf > .playlist-shelf";

export function changeShelf(update: () => void) {
  if (!document.startViewTransition || document.hidden || reducedMotion()) {
    update();
    return;
  }
  const root = document.documentElement;
  clearNames();
  const old = namePlanks();
  const from = currentView();
  root.dataset.travel = "shelf";
  let count = old;
  let way = 1;
  const change = document.startViewTransition(() => {
    clearNames();
    update();
    count = Math.max(old, namePlanks());
    // The shelf to the right in the header comes from the right.
    way = currentView() < from ? -1 : 1;
  });
  follow(change);
  change.ready.then(
    () => {
      for (const [i, part] of planks(count)) {
        const timing = {
          duration: MOVE_MS,
          delay: i * STAGGER_MS,
          easing: EASE,
          fill: "both" as const,
        };
        const at = (share: number) => `translateX(${share * way * 100}%)`;
        root.animate(
          { transform: [at(0), at(-1)] },
          { ...timing, pseudoElement: `::view-transition-old(${part})` },
        );
        root.animate(
          { transform: [at(1), at(0)] },
          { ...timing, pseudoElement: `::view-transition-new(${part})` },
        );
      }
    },
    () => {},
  );
}

/** The jump bar moves with the first plank. */
const planks = (count: number): [number, string][] => [
  [0, "jump"],
  ...Array.from({ length: count }, (_, i): [number, string] => [i, `plank-${i}`]),
];

function namePlanks(): number {
  const jump = document.querySelector<HTMLElement>(".shelf-jump");
  if (jump) name(jump, "jump", "plank");
  const shown = [...document.querySelectorAll<HTMLElement>(PLANKS)].filter((el) => {
    const box = el.getBoundingClientRect();
    return box.bottom > 0 && box.top < innerHeight;
  });
  shown.forEach((el, i) => name(el, `plank-${i}`, "plank"));
  return shown.length;
}

const currentView = () =>
  [...document.querySelectorAll(".site-views a")].findIndex((a) =>
    a.hasAttribute("aria-current"),
  );
