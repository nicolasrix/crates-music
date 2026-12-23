// Artwork colour for list pages (search, liked, station): the first candidate
// with a cover, or the playing song when there is none.
//
// Pass `pending` while the candidates are still loading: the page then keeps
// the colour it has instead of passing through the playing song's.

import { useRef } from "react";
import { coverArtUrl } from "../api/client";
import { firstWithCover, trackTint, type TintSource } from "../color/pageTint";
import { usePlayer } from "../player/PlayerContext";
import { useCoverPalette, type Palette } from "./ArtworkPalette";

export function usePageTint(
  candidates: readonly (TintSource | null | undefined)[],
  pending = false,
): Palette | null {
  const { nowPlaying } = usePlayer();
  const source = pending
    ? null
    : firstWithCover([...candidates, trackTint(nowPlaying)]);
  const palette = useCoverPalette(
    source ? coverArtUrl(source.coverArt, 600, source.name) : null,
  );
  // Keep the previous colour while the next cover is being read; otherwise
  // the page flashes to neutral on every new search.
  const last = useRef<Palette | null>(null);
  if (palette) last.current = palette;
  return source || pending ? (palette ?? last.current) : null;
}
