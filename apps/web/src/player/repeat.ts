// Repeat: what happens after a song, and after the last one.
//
//   off — the queue ends
//   all — it starts again from the top
//   one — the song starts again by itself; "next" still goes on
//
// Kept per device, like the play mode: the device that plays the sound is the
// one that notices a song has ended. While it is on, autoplay adds nothing,
// because a queue that keeps growing would never come round.

import { useSyncExternalStore } from "react";

export type RepeatMode = "off" | "all" | "one";

const MODES: readonly RepeatMode[] = ["off", "all", "one"];
const STORAGE_KEY = "crates-music.repeat";

export const nextRepeat = (mode: RepeatMode): RepeatMode =>
  MODES[(MODES.indexOf(mode) + 1) % MODES.length]!;

/** Where "next" leads, or null at the end. */
export function indexAfter(i: number, total: number, mode: RepeatMode): number | null {
  if (i + 1 < total) return i + 1;
  return mode === "all" && total > 0 ? 0 : null;
}

/** Where the queue goes by itself when a song has played to its end. */
export const indexAfterEnd = (i: number, total: number, mode: RepeatMode): number | null =>
  mode === "one" ? i : indexAfter(i, total, mode);

/** Whether going from one song to the other is a step back, and not the queue
 *  coming round. */
export const isStepBack = (from: number, to: number, total: number, mode: RepeatMode): boolean =>
  to < from && !(mode === "all" && to === 0 && from === total - 1);

let current: RepeatMode | undefined;
const listeners = new Set<() => void>();

export function getRepeat(): RepeatMode {
  if (current === undefined) {
    try {
      const saved = localStorage.getItem(STORAGE_KEY) as RepeatMode;
      current = MODES.includes(saved) ? saved : "off";
    } catch {
      current = "off";
    }
  }
  return current;
}

export function setRepeat(mode: RepeatMode): void {
  current = mode;
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    /* private mode: it lasts until the page is closed */
  }
  listeners.forEach((tell) => tell());
}

const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};

export const useRepeat = (): RepeatMode => useSyncExternalStore(subscribe, getRepeat);
