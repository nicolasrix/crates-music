import { describe, expect, it } from "vitest";

import type { ShelfRow } from "../shelf/shelfLayout";
import { between, faceKey, rowPlaces, spineKey, type Places } from "./rowPlaces";

const WIDTHS = [30, 50, 40, 60, 20];
const FACE = 200;
const row = (hasFace: boolean): ShelfRow => {
  let x = 0;
  return {
    hasFace,
    cells: WIDTHS.map((width, i) => {
      const id = String(i);
      const cell = {
        x,
        width,
        record: { album: { id, name: id }, title: id },
      };
      x += width;
      return cell;
    }),
  } as unknown as ShelfRow;
};
const size = (hasFace: boolean) => ({
  width: 200 + (hasFace ? FACE : 0),
  faceSize: FACE,
});

/** Left to right: every spine, each followed by whatever shows of its cover. */
function gaps(places: Places): number[] {
  const edges: [number, number][] = [];
  WIDTHS.forEach((width, i) => {
    const spine = places.get(spineKey(String(i)))!;
    edges.push([spine.x, spine.x + width]);
    const face = places.get(faceKey(String(i)));
    if (face) edges.push([face.x, face.x + face.open * FACE]);
  });
  return edges.slice(1).map(([left], i) => Math.abs(left - edges[i]![1]));
}

describe("turning a record", () => {
  for (const hasFace of [true, false]) {
    it(`never opens a gap or an overlap (room for a cover: ${hasFace})`, () => {
      for (const a of ["0", "1", "2", "3", "4"]) {
        for (const b of ["0", "1", "2", "3", "4"]) {
          if (a === b) continue;
          const from = rowPlaces(row(hasFace), a, [], size(hasFace));
          const to = rowPlaces(row(hasFace), b, [a], size(hasFace));
          for (const p of [0, 0.1, 0.35, 0.5, 0.8, 1]) {
            expect(Math.max(...gaps(between(from, to, p)))).toBeLessThan(1e-9);
          }
        }
      }
    });
  }

  it("stays closed up when interrupted half way", () => {
    const at = (id: string, leaving: string[]) =>
      rowPlaces(row(true), id, leaving, size(true));
    const halfway = between(at("0", []), at("3", ["0"]), 0.4);
    for (const p of [0, 0.3, 0.7, 1]) {
      const now = between(halfway, at("1", ["0", "3"]), p);
      expect(Math.max(...gaps(now))).toBeLessThan(1e-9);
    }
  });

  it("keeps the whole cover on the plank", () => {
    for (const id of ["0", "2", "4"]) {
      const face = rowPlaces(row(false), id, [], size(false)).get(faceKey(id))!;
      expect(face.x + FACE).toBeLessThanOrEqual(200);
    }
  });
});
