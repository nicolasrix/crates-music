import type { Album, Track } from "../api/types";

/** The records a list of songs comes from, in order of first appearance.
 *  Songs from albums the library no longer lists still get a spine. */
export function recordsOf(
  tracks: readonly Track[],
  library: ReadonlyMap<string, Album>,
): Album[] {
  const records = new Map<string, Album>();
  for (const t of tracks) {
    if (!t.albumId || records.has(t.albumId)) continue;
    records.set(
      t.albumId,
      library.get(t.albumId) ?? {
        id: t.albumId,
        name: t.album ?? t.title,
        ...(t.artist ? { artist: t.artist } : {}),
        ...(t.coverArt ? { coverArt: t.coverArt } : {}),
      },
    );
  }
  return [...records.values()];
}
