import { useLayoutEffect, useRef } from "react";

import { listChange } from "./listChange";
import { OLD, renamed, rowChange, tileAt, type Tile, type TileMove } from "./rowChange";
import { between, faceKey, samePlaces, spineKey, startOf, type Places } from "./rowPlaces";
import { EASE, MOVE_MS, reducedMotion } from "./timing";
import { isTravelling } from "./travel";

/** How dark a cover is when it stands edge on. */
const SHADE = 0.55;
const TIMING = { duration: MOVE_MS, easing: EASE };

interface Run {
  layout: unknown;
  from: Places;
  to: Places;
  clock: Animation | null;
  /** Set while other records are taking their places. */
  moves: ReadonlyMap<string, TileMove> | null;
  els: ReadonlyMap<string, HTMLElement>;
  ghosts: HTMLElement[];
  /** Kept here because asking the page for them is slow. */
  anims: Animation[];
}

export const placeStyle = ({ x, open }: { x: number; open: number }) =>
  open === 1 ? `translateX(${x}px) scaleX(1)` : `translateX(${x}px) scaleX(${open})`;

/** Moves the children of a shelf row (found by `data-place`) whenever `places`
 *  changes. A new turn starts from wherever the last one had got to. A new
 *  `layout` means other records: see rowChange. `arriving` says that a row which
 *  is new on the page should fill up instead of just being there. */
export function useRowMotion(
  ref: { current: HTMLElement | null },
  layout: unknown,
  places: Places,
  arriving: boolean,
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
    if (last && last.layout !== layout && samePlaces(last.to, places)) {
      // Laid out again with the same result: whatever is moving moves on.
      run.current = { ...last, layout, to: places };
      return;
    }
    last?.ghosts.forEach((g) => g.remove());
    const els = new Map(
      [...row.querySelectorAll<HTMLElement>(":scope > [data-place]")].map(
        (el) => [el.dataset.place!, el],
      ),
    );
    const base = { layout, from: places, to: places, moves: null, els, ghosts: [], anims: [] };
    const still =
      (!last && !arriving) || reducedMotion() || isTravelling() || !onScreen(row);
    const stop = () => last?.anims.forEach((a) => a.cancel());
    const anims: Animation[] = [];
    // Null once it has finished.
    const progress = last?.clock?.effect?.getComputedTiming().progress ?? 1;

    if (last?.layout !== layout) {
      const change = () => {
        const before = last ? tilesOf(last, progress) : [];
        const after = tilesOf(base, 1);
        const rowWidth = row.clientWidth;
        return (
          rowChange(before, after, rowWidth) ??
          rowChange(renamed(before, isOutOfOrder(before, after)), after, rowWidth)
        );
      };
      const moves = still ? null : change();
      stop();
      if (!moves) {
        run.current = { ...base, clock: null };
        settled.current();
        return;
      }
      const ghosts: HTMLElement[] = [];
      for (const [key, move] of moves) {
        const own = els.get(key);
        const was = key.startsWith(OLD) ? key.slice(OLD.length) : key;
        const left = last?.els.get(was);
        const el =
          own ??
          (els.get(was) === left ? (left?.cloneNode(true) as HTMLElement) : left);
        const full = (own ? places : last?.to)?.get(was)?.width;
        if (!el || !full) continue;
        if (!own) {
          el.inert = true;
          el.classList.add("is-ghost");
          delete el.dataset.place;
          row.append(el);
          ghosts.push(el);
        }
        anims.push(
          el.animate(
            {
              transform: [move.from, move.to].map((t) =>
                placeStyle({ x: t.x, open: t.width / full }),
              ),
            },
            { ...TIMING, fill: own ? "none" : "forwards" },
          ),
        );
      }
      const clock = follow(row, () => {
        ghosts.forEach((g) => g.remove());
        if (run.current?.clock === clock) settled.current();
      });
      run.current = { ...base, moves, ghosts, anims, clock };
      return;
    }

    stop();
    if (still) {
      run.current = { ...base, clock: null };
      settled.current();
      return;
    }
    const from = last
      ? startOf(between(last.from, last.to, progress), places)
      : places;
    for (const [key, el] of els) {
      const [a, b] = [from.get(key), places.get(key)];
      if (!a || !b) continue;
      if (a.x === b.x && a.open === b.open) continue;
      anims.push(el.animate({ transform: [placeStyle(a), placeStyle(b)] }, TIMING));
      const shade = el.querySelector(".shelf-shade")?.animate(
        { opacity: [SHADE * (1 - a.open), SHADE * (1 - b.open)] },
        TIMING,
      );
      if (shade) anims.push(shade);
    }
    const clock = follow(row, () => {
      if (run.current?.clock === clock) settled.current();
    });
    run.current = { ...base, from, anims, clock };
  }, [ref, layout, places, arriving]);
}

/** Which records have to be taken out for the rest to keep their order: a single
 *  one that was moved, with its cover, or else the whole row. */
function isOutOfOrder(before: readonly Tile[], after: readonly Tile[]) {
  const spines = (tiles: readonly Tile[]) =>
    tiles.map((t) => t.key).filter((k) => !k.startsWith("face:"));
  const change = listChange(spines(before), spines(after));
  const moved = change.kind === "slide" ? change.carried : null;
  if (!moved) return () => true;
  const id = moved.slice(moved.indexOf(":") + 1);
  return (key: string) => key === spineKey(id) || key === faceKey(id);
}

/** An animation that moves nothing and tells the time for those that do. */
function follow(row: HTMLElement, done: () => void): Animation {
  const clock = new Animation(new KeyframeEffect(row, null, TIMING));
  clock.onfinish = done;
  clock.play();
  return clock;
}

function onScreen(row: HTMLElement): boolean {
  const box = row.getBoundingClientRect();
  return box.bottom > 0 && box.top < innerHeight;
}

/** What stands on the row right now, left to right. */
function tilesOf(run: Pick<Run, "from" | "to" | "moves">, progress: number): Tile[] {
  if (run.moves && progress < 1) {
    return [...run.moves]
      .filter(([key]) => run.to.has(key))
      .map(([key, move]) => ({ key, ...tileAt(move, progress) }))
      .sort((a, b) => a.x - b.x);
  }
  return [...between(run.from, run.to, progress)].map(([key, p]) => ({
    key,
    x: p.x,
    width: p.width * p.open,
  }));
}
