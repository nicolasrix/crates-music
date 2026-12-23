// Turns a list of albums into rows of spines. Pure: the page supplies the
// width and the inks. Which record is facing out is deliberately not an input,
// so turning one around can never reflow the shelf.

import { familyOf } from "../color/inks";
import type { Album } from "../api/types";
import { splitEdition } from "../utils/albumTitle";
import { genreFamily, OTHER_GENRE } from "./genres";

export const SHELF_SORTS = [
  "colour",
  "genre",
  "artist",
  "year",
  "added",
  "played",
  "random",
  "singles",
] as const;
export type ShelfSort = (typeof SHELF_SORTS)[number];

export interface ShelfRecord {
  album: Album;
  title: string;
  /** Jump target: a decade, an initial, a genre or a colour family. "" for none. */
  section: string;
}

export interface Cell {
  /** Set on a divider card, which has no record. */
  divider?: string;
  record?: ShelfRecord;
  x: number;
  width: number;
}

export interface ShelfRow {
  cells: Cell[];
  /** Whether the row keeps room for one record to face out. */
  hasFace: boolean;
}

export const DIVIDER_WIDTH = 58;
const SINGLE_MAX_TRACKS = 2;

export const isSingle = (a: Album) =>
  a.songCount !== undefined && a.songCount <= SINGLE_MAX_TRACKS;

/** Longer records get wider spines. */
export function spineWidth(album: Album): number {
  const minutes = (album.duration ?? 0) / 60;
  return Math.min(50, Math.max(19, 16 + minutes * 0.42));
}

interface SortContext {
  /** Position of an album's ink in a colour-sorted shelf. */
  inkOrder: (album: Album) => number;
  /** Changes the order of the random shelf. */
  seed?: number;
}

type Compare = (a: Album, b: Album) => number;
type SortRule = {
  compare: Compare;
  section: (a: Album) => string;
  /** Records that belong on this shelf at all. */
  only?: (a: Album) => boolean;
};

const byYear: Compare = (a, b) => (a.year || 9999) - (b.year || 9999);
const noSection = () => "";

function sortRule(
  sort: ShelfSort,
  albums: readonly Album[],
  { inkOrder, seed = 0 }: SortContext,
): SortRule {
  const byInk: Compare = (a, b) => inkOrder(a) - inkOrder(b) || byYear(a, b);
  const colour = (a: Album) => familyOf(inkOrder(a));
  switch (sort) {
    case "colour":
      return { compare: byInk, section: colour };
    case "singles":
      return { compare: byInk, section: colour, only: isSingle };
    case "year":
      return { compare: byYear, section: decade };
    case "artist":
      return {
        compare: (a, b) =>
          compareNames(sortName(a), sortName(b)) || byYear(a, b),
        section: initial,
      };
    case "added":
      return { compare: () => 0, section: noSection };
    case "played":
      return {
        compare: (a, b) => (b.playCount ?? 0) - (a.playCount ?? 0),
        section: noSection,
        only: (a) => (a.playCount ?? 0) > 0,
      };
    case "random":
      return {
        compare: (a, b) => hash(a.id, seed) - hash(b.id, seed),
        section: noSection,
      };
    case "genre": {
      const rank = genreRank(albums);
      const family = (a: Album) => genreFamily(a.genre);
      return {
        compare: (a, b) =>
          rank.get(family(a))! - rank.get(family(b))! ||
          family(a).localeCompare(family(b)) ||
          byInk(a, b),
        section: family,
      };
    }
  }
}

/** `albums` must arrive newest-first; "added" keeps that order. */
export function sortShelf(
  albums: readonly Album[],
  sort: ShelfSort,
  context: SortContext,
  query = "",
): ShelfRecord[] {
  const needle = fold(query.trim());
  const { compare, section, only = isAlbum } = sortRule(sort, albums, context);
  return albums
    .filter((a) =>
      needle ? searchText(a).includes(needle) : only(a),
    )
    .sort(compare)
    .map((album) => ({ ...toRecord(album), section: section(album) }));
}

export function toRecord(album: Album): ShelfRecord {
  return { album, title: titleOf(album), section: "" };
}

/** One artist's records, singles included, oldest first. */
export function discography(albums: readonly Album[]): ShelfRecord[] {
  return [...albums].sort(byYear).map(toRecord);
}

const isAlbum = (a: Album) => !isSingle(a);

/** Biggest genre first, whatever could not be placed last. */
function genreRank(albums: readonly Album[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const a of albums) {
    const family = genreFamily(a.genre);
    counts.set(family, (counts.get(family) ?? 0) + 1);
  }
  return new Map(
    [...counts].map(([f, n]) => [f, f === OTHER_GENRE ? 1 : -n]),
  );
}

/** Small stable hash (FNV-1a), for a shuffle that survives re-renders. */
function hash(id: string, seed: number): number {
  let h = (2166136261 ^ seed) >>> 0;
  for (let i = 0; i < id.length; i++) {
    h = Math.imul(h ^ id.charCodeAt(i), 16777619) >>> 0;
  }
  h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
  return (h ^ (h >>> 13)) >>> 0;
}

/** A single row at natural width, for shelves that scroll sideways. */
export function singleRow(records: readonly ShelfRecord[]): ShelfRow {
  let x = 0;
  return {
    hasFace: true,
    cells: records.map((record) => {
      const cell = { record, x, width: spineWidth(record.album) };
      x += cell.width;
      return cell;
    }),
  };
}

/** Fill rows left to right. Every row but the last ends flush at `width`;
 *  one row in `faceEvery` leaves `faceSize` free for a record facing out. */
export function packRows(
  records: readonly ShelfRecord[],
  opts: { width: number; faceSize: number; faceEvery: number; dividers: boolean },
): ShelfRow[] {
  const { width, faceSize, faceEvery, dividers } = opts;
  if (width <= 0) return [];
  const canFace = width >= faceSize + DIVIDER_WIDTH + 50;
  const hasFaceAt = (i: number) => canFace && i % faceEvery === 0;

  const rows: ShelfRow[] = [];
  let cells: Omit<Cell, "x">[] = [];
  let used = 0;
  let previous: string | null = null;
  const room = () => width - (hasFaceAt(rows.length) ? faceSize : 0);
  const close = (stretch: boolean) => {
    rows.push(place(cells, room(), stretch, hasFaceAt(rows.length)));
    cells = [];
    used = 0;
  };

  for (const record of records) {
    const divider = dividers && record.section !== previous;
    previous = record.section;
    // A divider travels with its first record, so it never ends a row.
    const needed = spineWidth(record.album) + (divider ? DIVIDER_WIDTH : 0);
    if (cells.length > 0 && used + needed > room()) close(true);
    if (divider) cells.push({ divider: record.section, width: DIVIDER_WIDTH });
    cells.push({ record, width: spineWidth(record.album) });
    used += needed;
  }
  if (cells.length > 0) close(false);
  return rows;
}

function place(
  cells: readonly Omit<Cell, "x">[],
  room: number,
  stretch: boolean,
  hasFace: boolean,
): ShelfRow {
  const total = (pick: boolean) =>
    cells.filter((c) => !!c.record === pick).reduce((n, c) => n + c.width, 0);
  const scale = stretch ? (room - total(false)) / total(true) : 1;
  let x = 0;
  return {
    hasFace,
    cells: cells.map((c) => {
      const width = c.record ? c.width * scale : c.width;
      const cell = { ...c, x, width };
      x += width;
      return cell;
    }),
  };
}

function decade(a: Album): string {
  return a.year ? `${String(Math.floor(a.year / 10) * 10).slice(2)}s` : "?";
}

/** A text made from an album, worked out once: sorting asks for it thousands of
 *  times, and the shelf is sorted again on every change. */
function perAlbum(make: (a: Album) => string): (a: Album) => string {
  const known = new WeakMap<Album, string>();
  return (a) => {
    const old = known.get(a);
    if (old !== undefined) return old;
    const text = make(a);
    known.set(a, text);
    return text;
  };
}

const { compare: compareNames } = new Intl.Collator();
const sortName = perAlbum((a) => fold(a.artist ?? "").replace(/^the /, "") || "~");
const searchText = perAlbum((a) => fold(`${a.name} ${a.artist ?? ""}`));
const titleOf = perAlbum((a) => splitEdition(a.name).title);

function initial(a: Album): string {
  const first = sortName(a)[0]!.toUpperCase();
  return first >= "A" && first <= "Z" ? first : "#";
}

/** Case- and accent-insensitive form for matching. */
function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** How far the spines move to make room for the cover of the record at
 *  `index`: those up to and including it by `before`, the rest by `after`. A row
 *  without spare room pushes spines off its end, and off its start when the
 *  cover would not fit on the page otherwise. */
export function facePlacement(
  row: ShelfRow,
  index: number,
  { width, faceSize }: { width: number; faceSize: number },
): { before: number; after: number } {
  const cell = row.cells[index];
  if (!cell) return { before: 0, after: 0 };
  const over = Math.max(0, cell.x + cell.width + faceSize - width);
  const before = over === 0 ? 0 : -over;
  return { before, after: before + faceSize };
}

/** The record a row faces out until someone picks another: the playing one if
 *  it is here, otherwise an arbitrary but stable choice. */
export function defaultFace(
  row: ShelfRow,
  rowIndex: number,
  playingId: string | undefined,
): string | null {
  const ids = row.cells.flatMap((c) => c.record?.album.id ?? []);
  if (playingId && ids.includes(playingId)) return playingId;
  if (!row.hasFace || ids.length === 0) return null;
  return ids[(rowIndex * 7 + 4) % ids.length]!;
}

/** First row of each section, for the jump list. */
export function sectionStarts(
  rows: readonly ShelfRow[],
): { section: string; row: number }[] {
  const seen = new Set<string>();
  return rows.flatMap((row, i) =>
    row.cells.flatMap((c) => {
      const section = c.record?.section;
      if (!section || seen.has(section)) return [];
      seen.add(section);
      return [{ section, row: i }];
    }),
  );
}
