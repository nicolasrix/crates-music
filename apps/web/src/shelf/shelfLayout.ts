// Turns a list of albums into rows of spines. Pure: the page supplies the
// width and the inks. Which record is facing out is deliberately not an input,
// so turning one around can never reflow the shelf.

import { familyOf } from "../color/inks";
import type { Album } from "../api/types";
import { splitEdition } from "../utils/albumTitle";

export const SHELF_SORTS = ["colour", "year", "artist", "added", "singles"] as const;
export type ShelfSort = (typeof SHELF_SORTS)[number];

export interface ShelfRecord {
  album: Album;
  title: string;
  /** Jump target: a decade, an initial or a colour family. "" for none. */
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

/** `albums` must arrive newest-first; "added" keeps that order. */
export function sortShelf(
  albums: readonly Album[],
  sort: ShelfSort,
  inkOrder: (album: Album) => number,
  query = "",
): ShelfRecord[] {
  const needle = fold(query.trim());
  const picked = albums.filter((a) =>
    needle
      ? fold(`${a.name} ${a.artist ?? ""}`).includes(needle)
      : isSingle(a) === (sort === "singles"),
  );
  const byYear = (a: Album, b: Album) => (a.year || 9999) - (b.year || 9999);
  const byInk = (a: Album, b: Album) => inkOrder(a) - inkOrder(b) || byYear(a, b);
  const compare = {
    colour: byInk,
    singles: byInk,
    year: byYear,
    artist: (a: Album, b: Album) =>
      sortName(a).localeCompare(sortName(b)) || byYear(a, b),
    added: () => 0,
  }[sort];
  const section = {
    colour: (a: Album) => familyOf(inkOrder(a)),
    singles: (a: Album) => familyOf(inkOrder(a)),
    year: decade,
    artist: initial,
    added: () => "",
  }[sort];
  return [...picked].sort(compare).map((album) => ({
    album,
    title: splitEdition(album.name).title,
    section: section(album),
  }));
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

function sortName(a: Album): string {
  return fold(a.artist ?? "").replace(/^the /, "") || "~";
}

function initial(a: Album): string {
  const first = sortName(a)[0]!.toUpperCase();
  return first >= "A" && first <= "Z" ? first : "#";
}

/** Case- and accent-insensitive form for matching. */
function fold(s: string): string {
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** Where the cover of the record at `index` goes. A row with room for it
 *  slides the later spines along; any other row lays the cover over them. */
export function facePlacement(
  row: ShelfRow,
  index: number,
  { width, faceSize }: { width: number; faceSize: number },
): { left: number; shift: number } {
  const cell = row.cells[index];
  if (!cell) return { left: 0, shift: 0 };
  const right = cell.x + cell.width;
  if (row.hasFace) return { left: right, shift: faceSize };
  if (right + faceSize <= width) return { left: right, shift: 0 };
  return { left: Math.max(0, cell.x - faceSize), shift: 0 };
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
