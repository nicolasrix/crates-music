import { describe, expect, it } from "vitest";

import { isRecordPage, sleeveAlbumId, sleeveHasPlayer, sleevePath } from "./recordPages";

describe("record pages", () => {
  it("cover the shelf and every sleeve, nothing else", () => {
    expect(["/shelf", "/sleeve", "/sleeve/al1"].every(isRecordPage)).toBe(true);
    expect(["/", "/albums/al1", "/sleeves"].some(isRecordPage)).toBe(false);
  });

  it("round-trips album ids and survives a malformed URL", () => {
    expect(sleeveAlbumId(sleevePath("a/b c"))).toBe("a/b c");
    expect(sleeveAlbumId("/sleeve/%E0%A4%A")).toBeNull();
    expect(sleeveAlbumId("/sleeve")).toBeNull();
  });

  it("only drop the player bar when the page shows the playing song", () => {
    expect(sleeveHasPlayer("/sleeve", "al1")).toBe(true);
    expect(sleeveHasPlayer("/sleeve/al1", "al1")).toBe(true);
    expect(sleeveHasPlayer("/sleeve/al2", "al1")).toBe(false);
    expect(sleeveHasPlayer("/sleeve", undefined)).toBe(false);
    expect(sleeveHasPlayer("/shelf", "al1")).toBe(false);
  });
});
