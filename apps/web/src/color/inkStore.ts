// Reads each cover once, on this device, and remembers its inks. A thumbnail
// is plenty for picking colours, and the result is a few bytes per record, so
// localStorage is enough. Keyed by cover id, which changes with the artwork.

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { coverArtUrl } from "../api/client";
import { BLANK_INK, inkFromPixels, type CoverInk } from "./inks";

export interface CoverRef {
  coverArt?: string | undefined;
  name: string;
}

const STORAGE_KEY = "crates-music.cover-inks.v1";
const THUMB_PX = 100; // the player bar's size, so often cached already
const SAMPLE_PX = 32;
const PARALLEL = 6;
const NOTIFY_MS = 150;

let inks: Map<string, CoverInk> | null = null;
/** Covers that failed to load. Not stored, so a reload tries again. */
const failed = new Set<string>();
const queued = new Map<string, CoverRef>();
let running = 0;
let version = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function store(): Map<string, CoverInk> {
  inks ??= parseInks(readStorage());
  return inks;
}

/** Tolerates anything in storage: bad entries are dropped and read again. */
export function parseInks(raw: string | null): Map<string, CoverInk> {
  try {
    const data: unknown = JSON.parse(raw ?? "{}");
    if (typeof data !== "object" || data === null) return new Map();
    return new Map(
      Object.entries(data).flatMap(([id, v]): [string, CoverInk][] =>
        Array.isArray(v) &&
        isHex(v[0]) &&
        isHex(v[1]) &&
        typeof v[2] === "number"
          ? [[id, { ground: v[0], text: v[1], order: v[2] }]]
          : [],
      ),
    );
  } catch {
    return new Map();
  }
}

export function serializeInks(map: ReadonlyMap<string, CoverInk>): string {
  return JSON.stringify(
    Object.fromEntries([...map].map(([id, k]) => [id, [k.ground, k.text, k.order]])),
  );
}

const isHex = (v: unknown): v is string =>
  typeof v === "string" && /^#[0-9a-f]{6}$/.test(v);

function readStorage(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Batches re-renders and writes while hundreds of covers come in. */
function changed() {
  timer ??= setTimeout(() => {
    timer = null;
    version += 1;
    try {
      localStorage.setItem(STORAGE_KEY, serializeInks(store()));
    } catch {
      // Storage full or blocked: the colours still work until a reload.
    }
    for (const notify of listeners) notify();
  }, NOTIFY_MS);
}

function request(cover: CoverRef) {
  const id = cover.coverArt;
  if (!id || store().has(id) || failed.has(id) || queued.has(id)) return;
  queued.set(id, cover);
  waiting.push(id);
  pump();
}

const waiting: string[] = [];

function pump() {
  while (running < PARALLEL && waiting.length > 0) {
    const id = waiting.shift()!;
    const cover = queued.get(id)!;
    running += 1;
    void readInk(cover)
      .catch(() => null)
      .then((ink) => {
        if (ink) store().set(id, ink);
        else failed.add(id);
        queued.delete(id);
        running -= 1;
        changed();
        pump();
      });
  }
}

async function readInk(cover: CoverRef): Promise<CoverInk | null> {
  const url = coverArtUrl(cover.coverArt, THUMB_PX, cover.name);
  if (!url) return null;
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = url;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = SAMPLE_PX;
  canvas.height = SAMPLE_PX;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, SAMPLE_PX, SAMPLE_PX);
  return inkFromPixels(ctx.getImageData(0, 0, SAMPLE_PX, SAMPLE_PX).data);
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Inks for many covers. `inkOf` gives a neutral ink until one is read. */
export function useCoverInks(covers: readonly CoverRef[]): {
  inkOf: (cover: CoverRef) => CoverInk;
  read: number;
  total: number;
} {
  const tick = useSyncExternalStore(subscribe, () => version);
  useEffect(() => covers.forEach(request), [covers]);
  const inkOf = useCallback(
    (cover: CoverRef) => store().get(cover.coverArt ?? "") ?? BLANK_INK,
    // A new identity per tick is what re-renders memoised consumers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tick],
  );
  const read = useMemo(
    () =>
      covers.filter(
        ({ coverArt: id }) => !id || store().has(id) || failed.has(id),
      ).length,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [covers, tick],
  );
  return { inkOf, read, total: covers.length };
}

export function useCoverInk(
  coverArt: string | undefined,
  name: string,
): CoverInk {
  const covers = useMemo(() => [{ coverArt, name }], [coverArt, name]);
  return useCoverInks(covers).inkOf(covers[0]!);
}
