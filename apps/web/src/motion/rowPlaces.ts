// Where everything on one plank of the shelf stands. A cover opens out of the
// right edge of its spine, and the plank makes room for exactly as much of it
// as shows. All positions move in proportion on one clock, so edges that touch
// before and after a turn touch all the way through it.

import { facePlacement, type ShelfRow } from "../shelf/shelfLayout";

export interface Place {
  x: number;
  /** When fully open. */
  width: number;
  /** How far a cover is turned towards you, 0 to 1. */
  open: number;
  /** For covers: the spine they belong to, and its width. */
  spine?: { key: string; width: number };
}
export type Places = ReadonlyMap<string, Place>;

export const spineKey = (albumId: string) => `spine:${albumId}`;
export const faceKey = (albumId: string) => `face:${albumId}`;

export function rowPlaces(
  row: ShelfRow,
  facing: string | null,
  leaving: readonly string[],
  size: { width: number; faceSize: number },
): Places {
  const at = row.cells.findIndex((c) => c.record && c.record.album.id === facing);
  const { before, after } = facePlacement(row, at, size);
  const places = new Map<string, Place>();
  row.cells.forEach((cell, i) => {
    const x = cell.x + (at >= 0 && i > at ? after : before);
    const id = cell.record?.album.id;
    if (!id) {
      places.set(`divider:${cell.divider}`, { x, width: cell.width, open: 1 });
      return;
    }
    places.set(spineKey(id), { x, width: cell.width, open: 1 });
    if (i === at || leaving.includes(id)) {
      places.set(faceKey(id), {
        x: x + cell.width,
        width: size.faceSize,
        open: i === at ? 1 : 0,
        spine: { key: spineKey(id), width: cell.width },
      });
    }
  });
  return places;
}

/** Everything part of the way (0 to 1) between two arrangements. A cover that
 *  is new in `to` starts folded against its spine. */
export function between(from: Places, to: Places, progress: number): Places {
  const start = startOf(from, to);
  return new Map(
    [...to].map(([key, end]) => {
      const a = start.get(key)!;
      const mix = (p: number, q: number) => p + (q - p) * progress;
      return [key, { ...end, x: mix(a.x, end.x), open: mix(a.open, end.open) }];
    }),
  );
}

/** Whether two arrangements look the same. */
export function samePlaces(a: Places, b: Places): boolean {
  return (
    a.size === b.size &&
    [...a].every(([key, p]) => {
      const q = b.get(key);
      return q && q.x === p.x && q.width === p.width && q.open === p.open;
    })
  );
}

export function startOf(from: Places, to: Places): Places {
  return new Map(
    [...to].map(([key, end]) => {
      const known = from.get(key);
      if (known) return [key, known];
      const spine = end.spine && from.get(end.spine.key);
      return [
        key,
        spine ? { ...end, x: spine.x + end.spine!.width, open: 0 } : end,
      ];
    }),
  );
}
