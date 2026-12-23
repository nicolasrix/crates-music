// The playlist view of the shelf: one row of records per playlist.

import { useQuery } from "@tanstack/react-query";
import { Play, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { getPlaylist, listPlaylists } from "../api/playlists";
import type { Album, PlaylistSummary } from "../api/types";
import { useCreatePlaylist } from "../components/useCreatePlaylist";
import { Link } from "../router";
import { usePlayback } from "../sync/usePlayback";
import { recordsOf } from "./playlistRecords";
import { RecordRow } from "./RecordRow";

export function PlaylistShelves({
  library,
  query,
}: {
  library: ReadonlyMap<string, Album>;
  query: string;
}) {
  const q = useQuery({
    queryKey: ["playlists"],
    queryFn: listPlaylists,
    staleTime: 60_000,
  });
  const { create, creating } = useCreatePlaylist();
  const needle = query.trim().toLowerCase();
  const shown = (q.data ?? []).filter((p) =>
    p.name.toLowerCase().includes(needle),
  );
  return (
    <>
      <div className="shelf-note">
        <button type="button" onClick={() => void create()} disabled={creating}>
          <Plus size={20} strokeWidth={3} aria-hidden /> new playlist
        </button>
      </div>
      {q.isPending && <p className="shelf-note">loading your playlists…</p>}
      {q.isError && <p className="shelf-note">couldn’t load your playlists.</p>}
      {q.isSuccess && shown.length === 0 && (
        <p className="shelf-note">
          {needle ? `no playlist matches “${query}”.` : "no playlists yet."}
        </p>
      )}
      {shown.map((p) => (
        <PlaylistShelf key={p.id} playlist={p} library={library} />
      ))}
    </>
  );
}

function PlaylistShelf({
  playlist,
  library,
}: {
  playlist: PlaylistSummary;
  library: ReadonlyMap<string, Album>;
}) {
  const ref = useRef<HTMLElement>(null);
  // Opening a playlist costs one request per song, so rows load as they come
  // near the screen. The key is the playlist page's own.
  const near = useNear(ref);
  const q = useQuery({
    queryKey: ["playlist", playlist.id],
    queryFn: () => getPlaylist(playlist.id),
    enabled: near,
    staleTime: 60_000,
  });
  const { playList } = usePlayback();
  const tracks = q.data?.tracks;
  const records = useMemo(
    () => recordsOf(tracks ?? [], library),
    [tracks, library],
  );
  const songs = q.data?.trackIds.length ?? playlist.songCount;
  const source = { kind: "playlist", id: playlist.id };

  return (
    <section className="playlist-shelf" ref={ref}>
      <header>
        <button
          type="button"
          className="playlist-play"
          disabled={!tracks?.length}
          onClick={() => tracks && playList(tracks, 0, source)}
          aria-label={`play ${playlist.name}`}
        >
          <Play size={22} fill="currentColor" strokeWidth={0} />
        </button>
        <h2>
          <Link to={`/playlists/${playlist.id}`}>{playlist.name}</Link>
        </h2>
        {songs !== undefined && (
          <span>
            {songs} {songs === 1 ? "song" : "songs"}
          </span>
        )}
      </header>
      {q.isError ? (
        <p className="shelf-note">couldn’t load this playlist.</p>
      ) : tracks && records.length === 0 ? (
        <p className="shelf-note">no songs in here yet.</p>
      ) : (
        <RecordRow
          albums={records}
          label={`records in ${playlist.name}`}
          onPlay={(albumId) =>
            tracks &&
            playList(
              tracks,
              Math.max(0, tracks.findIndex((t) => t.albumId === albumId)),
              source,
            )
          }
        />
      )}
    </section>
  );
}

/** True once the element has come within a screen of the viewport. */
function useNear(ref: { current: HTMLElement | null }): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    const observer = new IntersectionObserver(
      (entries) => entries.some((e) => e.isIntersecting) && setNear(true),
      { rootMargin: "100%" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, near]);
  return near;
}
