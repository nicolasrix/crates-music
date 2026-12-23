import { describe, expect, it } from "vitest";

import type { Track } from "../api/types";
import { recordsOf } from "./playlistRecords";

const song = (id: string, albumId?: string): Track => ({
  id,
  title: id,
  album: `name of ${albumId}`,
  ...(albumId ? { albumId } : {}),
});

describe("recordsOf", () => {
  it("lists each record once, in playlist order", () => {
    const library = new Map([["b", { id: "b", name: "B side", year: 1999 }]]);
    const records = recordsOf(
      [song("1", "b"), song("2", "a"), song("3", "b"), song("4")],
      library,
    );
    expect(records).toEqual([
      { id: "b", name: "B side", year: 1999 },
      { id: "a", name: "name of a" },
    ]);
  });
});
