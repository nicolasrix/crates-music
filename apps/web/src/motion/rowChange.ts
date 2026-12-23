// One plank of the shelf when other records stand on it: a filter is typed, the
// queue moves on. Records that go fold away, records that come slide in from the
// end or unfold, and the rest close up. The order never changes, so nothing
// has to pass anything.

/** What a record takes up on the plank, left to right. */
export interface Tile {
  key: string;
  x: number;
  width: number;
}

export interface TileMove {
  from: { x: number; width: number };
  to: { x: number; width: number };
}

/** How to get from one row to the other, for every record in either; null when
 *  records changed order and there is no such way. */
export function rowChange(
  before: readonly Tile[],
  after: readonly Tile[],
  rowWidth: number,
): Map<string, TileMove> | null {
  const was = new Map(before.map((t) => [t.key, t]));
  const will = new Map(after.map((t) => [t.key, t]));
  const stay = after.filter((t) => was.has(t.key));
  const stayed = before.filter((t) => will.has(t.key));
  if (stay.some((t, i) => t.key !== stayed[i]!.key)) return null;

  const moves = new Map<string, TileMove>();
  if (stay.length === 0) {
    // Another row altogether pushes this one out.
    const by = Math.max(rowWidth, endOf(before.at(-1)));
    for (const t of before) moves.set(t.key, { from: box(t), to: box(t, -by) });
    for (const t of after) moves.set(t.key, { from: box(t, by), to: box(t) });
    return moves;
  }

  // Leavers fold against the right edge of whoever stays before them.
  let edge = 0;
  for (const t of before) {
    const next = will.get(t.key);
    if (next) {
      edge = endOf(next);
      moves.set(t.key, { from: box(t), to: box(next) });
    } else {
      moves.set(t.key, { from: box(t), to: { x: edge, width: 0 } });
    }
  }

  // Newcomers unfold against the left edge of whoever stays after them. Those at
  // either end of the row come in from outside, unless someone has to fold there.
  const first = after.findIndex((t) => was.has(t.key));
  const last = after.indexOf(stay.at(-1)!);
  const start = was.get(after[first]!.key)!;
  let incoming = Math.max(rowWidth, endOf(before.at(-1)));
  after.forEach((t, i) => {
    if (was.has(t.key)) return;
    if (i > last) {
      moves.set(t.key, { from: { x: incoming, width: t.width }, to: box(t) });
      incoming += t.width;
    } else if (i < first && start.key === before[0]!.key) {
      const offset = after[first]!.x - t.x;
      moves.set(t.key, { from: { x: start.x - offset, width: t.width }, to: box(t) });
    } else {
      const next = after.slice(i).find((n) => was.has(n.key))!;
      moves.set(t.key, { from: { x: was.get(next.key)!.x, width: 0 }, to: box(t) });
    }
  });
  return moves;
}

/** The same row with some records under another name, so that they leave and come
 *  in elsewhere instead of passing the others. */
export const OLD = "old:";
export const renamed = (tiles: readonly Tile[], which: (key: string) => boolean) =>
  tiles.map((t) => (which(t.key) ? { ...t, key: OLD + t.key } : t));

const box = (t: Tile, by = 0) => ({ x: t.x + by, width: t.width });
const endOf = (t: Tile | undefined) => (t ? t.x + t.width : 0);

export const tileAt = ({ from, to }: TileMove, progress: number) => ({
  x: from.x + (to.x - from.x) * progress,
  width: from.width + (to.width - from.width) * progress,
});
