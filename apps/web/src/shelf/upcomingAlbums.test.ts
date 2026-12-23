import { describe, expect, it } from "vitest";

import type { Track } from "../api/types";
import { upcomingAlbums } from "./upcomingAlbums";

const songs = ["a1", "a2", "b1", "a3", "b2", "c1", "x"];
const queue = { items: songs.map((id) => ({ item_id: `q-${id}`, track_id: id })) };
const meta = new Map<string, Track>(
  songs
    .filter((id) => id !== "x")
    .map((id) => [id, { id, title: id, albumId: id[0]! }]),
);
const at = (now_playing_index: number | null, max = 9) =>
  upcomingAlbums({ queue, now_playing_index }, meta, max).map((u) => [
    u.track.albumId,
    u.index,
  ]);

describe("upcomingAlbums", () => {
  it("lists each later album once, at its first song", () => {
    expect(at(0)).toEqual([["b", 2], ["c", 5]]);
    expect(at(2)).toEqual([["a", 3], ["c", 5]]);
  });

  it("is empty with nothing playing or nothing left", () => {
    expect(at(null)).toEqual([]);
    expect(at(6)).toEqual([]);
  });

  it("stops at the limit", () => {
    expect(at(0, 1)).toEqual([["b", 2]]);
  });
});
