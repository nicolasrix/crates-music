import { describe, expect, it } from "vitest";

import {
  albumPath,
  detailId,
  movedTo,
  SHELF_VIEWS,
  shelfPath,
  shelfViewFrom,
  sleeveHasPlayer,
} from "./recordPages";

describe("record routes", () => {
  it("round-trips every shelf through the URL", () => {
    for (const { view } of SHELF_VIEWS) {
      expect(shelfViewFrom(shelfPath(view).slice(1))).toBe(view);
    }
    expect(shelfViewFrom("?by=nonsense")).toBeNull();
    expect(shelfViewFrom("")).toBeNull();
  });

  it("round-trips album ids and survives a malformed URL", () => {
    expect(detailId(albumPath("a/b c"), "albums")).toBe("a/b c");
    expect(detailId("/albums/%E0%A4%A", "albums")).toBeNull();
    expect(detailId("/artists/ar1", "albums")).toBeNull();
    expect(detailId("/albums/recent", "albums")).toBeNull();
  });

  it.each([
    ["/shelf", "/"],
    ["/station", "/"],
    ["/albums", "/?by=artist"],
    ["/artists", "/?by=artist"],
    ["/albums/recent", "/?by=added"],
    ["/artists/most-played", "/?by=played"],
    ["/albums/random", "/?by=random"],
    ["/sleeve/al%2F1", "/albums/al%2F1"],
  ])("moves %s to %s", (from, to) => {
    expect(movedTo(from)).toBe(to);
  });

  it.each(["/", "/sleeve", "/albums/al1", "/artists/ar1", "/tracks/recent"])(
    "leaves %s alone",
    (path) => expect(movedTo(path)).toBeNull(),
  );

  it("only drop the player bar when the page shows the playing song", () => {
    expect(sleeveHasPlayer("/sleeve", "al1")).toBe(true);
    expect(sleeveHasPlayer("/albums/al1", "al1")).toBe(true);
    expect(sleeveHasPlayer("/albums/al2", "al1")).toBe(false);
    expect(sleeveHasPlayer("/sleeve", undefined)).toBe(false);
    expect(sleeveHasPlayer("/", "al1")).toBe(false);
  });
});
