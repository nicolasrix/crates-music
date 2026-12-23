import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { listAllAlbums } from "../api/client";
import type { Album } from "../api/types";

const NONE: Album[] = [];
export const LIBRARY_KEY = ["albums", "newest", "all"] as const;

/** Every album, newest first. One cached request behind all shelves. */
export function useLibrary() {
  const query = useQuery({
    queryKey: LIBRARY_KEY,
    queryFn: () => listAllAlbums("newest"),
    staleTime: 60_000,
  });
  const albums = query.data ?? NONE;
  const byId = useMemo(() => new Map(albums.map((a) => [a.id, a])), [albums]);
  return { query, albums, byId };
}
