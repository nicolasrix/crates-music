// One record at full size: cover edge to edge, the rest printed in its inks.
// /sleeve follows whatever is playing; /albums/:id shows a given album. When
// the album is the playing one, its song is a band with the controls in it and
// the usual player bar steps aside (see sleeveHasPlayer).

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { coverArtUrl, getAlbum } from "../api/client";
import type { Album, Track } from "../api/types";
import { useCoverInk } from "../color/inkStore";
import { AlbumRowMenu } from "../components/AlbumRowMenu";
import { Cover } from "../components/Cover";
import { EntityRating } from "../components/EntityRating";
import { Layout } from "../components/Layout";
import { RecordNav } from "../components/RecordNav";
import { coverMark } from "../motion/coverMark";
import { preload } from "../motion/preload";
import { arrivedWith } from "../motion/travel";
import { useCoverSwipe } from "../shelf/useCoverSwipe";
import { useHeldRecord } from "../motion/useHeldRecord";
import { AutoplayButton, PlayerTools, RepeatButton, ShuffleButton } from "../player/PlayerBar";
import { usePlayer } from "../player/PlayerContext";
import { Link } from "../router";
import { artistPath } from "../recordPages";
import { ArtistStrip } from "../shelf/ArtistStrip";
import { PlayingBand } from "../shelf/PlayingBand";
import { RecordRow } from "../shelf/RecordRow";
import { recordStyle } from "../shelf/recordStyle";
import { TrackList } from "../shelf/TrackList";
import { LIBRARY_KEY } from "../shelf/useLibrary";
import { usePageInk } from "../shelf/usePageInk";
import { upcomingAlbums, type UpcomingAlbum } from "../shelf/upcomingAlbums";
import { useSimilarArtists, useSimilarRecords } from "../shelf/useSimilar";
import { useSync } from "../sync/SyncContext";
import { usePlayback } from "../sync/usePlayback";
import { splitEdition } from "../utils/albumTitle";
import { fmtDuration, fmtPlays } from "../utils/format";
import { PHONE, useMediaQuery } from "../utils/useMediaQuery";

const MAX_UPCOMING = 24;
const COVER_PX = 1200;
const NO_TRACKS: Track[] = [];

const albumQuery = (id: string) => ({
  queryKey: ["album", id],
  queryFn: () => getAlbum(id),
});

export function Sleeve({ albumId }: { albumId: string | null }) {
  const { nowPlaying } = usePlayer();
  const upcoming = useUpcoming();
  const playingId = nowPlaying?.albumId;
  return (
    <Layout head={null}>
      {albumId ? (
        // Another record opened by hand is a new page; the next record of the
        // queue changes the playing one.
        <Record
          key={albumId}
          id={albumId}
          playing={playingId === albumId ? nowPlaying : null}
          upcoming={upcoming}
        />
      ) : nowPlaying && playingId ? (
        <PlayingRecord id={playingId} playing={nowPlaying} upcoming={upcoming} />
      ) : (
        <div className="record is-empty">
          <RecordNav />
          <h1>nothing playing</h1>
          <p>
            <Link to="/">pick a record from the shelf</Link>
          </p>
        </div>
      )}
    </Layout>
  );
}

interface RecordProps {
  id: string;
  /** The playing song, when it is on this record. */
  playing: Track | null;
  upcoming: readonly UpcomingAlbum[];
  /** The page follows the queue, so a swipe can change the song. */
  follows?: boolean;
}

function PlayingRecord({ id, playing, upcoming }: RecordProps) {
  const { queue, now_playing_index } = useSync().state.playback;
  const index = now_playing_index ?? 0;
  const total = queue.items.length;
  const live = useMemo(
    () => ({ id, playing, upcoming, index, total }),
    [id, playing, upcoming, index, total],
  );
  // The queue moves a moment before the player does.
  const ready = queue.items[index]?.track_id === playing?.id;
  const { id: shown, ...page } = useHeldRecord(live, ready);
  return (
    <Record
      id={shown}
      playing={page.playing}
      upcoming={page.upcoming}
      follows
    />
  );
}

function useUpcoming(): UpcomingAlbum[] {
  const { state, trackMeta } = useSync();
  return useMemo(
    () => upcomingAlbums(state.playback, trackMeta, MAX_UPCOMING),
    // trackMeta is one mutable Map; its size tells when it has filled.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.playback, trackMeta, trackMeta.size],
  );
}

function Record({ id, playing, upcoming, follows = false }: RecordProps) {
  const q = useQuery(albumQuery(id));
  const { playList } = usePlayback();
  const phone = useMediaQuery(PHONE);

  // The library, the cover that was clicked or the playing song already know
  // the cover and the name, so the page can be drawn before the album loads.
  const queryClient = useQueryClient();
  const known = useMemo(
    () =>
      queryClient
        .getQueryData<Album[]>(LIBRARY_KEY)
        ?.find((a) => a.id === id) ?? arrivedWith(`albums/${id}`),
    [queryClient, id],
  );
  const album: Album = q.data?.album ?? {
    name: playing?.album ?? "",
    ...(playing?.artist ? { artist: playing.artist } : {}),
    ...(playing?.coverArt ? { coverArt: playing.coverArt } : {}),
    ...known,
    id,
  };
  const tracks = q.data?.tracks ?? NO_TRACKS;
  const { title, edition } = splitEdition(album.name);
  const ink = useCoverInk(album.coverArt, album.name);
  usePageInk(ink);

  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rootRef.current?.closest("main")?.scrollTo(0, 0);
  }, [id]);

  // The band makes room for itself only on a page that was already open.
  const [cameWithBand] = useState(playing !== null);
  const start = (i: number) => playList(tracks, i, { kind: "album", id });
  const coverRef = useRef<HTMLDivElement>(null);
  const swipes = phone && follows;
  const { before, after } = useCoverSwipe(coverRef, swipes);
  const band = playing && <PlayingBand key={id} track={playing} />;

  return (
    <div className="record" ref={rootRef} style={recordStyle(ink, title)}>
      <div className="record-top">
        <div
          className={swipes ? "record-cover is-swiped" : "record-cover"}
          ref={coverRef}
          {...coverMark("albums", album)}
        >
          <div className="cover-strip" key={id}>
            <Cover
              coverArt={album.coverArt}
              seed={album.name}
              size={COVER_PX}
              alt={album.name && `cover of ${album.name}`}
              loading="eager"
            />
            {swipes && before && <Beside track={before} side="before" />}
            {swipes && after && <Beside track={after} side="after" />}
          </div>
        </div>
        <div className="record-side">
          <RecordNav />
          <h1>{title}</h1>
          <p className="record-by">
            {album.artistId ? (
              <Link to={artistPath(album.artistId)}>{album.artist}</Link>
            ) : (
              album.artist
            )}
            {album.year ? `, ${album.year}` : ""}
            {edition && <small>{edition}</small>}
            {tracks.length > 0 && <small>{facts(album, tracks)}</small>}
          </p>
          <div className="record-tools">
            {playing ? (
              <>
                <ShuffleButton />
                <RepeatButton />
                <AutoplayButton />
                <PlayerTools trackId={playing.id} />
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="record-play"
                  disabled={tracks.length === 0}
                  onClick={() => start(0)}
                >
                  <Play size={20} fill="currentColor" strokeWidth={0} />
                  play this record
                </button>
                <EntityRating kind="album" id={id} />
              </>
            )}
            {q.data && <AlbumRowMenu album={album} />}
          </div>
          {q.isError && (
            <p className="record-note">
              couldn’t load the track list.{" "}
              <button type="button" onClick={() => void q.refetch()}>
                try again
              </button>
            </p>
          )}
          {/* Always in the same place, so its buttons stay under the pointer. */}
          {!phone && band && (
            <div className={cameWithBand ? "band-room" : "band-room is-new"}>
              <div>{band}</div>
            </div>
          )}
          <TrackList tracks={tracks} playingId={playing?.id} onPlay={start} />
        </div>
      </div>
      <UpNext upcoming={upcoming} />
      {q.data && <Similar album={album} tracks={tracks} />}
      {phone && band && <div className="record-dock">{band}</div>}
    </div>
  );
}

/** The cover of the song before or after, just out of sight. */
function Beside({ track, side }: { track: Track; side: "before" | "after" }) {
  return (
    <div className={`cover-${side}`} aria-hidden>
      <Cover
        coverArt={track.coverArt}
        seed={track.album ?? track.title}
        size={COVER_PX}
        alt=""
        loading="eager"
      />
    </div>
  );
}

function Similar({
  album,
  tracks,
}: {
  album: Album;
  tracks: readonly Track[];
}) {
  const seeds = useMemo(() => tracks.map((t) => t.id), [tracks]);
  const records = useSimilarRecords(seeds, album.id);
  const artists = useSimilarArtists(seeds, album.artistId, album.id);
  return (
    <>
      {records.length > 0 && (
        <section className="record-more">
          <h2>sounds like this</h2>
          <RecordRow albums={records} label="similar records" />
        </section>
      )}
      {artists.length > 0 && (
        <section className="record-more">
          <h2>by artists like these</h2>
          <ArtistStrip artists={artists} label="similar artists" />
        </section>
      )}
    </>
  );
}

/** "12 songs, 48:10, 31 plays". */
function facts(album: Album, tracks: readonly Track[]): string {
  const seconds = tracks.reduce((sum, t) => sum + (t.duration ?? 0), 0);
  const plays =
    album.playCount ?? tracks.reduce((sum, t) => sum + (t.playCount ?? 0), 0);
  return [
    `${tracks.length} ${tracks.length === 1 ? "song" : "songs"}`,
    fmtDuration(seconds),
    fmtPlays(plays),
  ]
    .filter(Boolean)
    .join(", ");
}

function UpNext({ upcoming }: { upcoming: readonly UpcomingAlbum[] }) {
  const { submit } = useSync();
  const queryClient = useQueryClient();
  // Have the next record ready when its turn comes: cover and track list.
  const next = upcoming[0]?.track;
  const nextId = next?.albumId;
  const nextCover =
    next && coverArtUrl(next.coverArt, COVER_PX, next.album ?? next.title);
  useEffect(() => {
    void preload(nextCover);
  }, [nextCover]);
  useEffect(() => {
    if (nextId) void queryClient.prefetchQuery(albumQuery(nextId));
  }, [queryClient, nextId]);
  if (upcoming.length === 0) return null;
  return (
    <div className="record-next" role="group" aria-label="coming up">
      {upcoming.map(({ index, track }) => (
        <button
          key={track.albumId}
          type="button"
          {...coverMark("albums", {
            id: track.albumId!,
            name: track.album ?? "",
            coverArt: track.coverArt,
          })}
          title={`skip to ${track.title}, ${track.artist ?? ""}`}
          aria-label={`skip to ${track.title}, ${track.artist ?? ""}`}
          onClick={() => {
            submit({ type: "set_now_playing", index });
            submit({ type: "set_playing", is_playing: true });
          }}
        >
          <Cover
            coverArt={track.coverArt}
            seed={track.album ?? track.title}
            size={300}
            alt=""
          />
        </button>
      ))}
    </div>
  );
}
