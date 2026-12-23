// One record at full size: cover edge to edge, the rest printed in its inks.
// /sleeve follows whatever is playing; /albums/:id shows a given album. When
// the album is the playing one, its song is a band with the controls in it and
// the usual player bar steps aside (see sleeveHasPlayer).

import { useQuery } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";

import { getAlbum } from "../api/client";
import type { Album, Track } from "../api/types";
import { useCoverInk } from "../color/inkStore";
import { AlbumRowMenu } from "../components/AlbumRowMenu";
import { Cover } from "../components/Cover";
import { EntityRating } from "../components/EntityRating";
import { Layout } from "../components/Layout";
import { RecordNav } from "../components/RecordNav";
import { AutoplayButton, PlayerTools, ShuffleButton } from "../player/PlayerBar";
import { usePlayer } from "../player/PlayerContext";
import { Link } from "../router";
import { artistPath } from "../recordPages";
import { ArtistStrip } from "../shelf/ArtistStrip";
import { PlayingBand } from "../shelf/PlayingBand";
import { RecordRow } from "../shelf/RecordRow";
import { recordStyle } from "../shelf/recordStyle";
import { TrackList } from "../shelf/TrackList";
import { upcomingAlbums } from "../shelf/upcomingAlbums";
import { useSimilarArtists, useSimilarRecords } from "../shelf/useSimilar";
import { useSync } from "../sync/SyncContext";
import { usePlayback } from "../sync/usePlayback";
import { splitEdition } from "../utils/albumTitle";
import { fmtDuration, fmtPlays } from "../utils/format";
import { PHONE, useMediaQuery } from "../utils/useMediaQuery";

const MAX_UPCOMING = 24;
const NO_TRACKS: Track[] = [];

export function Sleeve({ albumId }: { albumId: string | null }) {
  const { nowPlaying } = usePlayer();
  const id = albumId ?? nowPlaying?.albumId;
  return (
    <Layout head={null}>
      {id ? (
        <Record id={id} />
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

function Record({ id }: { id: string }) {
  const q = useQuery({ queryKey: ["album", id], queryFn: () => getAlbum(id) });
  const { nowPlaying } = usePlayer();
  const { playList } = usePlayback();
  const phone = useMediaQuery(PHONE);
  const playing = nowPlaying?.albumId === id ? nowPlaying : null;

  // The playing song already knows its cover and album name, so the page can
  // be drawn before the album has loaded.
  const album: Album = q.data?.album ?? {
    id,
    name: playing?.album ?? "",
    ...(playing?.artist ? { artist: playing.artist } : {}),
    ...(playing?.coverArt ? { coverArt: playing.coverArt } : {}),
  };
  const tracks = q.data?.tracks ?? NO_TRACKS;
  const { title, edition } = splitEdition(album.name);
  const ink = useCoverInk(album.coverArt, album.name);

  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rootRef.current?.closest("main")?.scrollTo(0, 0);
  }, [id]);

  const start = (i: number) => playList(tracks, i, { kind: "album", id });
  const band = playing && <PlayingBand track={playing} />;
  const listed = tracks.some((t) => t.id === playing?.id);

  return (
    <div className="record" ref={rootRef} style={recordStyle(ink, title)}>
      <div className="record-top">
        <div className="record-cover">
          <Cover
            coverArt={album.coverArt}
            seed={album.name}
            size={1200}
            alt={album.name && `cover of ${album.name}`}
            loading="eager"
          />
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
          {!phone && !listed && band}
          <TrackList
            tracks={tracks}
            playingId={playing?.id}
            band={phone ? null : band}
            onPlay={start}
          />
        </div>
      </div>
      <UpNext />
      {q.data && <Similar album={album} tracks={tracks} />}
      {phone && band && <div className="record-dock">{band}</div>}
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

function UpNext() {
  const { state, trackMeta, submit } = useSync();
  const upcoming = useMemo(
    () => upcomingAlbums(state.playback, trackMeta, MAX_UPCOMING),
    // trackMeta is one mutable Map; the context value changes when it fills.
    [state.playback, trackMeta, trackMeta.size],
  );
  if (upcoming.length === 0) return null;
  return (
    <div className="record-next" role="group" aria-label="coming up">
      {upcoming.map(({ index, track }) => (
        <button
          key={track.albumId}
          type="button"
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
