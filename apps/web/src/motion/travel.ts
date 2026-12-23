// Page changes and record changes. A record page is a sheet of its cover's ink
// with the cover on it. It opens out of the place where the cover stood, and
// folds back into it; print appears once the sheet is there and goes before it
// leaves, so nothing is ever cut through or seen through.
//
// Built on View Transitions: the browser takes a picture of the old page,
// `update` draws the new one, and named parts are moved between the two.

import { markOfPath, mostlyInside } from "./coverMark";
import { EASE, MOVE_MS, reducedMotion } from "./timing";

/** open, close: out of and into a cover. rise, fall: the sheet comes from below
 *  or drops. arrive, leave: the same sideways, for the queue. page: neither
 *  page is a record. */
type Kind = "open" | "close" | "rise" | "fall" | "arrive" | "leave" | "page";

const COVERS = "[data-cover]";
/** Something with a cover and buttons lying on it. */
const HOLDER = ".shelf-face, .artist-tile";
/** Print goes first; mirrored in motion.css. */
const CLOSE_DELAY_MS = 70;

let opened: string | null = null;
let luggage: { mark: string; name: string; coverArt?: string } | null = null;
let current: ViewTransition | null = null;
let named: HTMLElement[] = [];
let landing: HTMLElement | null = null;

/** The album that was open last, if the last page of its kind was an album. */
export const lastOpenedAlbum = (): string | null =>
  opened?.startsWith("albums/") ? opened.slice("albums/".length) : null;

/** Name and art of a cover on its way to a page that has not loaded yet. */
export function arrivedWith(mark: string) {
  return luggage?.mark === mark ? luggage : null;
}

/** What a finger had already moved when it let go; used up by the next change. */
let hand: { shift: number } | { pulled: true } | null = null;

/** The cover was swiped this far, in pixels. */
export function swipedFrom(shift: number) {
  hand = { shift };
}

/** The player bar was pulled up and is the top of the coming page. */
export function pulledUp() {
  hand = { pulled: true };
}

export const isTravelling = () => current !== null;

const isRecordPage = (path: string) =>
  path === "/sleeve" || /^\/(albums|artists|playlists)\/[^/]+$/.test(path);

export function travel({
  from,
  to,
  origin,
  update,
}: {
  from: string;
  to: string;
  /** What was clicked, if anything. */
  origin?: Element | null;
  /** Draws the new page, synchronously. */
  update: () => void;
}) {
  opened = markOfPath(from) ?? opened;
  const shown = document.querySelector<HTMLElement>(`.record-cover${COVERS}`);
  // The playing record is in the player bar, or its own page has the band.
  const playing = document.querySelector(".record .band")
    ? shown
    : document.querySelector<HTMLElement>(`.player ${COVERS}`);
  const mark =
    markOfPath(to) ?? (to === "/sleeve" ? playing?.dataset.cover : null);
  if (mark && isRecordPage(to) && shown?.dataset.cover === mark) {
    // Same record under another address: nothing has moved.
    update();
    return;
  }
  const source = mark ? find(mark, origin) : null;
  luggage = source ? pack(source) : null;

  if (isRecordPage(to)) run(source ? "open" : "rise", source, update);
  else if (document.querySelector(".record")) {
    const cover = shownRecordCover();
    run(cover ? "close" : "fall", cover, update);
  } else run("page", null, update);
}

/** The queue moved to another record while its page is open. */
export function changeRecord({
  mark,
  back,
  update,
}: {
  mark: string;
  back: boolean;
  update: () => void;
}) {
  if (hand && "shift" in hand) {
    run(back ? "leave" : "arrive", null, update, true);
  } else if (back) {
    const cover = shownRecordCover();
    run(cover ? "close" : "leave", cover, update, true);
  } else {
    const source = find(mark);
    run(source ? "open" : "arrive", source, update, true);
  }
}

function shownRecordCover(): HTMLElement | null {
  const cover = document.querySelector<HTMLElement>(`.record-cover${COVERS}`);
  return cover && onScreen(cover) ? cover : null;
}

function run(
  kind: Kind,
  start: HTMLElement | null,
  update: () => void,
  inQueue = false,
) {
  const held = hand;
  hand = null;
  if (!document.startViewTransition || document.hidden || reducedMotion()) {
    update();
    return;
  }
  const root = document.documentElement;
  const wall = document.querySelector(".shell > main");
  if (wall) {
    root.style.setProperty("--behind", getComputedStyle(wall).backgroundColor);
  }
  const swiped = held && "shift" in held ? held.shift : null;
  const bar =
    held && "pulled" in held
      ? document.querySelector(".player")?.getBoundingClientRect()
      : undefined;
  const closing =
    swiped === null && (kind === "close" || kind === "fall" || kind === "leave");
  const oldSheet = document.querySelector<HTMLElement>(".record");
  const startBox = start?.getBoundingClientRect();
  const sheetBox = oldSheet?.getBoundingClientRect();
  const besideOld = scrollbarWidth();
  const picture = start?.querySelector("img")?.currentSrc;
  const mark = start?.dataset.cover;
  const oldStrip = inQueue ? stripTiles() : null;

  clearNames();
  if (start) name(start, "cover");
  if (kind === "open") {
    start
      ?.closest(HOLDER)
      ?.querySelectorAll<HTMLElement>(".shelf-play, .row-menu-trigger")
      .forEach((el, i) => name(el, `icon-${i}`, "icon"));
  }
  if (closing && oldSheet) nameSheet(oldSheet, inQueue);
  if (swiped !== null) {
    const cover = oldSheet?.querySelector<HTMLElement>(".cover-strip > :first-child");
    if (cover) name(cover, "cover");
    if (oldSheet) nameWhole(oldSheet);
  } else if (inQueue) nameStrip();
  root.dataset.travel = swiped === null ? kind : "swipe";
  root.toggleAttribute("data-pulled", bar !== undefined);
  root.toggleAttribute("data-in-queue", inQueue);

  let clip: { of: "old" | "new"; from: string; to: string } | null = null;
  let stripShift = 0;
  const mine = document.startViewTransition(() => {
    clearNames();
    update();
    const newSheet = document.querySelector<HTMLElement>(".record");
    if (swiped !== null) {
      const cover = newSheet?.querySelector<HTMLElement>(".cover-strip > :first-child");
      if (cover) name(cover, "cover");
      if (newSheet) nameWhole(newSheet);
      return;
    }
    if (inQueue) {
      nameStrip();
      stripShift = shiftBetween(oldStrip, stripTiles());
    }
    if (closing) {
      const end = mark ? find(mark) : null;
      if (!end) {
        root.dataset.travel = inQueue ? "leave" : "fall";
        return;
      }
      name(end, "cover");
      landing = end.closest<HTMLElement>(HOLDER);
      landing?.setAttribute("data-landing", "");
      if (sheetBox) {
        const box = end.getBoundingClientRect();
        clip = { of: "old", from: inset(sheetBox, whole(sheetBox, besideOld)), to: inset(sheetBox, box) };
      }
      return;
    }
    if (!newSheet || kind === "page") return;
    if (kind !== "open") {
      nameWhole(newSheet);
      return;
    }
    nameSheet(newSheet, inQueue);
    const end = newSheet.querySelector<HTMLElement>(`.record-cover`);
    if (end) {
      name(end, "cover");
      if (picture) placeUnder(end, picture);
    }
    if (startBox) {
      const box = newSheet.getBoundingClientRect();
      const hole = bar
        ? new DOMRect(bar.x, bar.y, bar.width, innerHeight - bar.y)
        : startBox;
      clip = { of: "new", from: inset(box, hole), to: inset(box, whole(box, scrollbarWidth())) };
    }
  });
  mine.ready.then(
    () => {
      const move = (part: string, frames: PropertyIndexedKeyframes, delay = 0) =>
        root.animate(frames, {
          duration: MOVE_MS,
          delay,
          easing: EASE,
          fill: "both",
          pseudoElement: `::view-transition-${part}`,
        });
      if (swiped !== null) {
        // The covers go on from where the finger left them, the pages from the
        // edge; all of them arrive together.
        const width = sheetBox?.width ?? innerWidth;
        const way = kind === "leave" ? 1 : -1;
        const by = (px: number) => `translateX(${px}px)`;
        // Both covers are drawn in the group of the new one.
        move("old(cover)", { transform: [by(swiped), by(way * width)] });
        move("new(cover)", { transform: [by(swiped - way * width), by(0)] });
        move("old(sheet)", { transform: [by(0), by(way * width)] });
        move("new(sheet)", { transform: [by(-way * width), by(0)] });
        return;
      }
      const delay = root.dataset.travel === "close" ? CLOSE_DELAY_MS : 0;
      if (clip) {
        move(`${clip.of}(sheet)`, { clipPath: [clip.from, clip.to] }, delay);
      }
      if (stripShift) {
        const by = (px: number) => `translateX(${px}px)`;
        move("old(strip)", { transform: [by(0), by(-stripShift)] }, delay);
        move("new(strip)", { transform: [by(stripShift), by(0)] }, delay);
      }
    },
    // Rejects when skipped, e.g. by the next one.
    () => {},
  );
  follow(mine);
}

/** Cleans up after a transition, unless another one has taken over by then. */
export function follow(mine: ViewTransition) {
  current = mine;
  const done = () => {
    if (current !== mine) return;
    current = null;
    clearNames();
    const root = document.documentElement;
    delete root.dataset.travel;
    root.removeAttribute("data-in-queue");
    root.removeAttribute("data-pulled");
  };
  mine.finished.then(done, done);
}

/** A visible cover with this mark, preferring the one next to the click. */
function find(mark: string, origin?: Element | null): HTMLElement | null {
  const covers = [...document.querySelectorAll<HTMLElement>(COVERS)].filter(
    (el) => el.dataset.cover === mark && onScreen(el),
  );
  const inBar = (el: Element) => el.closest(".player") !== null;
  return (
    covers.find((el) => origin && el.contains(origin)) ??
    covers.find((el) => origin && inBar(el) === inBar(origin)) ??
    covers[0] ??
    null
  );
}

function onScreen(el: HTMLElement): boolean {
  const main = el.closest("main")?.getBoundingClientRect();
  return mostlyInside(
    el.getBoundingClientRect(),
    main ?? { left: 0, top: 0, right: innerWidth, bottom: innerHeight },
  );
}

/** The part of a sheet that is on screen, and the scrollbar beside it. */
const whole = (sheet: DOMRect, beside: number) =>
  new DOMRect(sheet.x, sheet.y, sheet.width + beside, innerHeight - sheet.y);

/** Zero where scrollbars lie over the page, as on phones. */
function scrollbarWidth(): number {
  const main = document.querySelector<HTMLElement>(".shell > main");
  return main ? main.offsetWidth - main.clientWidth : 0;
}

/** Clips `sheet` to `to`. */
function inset(sheet: DOMRect, to: DOMRect): string {
  const sides = [
    to.top - sheet.top,
    sheet.right - to.right,
    sheet.bottom - to.bottom,
    to.left - sheet.left,
  ];
  return `inset(${sides.map((px) => `${px}px`).join(" ")})`;
}

export function name(el: HTMLElement, as: string, kind?: string) {
  el.style.setProperty("view-transition-name", as);
  if (kind) el.style.setProperty("view-transition-class", kind);
  // Off-screen rows are not drawn, and undrawn things cannot travel.
  el.closest<HTMLElement>(".shelf-row")?.style.setProperty(
    "content-visibility",
    "visible",
  );
  const img = el.querySelector("img");
  if (img) img.decoding = "sync";
  named = [...named, el];
}

/** A sheet covers the scrollbar too, or that would change on its own. */
function nameWhole(record: HTMLElement) {
  record.style.setProperty("--beside", `${scrollbarWidth()}px`);
  name(record, "sheet");
}

function nameSheet(record: HTMLElement, inQueue: boolean) {
  nameWhole(record);
  record
    .querySelectorAll<HTMLElement>(
      ":scope > :not(.record-top), :scope > .record-top > :not(.record-cover)",
    )
    .forEach((el, i) => {
      if (inQueue && el.matches(".record-next")) return;
      // Bars lie over the page, so they slide: faded, they would show it.
      const bar = el.matches(".record-next, .record-dock");
      name(el, `print-${i}`, bar ? "bar" : "print");
    });
}

function nameStrip() {
  const strip = document.querySelector<HTMLElement>(".record-next");
  if (strip) name(strip, "strip");
}

export function clearNames() {
  for (const el of named) {
    el.style.removeProperty("view-transition-name");
    el.style.removeProperty("view-transition-class");
    el.style.removeProperty("--beside");
  }
  named = [];
  landing?.removeAttribute("data-landing");
  landing = null;
}

/** Where each cover of the coming-up strip stands. */
function stripTiles(): Map<string, number> {
  return new Map(
    [...document.querySelectorAll<HTMLElement>(`.record-next ${COVERS}`)].map(
      (el) => [el.dataset.cover!, el.getBoundingClientRect().left],
    ),
  );
}

function shiftBetween(
  before: Map<string, number> | null,
  after: Map<string, number>,
): number {
  for (const [mark, left] of after) {
    const was = before?.get(mark);
    if (was !== undefined) return was - left;
  }
  return 0;
}

function pack(el: HTMLElement) {
  const { cover, coverName, coverArt } = el.dataset;
  return {
    mark: cover!,
    name: coverName ?? "",
    ...(coverArt ? { coverArt } : {}),
  };
}

/** The large picture usually is not there yet: the one that travelled stays
 *  underneath until it has faded in. */
function placeUnder(el: HTMLElement, src: string) {
  const img = el.querySelector("img");
  if (!img || img.complete) return;
  el.style.background = `url(${JSON.stringify(src)}) center / cover`;
  const clear = () => setTimeout(() => el.style.removeProperty("background"), MOVE_MS);
  img.addEventListener("load", clear, { once: true });
}
