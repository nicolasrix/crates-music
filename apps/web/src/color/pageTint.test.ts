import { describe, expect, it } from "vitest";

import { firstWithCover, trackTint } from "./pageTint";

describe("trackTint", () => {
  it("names the cover after the album, as the player bar does", () => {
    expect(
      trackTint({ id: "t", title: "So What", album: "Kind of Blue", coverArt: "c" }),
    ).toEqual({ coverArt: "c", name: "Kind of Blue" });
  });

  it("falls back to the title, and to nothing without a track", () => {
    expect(trackTint({ id: "t", title: "So What" })).toEqual({
      coverArt: undefined,
      name: "So What",
    });
    expect(trackTint(null)).toBeNull();
    expect(trackTint(undefined)).toBeNull();
  });
});

describe("firstWithCover", () => {
  it("skips missing entries and entries without artwork", () => {
    const wanted = { coverArt: "c2", name: "b" };
    expect(
      firstWithCover([null, undefined, { name: "a" }, wanted, { coverArt: "c3", name: "c" }]),
    ).toBe(wanted);
  });

  it("returns null when nothing has artwork", () => {
    expect(firstWithCover([])).toBeNull();
    expect(firstWithCover([null, { name: "a" }])).toBeNull();
  });
});
