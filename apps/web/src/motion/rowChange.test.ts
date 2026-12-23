import { describe, expect, it } from "vitest";

import { renamed, rowChange, tileAt, type Tile } from "./rowChange";

const W = 100;
/** "a30 b70" as tiles standing side by side. */
const row = (text: string): Tile[] => {
  let x = 0;
  return text.split(" ").filter(Boolean).map((part) => {
    const tile = { key: part[0]!, x, width: Number(part.slice(1)) };
    x += tile.width;
    return tile;
  });
};

/** How far any two records are inside each other at some point on the way. */
function overlap(before: Tile[], after: Tile[]): number {
  const moves = [...rowChange(before, after, W)!.values()];
  let worst = 0;
  for (const p of [0, 0.1, 0.35, 0.5, 0.8, 1]) {
    const boxes = moves.map((m) => tileAt(m, p));
    boxes.forEach((a, i) =>
      boxes.slice(i + 1).forEach((b) => {
        const shared = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        worst = Math.max(worst, Math.min(shared, a.width, b.width));
      }),
    );
  }
  return worst;
}

describe("rowChange", () => {
  it.each([
    ["narrowing", "a20 b30 c20 d30", "b40 d60"],
    ["filling up from the next row", "a20 b30 c50", "b30 c50 e10 f10"],
    ["widening", "b40 d60", "a20 b30 c20 d30"],
    ["coming back from the row before", "c50 d50", "a20 b30 c50"],
    ["both at the front", "a20 b80", "x30 b70"],
    ["both at the end", "a60 b40", "a50 x30 y20"],
    ["nobody stays", "a50 b50", "x30 y70"],
    ["an empty row fills", "", "a50 b50"],
    ["everything goes", "a50 b50", ""],
  ])("keeps records apart while %s", (_, from, to) => {
    expect(overlap(row(from), row(to))).toBeLessThan(1e-6);
  });

  it("starts and ends where the records stand", () => {
    const [before, after] = [row("a20 b80"), row("b70 c30")];
    const moves = rowChange(before, after, W)!;
    expect(moves.get("b")).toEqual({
      from: { x: 20, width: 80 },
      to: { x: 0, width: 70 },
    });
    expect(moves.get("c")!.from.x).toBe(W);
    expect(moves.get("a")!.to.width).toBe(0);
  });

  it("folds a moved record away and unfolds it where it went", () => {
    const before = renamed(row("a20 b30 c50"), (k) => k === "c");
    const after = row("c50 a20 b30");
    expect(overlap(before, after)).toBeLessThan(1e-6);
    const moves = rowChange(before, after, W)!;
    expect(moves.get("old:c")!.to.width).toBe(0);
    expect(moves.get("c")!.to).toEqual({ x: 0, width: 50 });
  });

  it("gives up when the order changed", () => {
    expect(rowChange(row("a50 b50"), row("b50 a50"), W)).toBeNull();
  });
});
