// A playlist: its name, its records on one shelf, then its songs.

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Play, Plus, Shuffle, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  addTrackToPlaylist,
  deletePlaylist,
  getPlaylist,
  removeTrackFromPlaylist,
  renamePlaylist,
} from "../api/playlists";
import { suggestForPlaylist } from "../api/recommend";
import { Cover } from "../components/Cover";
import { DownloadAllButton } from "../components/DownloadAllButton";
import { Layout } from "../components/Layout";
import { RecordNav } from "../components/RecordNav";
import { TrackTable } from "../components/TrackTable";
import { useCoverInk } from "../color/inkStore";
import { navigate } from "../router";
import { recordsOf } from "../shelf/playlistRecords";
import { RecordRow } from "../shelf/RecordRow";
import { recordStyle } from "../shelf/recordStyle";
import { useLibrary } from "../shelf/useLibrary";
import { usePageInk } from "../shelf/usePageInk";
import { usePlayMode } from "../player/PlayModeContext";
import { usePlayback } from "../sync/usePlayback";
import { useToast } from "../toast/ToastContext";
import { fmtDuration } from "../utils/format";
import { playlistAddMessage } from "../utils/playlistAddMessage";
import type { PlaylistWithTracks, Track } from "../api/types";

export function Playlist({ id }: { id: string }) {
  const q = useQuery({
    queryKey: ["playlist", id],
    queryFn: () => getPlaylist(id),
  });
  const { byId } = useLibrary();
  const records = useMemo(
    () => recordsOf(q.data?.tracks ?? [], byId),
    [q.data?.tracks, byId],
  );
  // A playlist has no artwork of its own; it takes its first record's inks.
  const ink = useCoverInk(records[0]?.coverArt, records[0]?.name ?? "");
  usePageInk(q.data ? ink : null);
  const { playSingle, playList } = usePlayback();
  const { mode } = usePlayMode();
  const queryClient = useQueryClient();
  const toast = useToast();

  // Lightweight dialogs — same prompt-based UX as new-playlist creation
  // in Sidebar. Once a proper modal primitive lands, swap these two and
  // Sidebar's create flow over together.
  async function handleRename() {
    if (!q.data) return;
    const raw = window.prompt("rename playlist", q.data.playlist.name);
    if (raw === null) return;
    const name = raw.trim();
    if (name.length === 0 || name === q.data.playlist.name) return;
    try {
      await renamePlaylist(id, name);
      // Refresh both surfaces: this page's hero/breadcrumb and the
      // sidebar list. Same key as TrackRowMenu and Sidebar use.
      await queryClient.invalidateQueries({ queryKey: ["playlist", id] });
      await queryClient.invalidateQueries({ queryKey: ["playlists"] });
    } catch (e) {
      toast(`couldn't rename playlist: ${(e as Error).message}`, {
        variant: "error",
      });
    }
  }

  // Two-step delete (same pattern as admin delete-user): window.confirm
  // is suppressed in iOS standalone PWAs, where it returns false — the
  // delete would silently never fire on the installed app.
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  useEffect(() => {
    if (!confirmingDelete) return;
    const t = setTimeout(() => setConfirmingDelete(false), 5000);
    return () => clearTimeout(t);
  }, [confirmingDelete]);

  async function handleDelete() {
    if (!q.data) return;
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      toast(`tap delete again to remove “${q.data.playlist.name}”`);
      return;
    }
    setConfirmingDelete(false);
    try {
      await deletePlaylist(id);
      await queryClient.invalidateQueries({ queryKey: ["playlists"] });
      // The current route is now stale — navigate home rather than leave
      // the user staring at a deleted playlist's tracks.
      navigate("/");
    } catch (e) {
      toast(`couldn't delete playlist: ${(e as Error).message}`, {
        variant: "error",
      });
    }
  }

  // Suggestion state. Local, ephemeral — refetched on every "suggest"
  // click. Tracks added to the playlist are spliced out optimistically
  // so the user can keep adding without the row they just acted on
  // hanging around.
  const [suggestState, setSuggestState] = useState<
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "ready"; tracks: Track[] }
    | { kind: "empty" }
    | { kind: "all_unindexed" }
    | { kind: "error"; message: string }
  >({ kind: "idle" });
  const [addingId, setAddingId] = useState<string | null>(null);

  async function handleSuggest() {
    if (!q.data) return;
    const trackIds = q.data.tracks.map((t) => t.id);
    if (trackIds.length === 0) return;
    setSuggestState({ kind: "loading" });
    try {
      const result = await suggestForPlaylist(trackIds);
      if (result.allSeedsUnindexed) {
        setSuggestState({ kind: "all_unindexed" });
        return;
      }
      if (result.tracks.length === 0) {
        setSuggestState({ kind: "empty" });
        return;
      }
      setSuggestState({ kind: "ready", tracks: result.tracks });
    } catch (e) {
      setSuggestState({ kind: "error", message: (e as Error).message });
    }
  }

  async function handleAddSuggestion(track: Track) {
    if (addingId) return;
    setAddingId(track.id);
    try {
      const result = await addTrackToPlaylist(id, track.id);
      // Success is silent here — the track appearing in the list below is
      // the feedback. A duplicate isn't: the row would vanish from the
      // suggestions with nothing to show for it, so say why.
      if (result.added === 0) {
        const name = q.data?.playlist.name ?? "this playlist";
        const { message, variant } = playlistAddMessage(name, result);
        toast(message, { variant });
      }
      // Refresh the playlist body so the tracklist + count + duration
      // reflect the new track without a manual reload.
      await queryClient.invalidateQueries({ queryKey: ["playlist", id] });
      // Remove from the suggestions panel so the user doesn't add it
      // twice. Cheaper than refetching — the remaining suggestions
      // were ranked against the prior playlist state, but they're still
      // valid; one more track in the playlist won't change the rank
      // ordering meaningfully for a casual "find more" workflow.
      setSuggestState((s) =>
        s.kind === "ready"
          ? { kind: "ready", tracks: s.tracks.filter((t) => t.id !== track.id) }
          : s
      );
    } catch (e) {
      toast(`couldn't add track: ${(e as Error).message}`, { variant: "error" });
    } finally {
      setAddingId(null);
    }
  }

  // Remove a track from the playlist. Optimistic: patch the ["playlist", id]
  // cache immediately (so the row disappears and rapid successive removes
  // each read a fresh membership), then persist by replacing against the RAW
  // stored ids — never the hydrated tracks, so an id that failed to hydrate
  // this load isn't dropped. Roll back + toast on failure.
  async function handleRemove(track: Track) {
    const key = ["playlist", id] as const;
    const current = queryClient.getQueryData<PlaylistWithTracks>(key);
    if (!current) return;
    const nextTrackIds = current.trackIds.filter((t) => t !== track.id);
    queryClient.setQueryData<PlaylistWithTracks>(key, {
      ...current,
      tracks: current.tracks.filter((t) => t.id !== track.id),
      trackIds: nextTrackIds,
    });
    try {
      await removeTrackFromPlaylist(id, track.id, current.trackIds);
      // Refresh the sidebar list (song counts) — cheap, and the playlist
      // body already reflects the removal optimistically.
      await queryClient.invalidateQueries({ queryKey: ["playlists"] });
      toast("removed from playlist");
    } catch (e) {
      queryClient.setQueryData(key, current); // rollback
      toast(`couldn't remove track: ${(e as Error).message}`, {
        variant: "error",
      });
    }
  }

  if (!q.data) {
    return (
      <Layout head={null}>
        <div className="record is-empty">
          <RecordNav />
          <h1>{q.isError ? "can’t find this playlist" : "loading…"}</h1>
        </div>
      </Layout>
    );
  }

  const { playlist, tracks } = q.data;
  const playlistSource = { kind: "playlist", id: playlist.id };
  const totalSeconds = tracks.reduce((sum, t) => sum + (t.duration ?? 0), 0);

  return (
    <Layout head={null}>
      <div className="record" style={recordStyle(ink, playlist.name)}>
        <div className="record-side is-wide">
          <RecordNav />
          <h1>{playlist.name}</h1>
          <p className="record-by">
            {tracks.length} {tracks.length === 1 ? "song" : "songs"}
            {totalSeconds > 0 && `, ${fmtDuration(totalSeconds)}`}
          </p>
          <div className="record-tools">
            <button
              type="button"
              className="record-play"
              disabled={tracks.length === 0}
              onClick={() => playList(tracks, 0, playlistSource)}
            >
              <Play size={20} fill="currentColor" strokeWidth={0} />
              play
            </button>
            {/* Turns the *mode* on rather than shuffling a copy of the
                list: the player bar's shuffle state and this button now
                mean the same thing, so toggling it off afterwards can
                still restore the playlist's own order. A playlist
                already started in smart shuffle keeps its recs. */}
            <button
              className="icon-btn"
              onClick={() =>
                playList(tracks, 0, playlistSource, mode === "in_order" ? "shuffle" : mode)
              }
              disabled={tracks.length === 0}
              aria-label="shuffle playlist"
              title="shuffle play"
            >
              <Shuffle size={18} strokeWidth={1.5} />
            </button>
            <button
              className="icon-btn"
              onClick={handleRename}
              aria-label="rename playlist"
              title="rename playlist"
            >
              <Pencil size={18} strokeWidth={1.5} />
            </button>
            <button
              className="icon-btn"
              onClick={handleSuggest}
              disabled={
                tracks.length === 0 || suggestState.kind === "loading"
              }
              aria-label="suggest more tracks"
              title="suggest more tracks like these"
            >
              <Sparkles size={18} strokeWidth={1.5} />
            </button>
            <DownloadAllButton tracks={tracks} label="download playlist for offline" />
            <button
              className="icon-btn"
              aria-pressed={confirmingDelete}
              onClick={handleDelete}
              aria-label={
                confirmingDelete ? "really delete playlist?" : "delete playlist"
              }
              title={
                confirmingDelete ? "really delete playlist?" : "delete playlist"
              }
            >
              <Trash2 size={18} strokeWidth={1.5} />
            </button>
          </div>
        </div>
        {records.length > 0 && (
          <RecordRow
            albums={records}
            label={`records in ${playlist.name}`}
            onPlay={(albumId) =>
              playList(
                tracks,
                Math.max(0, tracks.findIndex((t) => t.albumId === albumId)),
                playlistSource,
              )
            }
          />
        )}
        <div className="section">
          <TrackTable
            tracks={tracks}
            showAlbum
            onPlay={(i) => playList(tracks, i, playlistSource)}
            rowMenuExtras={(track) => [
              {
                key: "remove-from-playlist",
                label: "remove from playlist",
                icon: <X size={14} strokeWidth={1.5} />,
                onClick: () => void handleRemove(track),
              },
            ]}
          />
        </div>
        <SuggestionsPanel
          state={suggestState}
          addingId={addingId}
          onAdd={handleAddSuggestion}
          onPlay={(t) => playSingle(t, { kind: "playlist_suggestion", id: playlist.id })}
          onRetry={handleSuggest}
        />
      </div>
    </Layout>
  );
}

function SuggestionsPanel({
  state,
  addingId,
  onAdd,
  onPlay,
  onRetry,
}: {
  state:
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "ready"; tracks: Track[] }
    | { kind: "empty" }
    | { kind: "all_unindexed" }
    | { kind: "error"; message: string };
  addingId: string | null;
  onAdd: (t: Track) => void;
  onPlay: (t: Track) => void;
  onRetry: () => void;
}) {
  if (state.kind === "idle") return null;
  return (
    <div className="section">
      <div className="section-head">
        <h2>suggestions</h2>
        {state.kind === "ready" && (
          <button
            type="button"
            className="section-more"
            onClick={onRetry}
          >
            refresh
          </button>
        )}
      </div>
      {state.kind === "loading" && (
        <p className="text-fg-muted text-sm">finding similar tracks…</p>
      )}
      {state.kind === "empty" && (
        <p className="text-fg-muted text-sm">
          no further suggestions — your playlist may already cover the
          neighbourhood.
        </p>
      )}
      {state.kind === "all_unindexed" && (
        <p className="text-fg-muted text-sm">
          none of the tracks in this playlist are indexed by the
          recommender yet — try again once ingestion has caught up.
        </p>
      )}
      {state.kind === "error" && (
        <p className="text-danger text-sm">error: {state.message}</p>
      )}
      {state.kind === "ready" && state.tracks.length === 0 && (
        <p className="text-fg-muted text-sm">
          all suggestions added — refresh to look further afield.
        </p>
      )}
      {state.kind === "ready" && state.tracks.length > 0 && (
        <ul className="suggestion-list">
          {state.tracks.map((t) => (
            <SuggestionRow
              key={t.id}
              track={t}
              busy={addingId === t.id}
              onAdd={() => onAdd(t)}
              onPlay={() => onPlay(t)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function SuggestionRow({
  track,
  busy,
  onAdd,
  onPlay,
}: {
  track: Track;
  busy: boolean;
  onAdd: () => void;
  onPlay: () => void;
}) {
  return (
    <li className="suggestion-row">
      <button
        type="button"
        className="suggestion-cover"
        onClick={onPlay}
        aria-label={`play ${track.title}`}
      >
        <Cover
          coverArt={track.coverArt}
          seed={track.album ?? track.title}
          size={80}
          alt=""
        />
        <span className="suggestion-cover-play" aria-hidden>
          <Play size={16} fill="currentColor" strokeWidth={0} />
        </span>
      </button>
      <div className="suggestion-meta">
        <div className="suggestion-title">{track.title}</div>
        <div className="suggestion-sub">
          {track.artist ?? "—"}
          {track.album && (
            <>
              <span aria-hidden> · </span>
              {track.album}
            </>
          )}
        </div>
      </div>
      <button
        type="button"
        className="suggestion-add"
        onClick={onAdd}
        disabled={busy}
        aria-label={`add ${track.title} to playlist`}
      >
        <Plus size={14} strokeWidth={2} />
        <span>{busy ? "adding…" : "add"}</span>
      </button>
    </li>
  );
}
