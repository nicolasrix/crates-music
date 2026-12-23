import { describe, expect, it } from "vitest";

import type { Album } from "../api/types";
import {
  defaultFace,
  facePlacement,
  discography,
  packRows,
  sectionStarts,
  singleRow,
  sortShelf,
  spineWidth,
  type ShelfRow,
  type ShelfSort,
} from "./shelfLayout";

const album = (id: string, over: Partial<Album> = {}): Album => ({
  id,
  name: id,
  artist: "Artist",
  songCount: 10,
  duration: 2400,
  ...over,
});
const ink = { inkOrder: () => 0 };
const ids = (list: Album[], sort: ShelfSort, query = "") =>
  sortShelf(list, sort, ink, query).map((r) => r.album.id);

describe("sortShelf", () => {
  it("keeps one- and two-track releases on their own shelf", () => {
    const list = [album("lp"), album("single", { songCount: 1 })];
    expect(ids(list, "added")).toEqual(["lp"]);
    expect(ids(list, "singles")).toEqual(["single"]);
  });

  it("finds records of any length, ignoring case and accents", () => {
    const list = [
      album("Homogenic", { artist: "Björk" }),
      album("Jóga", { artist: "Björk", songCount: 1 }),
      album("Dummy"),
    ];
    expect(ids(list, "added", "BJORK")).toEqual(["Homogenic", "Jóga"]);
  });

  it("puts records without a year last", () => {
    const list = [album("none"), album("new", { year: 2020 }), album("old", { year: 1959 })];
    const sorted = sortShelf(list, "year", ink);
    expect(sorted.map((r) => r.album.id)).toEqual(["old", "new", "none"]);
    expect(sorted.map((r) => r.section)).toEqual(["50s", "20s", "?"]);
  });

  it("files The Beatles under B", () => {
    const list = [album("c", { artist: "Can" }), album("b", { artist: "The Beatles" }), album("n", { artist: "2Pac" })];
    expect(sortShelf(list, "artist", ink).map((r) => r.section)).toEqual(["#", "B", "C"]);
  });

  it("does not reorder the caller's list", () => {
    const list = [album("b", { year: 2 }), album("a", { year: 1 })];
    sortShelf(list, "year", ink);
    expect(list.map((a) => a.id)).toEqual(["b", "a"]);
  });
});

describe("genre, played and random shelves", () => {
  it("puts the biggest genre first and unplaced records last", () => {
    const list = [
      album("x"), album("y"), album("z"),
      album("j", { genre: "Jazz" }),
      album("h1", { genre: "Hip Hop" }), album("h2", { genre: "Rap" }),
    ];
    const sorted = sortShelf(list, "genre", ink);
    expect(sorted.map((r) => r.section)).toEqual([
      "hip-hop", "hip-hop", "jazz", "other", "other", "other",
    ]);
  });

  it("keeps equally big genres together", () => {
    const list = ["Jazz", "Reggae", "Jazz", "Reggae"].map((genre, i) => album(`g${i}`, { genre }));
    const sections = sortShelf(list, "genre", ink).map((r) => r.section);
    expect(sections).toEqual(["jazz", "jazz", "reggae", "reggae"]);
  });

  it("shows only played records, most played first", () => {
    const list = [album("a", { playCount: 2 }), album("never"), album("b", { playCount: 9 })];
    expect(ids(list, "played")).toEqual(["b", "a"]);
  });

  it("shuffles the same way for the same seed only", () => {
    const list = Array.from({ length: 40 }, (_, i) => album(`r${i}`));
    const order = (seed: number) =>
      sortShelf(list, "random", { ...ink, seed }).map((r) => r.album.id);
    expect(order(1)).toEqual(order(1));
    expect(order(1)).not.toEqual(order(2));
    expect([...order(1)].sort()).toEqual(list.map((a) => a.id).sort());
  });
});

describe("other shelves", () => {
  it("lists a discography oldest first, singles included", () => {
    const list = [album("late", { year: 2001 }), album("single", { year: 1990, songCount: 1 })];
    expect(discography(list).map((r) => r.album.id)).toEqual(["single", "late"]);
  });

  it("lays a scrolling row end to end", () => {
    const { cells } = singleRow(discography([album("a"), album("b"), album("c")]));
    expect(cells[2]!.x).toBeCloseTo(cells[0]!.width + cells[1]!.width);
  });
});

describe("packRows", () => {
  const many = Array.from({ length: 300 }, (_, i) =>
    album(`a${i}`, {
      year: 1950 + Math.floor(i / 4),
      duration: 600 + ((i * 977) % 5000),
    }),
  );
  const end = (row: ReturnType<typeof packRows>[number]) => {
    const last = row.cells.at(-1)!;
    return last.x + last.width;
  };

  it.each([
    [320, 170, 3],
    [390, 210, 3],
    [768, 230, 1],
    [1440, 265, 1],
    [2560, 330, 1],
  ])("fills every row exactly at %ipx", (width, faceSize, faceEvery) => {
    for (const sort of ["year", "added"] as const) {
      const records = sortShelf(many, sort, ink);
      const rows = packRows(records, { width, faceSize, faceEvery, dividers: sort === "year" });
      rows.forEach((row, i) => {
        const room = width - (row.hasFace ? faceSize : 0);
        if (i < rows.length - 1) expect(end(row)).toBeCloseTo(room, 3);
        else expect(end(row)).toBeLessThanOrEqual(room + 0.001);
      });
      const placed = rows.flatMap((r) => r.cells.flatMap((c) => c.record?.album.id ?? []));
      expect(placed).toEqual(records.map((r) => r.album.id));
    }
  });

  it("never leaves a divider at the end of a row", () => {
    const rows = packRows(sortShelf(many, "year", ink), {
      width: 390, faceSize: 210, faceEvery: 3, dividers: true,
    });
    expect(rows.every((r) => r.cells.at(-1)!.record)).toBe(true);
  });

  it("does not try to face records out where they would not fit", () => {
    const rows = packRows(sortShelf(many, "added", ink), {
      width: 200, faceSize: 170, faceEvery: 1, dividers: false,
    });
    expect(rows.some((r) => r.hasFace)).toBe(false);
  });

  it("handles an empty shelf and an unmeasured page", () => {
    const opts = { width: 0, faceSize: 200, faceEvery: 1, dividers: false };
    expect(packRows(sortShelf(many, "added", ink), opts)).toEqual([]);
    expect(packRows([], { ...opts, width: 800 })).toEqual([]);
  });

  it("makes longer records wider", () => {
    expect(spineWidth(album("long", { duration: 4500 }))).toBeGreaterThan(
      spineWidth(album("short", { duration: 1500 })),
    );
  });
});

describe("facing a record out", () => {
  const row = (hasFace: boolean): ShelfRow => ({
    hasFace,
    cells: ["a", "b", "c", "d"].map((id, i) => ({
      record: { album: album(id), title: id, section: i < 2 ? "50s" : "60s" },
      x: i * 90,
      width: 90,
    })),
  });

  it("slides later spines along when the row has room", () => {
    expect(facePlacement(row(true), 1, { width: 560, faceSize: 200 })).toEqual({
      before: 0,
      after: 200,
    });
  });

  it("stays on screen at every position when it has none", () => {
    for (const i of [0, 1, 2, 3]) {
      const { before } = facePlacement(row(false), i, { width: 360, faceSize: 200 });
      const { x, width } = row(false).cells[i]!;
      const left = before + x + width;
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left + 200).toBeLessThanOrEqual(360);
    }
  });

  it("prefers the playing record, even in a row without room", () => {
    expect(defaultFace(row(true), 0, "c")).toBe("c");
    expect(defaultFace(row(false), 0, "c")).toBe("c");
    expect(defaultFace(row(false), 0, "elsewhere")).toBeNull();
    expect(["a", "b", "c", "d"]).toContain(defaultFace(row(true), 9, undefined));
  });

  it("lists each section once, at its first row", () => {
    expect(sectionStarts([row(true), row(true)])).toEqual([
      { section: "50s", row: 0 },
      { section: "60s", row: 0 },
    ]);
  });
});
