import { describe, expect, it } from "vitest";

import { splitEdition } from "./albumTitle";

describe("splitEdition", () => {
  it.each([
    ["Hot Space (2011 Deluxe Remaster) 1", "Hot Space", "2011 Deluxe Remaster 1"],
    ["Wolf [Explicit]", "Wolf", "Explicit"],
    ["Santana (Legacy Edition) (1)", "Santana", "Legacy Edition 1"],
    ["Fallout 4 (Original Game Soundtrack)", "Fallout 4", "Original Game Soundtrack"],
    ["Stay With Me - Single", "Stay With Me", "Single"],
  ])("%s", (name, title, edition) => {
    expect(splitEdition(name)).toEqual({ title, edition });
  });

  it.each([
    "In Rainbows",
    "Led Zeppelin II",
    "(What's the Story) Morning Glory?",
    "Sweet Epiphany (Live)",
    "1984",
    "[Explicit]",
  ])("leaves %s alone", (name) => {
    expect(splitEdition(name)).toEqual({ title: name, edition: "" });
  });
});
