// What plays now and what comes after it. Only what is still to come is listed:
// songs before the playing one are history and stay in the queue unseen.
//
// Every change goes through sync.submit, so the gateway stays in charge. Clearing
// removes the songs one by one, because `clear` would stop the playing one too.

import { useMemo, type CSSProperties } from "react";

import type { Track } from "../api/types";
import { readableOn } from "../color/inks";
import { useCoverInk } from "../color/inkStore";
import { Cover } from "../components/Cover";
import { Layout } from "../components/Layout";
import { TrackRowMenu } from "../components/TrackRowMenu";
import { coverMark } from "../motion/coverMark";
import { SongReel } from "../motion/Reel";
import { QueueList, type QueuedSong } from "../queue/QueueList";
import { artistPath } from "../recordPages";
import { Link } from "../router";
import { recordsOf } from "../shelf/playlistRecords";
import { RecordRow } from "../shelf/RecordRow";
import { useLibrary } from "../shelf/useLibrary";
import { useSync } from "../sync/SyncContext";
import { fmtDuration } from "../utils/format";

/** Fewer records than this are no shelf: the list below shows them already. */
const MIN_SHELF = 3;
const MAX_SHELF = 60;
const SHELF_SCALE = 0.75;

export function Queue() {
  const { state, trackMeta, submit } = useSync();
  const { queue, now_playing_index } = state.playback;
  const { items } = queue;
  const start = now_playing_index === null ? 0 : now_playing_index + 1;
  const playing =
    now_playing_index === null
      ? undefined
      : trackMeta.get(items[now_playing_index]?.track_id ?? "");

  const songs = useMemo<QueuedSong[]>(
    () =>
      items
        .slice(start)
        .map((it) => ({ id: it.item_id, track: trackMeta.get(it.track_id) })),
    // trackMeta is one mutable Map; its size tells when it has filled.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, start, trackMeta, trackMeta.size],
  );
  const { byId } = useLibrary();
  const records = useMemo(
    () => recordsOf(songs.flatMap((s) => s.track ?? []), byId).slice(0, MAX_SHELF),
    [songs, byId],
  );
  const seconds = songs.reduce((sum, s) => sum + (s.track?.duration ?? 0), 0);

  const playAt = (index: number) => {
    if (index < 0) return;
    submit({ type: "set_now_playing", index });
    submit({ type: "set_playing", is_playing: true });
  };
  const remove = (id: string) => submit({ type: "remove", item_id: id });

  return (
    <Layout>
      {/* Another record is another card; the next song only rolls its title. */}
      {playing && (
        <SongReel id={playing.albumId ?? playing.id}>
          <PlayingSong track={playing} />
        </SongReel>
      )}
      {songs.length === 0 ? (
        <div className="queue-empty">
          <h2>nothing up next</h2>
          <p>
            <Link to="/">pick a record from the shelf</Link>, or turn on autoplay
            to keep the music going.
          </p>
        </div>
      ) : (
        <>
          <header className="queue-head">
            <h2>up next</h2>
            <span>
              {songs.length} {songs.length === 1 ? "song" : "songs"},{" "}
              {fmtDuration(seconds)}
            </span>
            <button type="button" onClick={() => songs.forEach((s) => remove(s.id))}>
              clear
            </button>
          </header>
          {records.length >= MIN_SHELF && (
            <RecordRow
              albums={records}
              label="records up next"
              scale={SHELF_SCALE}
              onPlay={(albumId) =>
                playAt(
                  start + songs.findIndex((s) => s.track?.albumId === albumId),
                )
              }
            />
          )}
          <QueueList
            songs={songs}
            onPlay={(id) => playAt(items.findIndex((it) => it.item_id === id))}
            onRemove={remove}
            onMove={(id, to) =>
              submit({ type: "reorder", item_id: id, new_index: start + to })
            }
          />
        </>
      )}
    </Layout>
  );
}

function PlayingSong({ track }: { track: Track }) {
  const ink = useCoverInk(track.coverArt, track.album ?? track.title);
  return (
    <section
      className="queue-now"
      aria-label="now playing"
      style={
        {
          "--ink": ink.ground,
          "--on-ink": readableOn(ink.ground),
        } as CSSProperties
      }
    >
      <Link
        to="/sleeve"
        className="queue-cover"
        aria-label="open the playing record"
        {...(track.albumId
          ? (coverMark("albums", {
              id: track.albumId,
              name: track.album ?? "",
              coverArt: track.coverArt,
            }) as Record<`data-${string}`, string>)
          : {})}
      >
        <Cover coverArt={track.coverArt} seed={track.album ?? track.title} size={600} alt="" />
      </Link>
      <SongReel id={track.id} className="queue-song">
        <h1>{track.title}</h1>
        <p>
          {track.artistId ? (
            <Link to={artistPath(track.artistId)}>{track.artist}</Link>
          ) : (
            track.artist
          )}
          {track.album && `, ${track.album}`}
        </p>
      </SongReel>
      <TrackRowMenu track={track} showQueueActions={false} />
    </section>
  );
}
