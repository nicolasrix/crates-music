// Which cover colours a list page. Detail pages have one obvious cover; list
// pages offer candidates in order of preference and take the first with art.

import type { Track } from "../api/types";

/** Anything with artwork. Albums and artists already have this shape. */
export interface TintSource {
  coverArt?: string | undefined;
  name: string;
}

/** Tracks are named after their album so the cover URL (and so the cached
 *  palette) is the one the player bar uses. */
export function trackTint(track: Track | null | undefined): TintSource | null {
  if (!track) return null;
  return { coverArt: track.coverArt, name: track.album ?? track.title };
}

export function firstWithCover(
  candidates: readonly (TintSource | null | undefined)[],
): TintSource | null {
  return candidates.find((c) => !!c?.coverArt) ?? null;
}
