// Recommender picks for a set of seed songs, as records and artists we can
// draw. Ids the library doesn't know (any more) are dropped.

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { listArtists } from "../api/client";
import { fetchSimilarAlbums, fetchSimilarArtists } from "../api/recommend";
import type { Album, Artist } from "../api/types";
import { useLibrary } from "./useLibrary";

const PICKS = 12;
const STALE_MS = 5 * 60_000;

export function useSimilarRecords(
  seedTrackIds: readonly string[],
  albumId: string,
): Album[] {
  const { byId } = useLibrary();
  const q = useQuery({
    queryKey: ["similar-albums", albumId],
    queryFn: () =>
      fetchSimilarAlbums({
        seedTrackIds,
        excludeAlbumIds: [albumId],
        n: PICKS,
      }),
    enabled: seedTrackIds.length > 0,
    staleTime: STALE_MS,
  });
  return useMemo(
    () => (q.data?.results ?? []).flatMap((r) => byId.get(r.album_id) ?? []),
    [q.data, byId],
  );
}

/** `key` names what the seeds stand for, an album or an artist. */
export function useSimilarArtists(
  seedTrackIds: readonly string[],
  artistId: string | undefined,
  key: string,
): Artist[] {
  const enabled = seedTrackIds.length > 0;
  const q = useQuery({
    queryKey: ["similar-artists", key],
    queryFn: () =>
      fetchSimilarArtists({
        seedTrackIds,
        ...(artistId ? { excludeArtistIds: [artistId] } : {}),
        n: PICKS,
      }),
    enabled,
    staleTime: STALE_MS,
  });
  const artistsQ = useQuery({
    queryKey: ["artists"],
    queryFn: listArtists,
    enabled,
    staleTime: STALE_MS,
  });
  return useMemo(() => {
    const byId = new Map((artistsQ.data ?? []).map((a) => [a.id, a]));
    return (q.data?.results ?? []).flatMap((r) => byId.get(r.artist_id) ?? []);
  }, [q.data, artistsQ.data]);
}
