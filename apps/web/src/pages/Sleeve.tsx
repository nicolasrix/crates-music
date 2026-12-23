// One record at full size: cover edge to edge, the rest printed in its inks.
// /sleeve follows whatever is playing; /sleeve/:id shows a given album. When
// the album is the playing one, its song is a band with the controls in it and
// the usual player bar steps aside (see sleeveHasPlayer).

import { useQuery } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { useEffect, useMemo, useRef, type CSSProperties } from "react";

import { getAlbum } from "../api/client";
import type { Album, Track } from "../api/types";
import { readableOn, type CoverInk } from "../color/inks";
import { useCoverInk } from "../color/inkStore";
import { AlbumRowMenu } from "../components/AlbumRowMenu";
import { Cover } from "../components/Cover";
import { EntityRating } from "../components/EntityRating";
import { Layout, NavMenuButton } from "../components/Layout";
import { TrackRowMenu } from "../components/TrackRowMenu";
import { AutoplayButton, PlayerTools, ShuffleButton } from "../player/PlayerBar";
import { usePlayer } from "../player/PlayerContext";
import { Link } from "../router";
import { PlayingBand } from "../shelf/PlayingBand";
import { upcomingAlbums } from "../shelf/upcomingAlbums";
import { useSync } from "../sync/SyncContext";
import { usePlayback } from "../sync/usePlayback";
import { splitEdition } from "../utils/albumTitle";
import { fmtDuration } from "../utils/format";
import { PHONE, useMediaQuery } from "../utils/useMediaQuery";

const MAX_UPCOMING = 24;
const NAV = [
  ["/sleeve", "playing"],
  ["/shelf", "shelf"],
  ["/artists", "artists"],
  ["/liked", "liked"],
  ["/search", "search"],
] as const;

export function Sleeve({ albumId }: { albumId: string | null }) {
  const { nowPlaying } = usePlayer();
  const id = albumId ?? nowPlaying?.albumId;
  return (
    <Layout bare>
      {id ? (
        <Record id={id} following={albumId === null} />
      ) : (
        <div className="record is-empty">
          <SleeveNav following />
          <h1>nothing playing</h1>
          <p>
            <Link to="/shelf">pick a record from the shelf</Link>
          </p>
        </div>
      )}
    </Layout>
  );
}

function Record({ id, following }: { id: string; following: boolean }) {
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
  const tracks = q.data?.tracks ?? [];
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
    <div className="record" ref={rootRef} style={sleeveStyle(ink, title)}>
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
          <SleeveNav following={following} />
          <h1>{title}</h1>
          <p className="record-by">
            {album.artistId ? (
              <Link to={`/artists/${album.artistId}`}>{album.artist}</Link>
            ) : (
              album.artist
            )}
            {album.year ? `, ${album.year}` : ""}
            {edition && <small>{edition}</small>}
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
      {phone && band && <div className="record-dock">{band}</div>}
    </div>
  );
}

/** Cover inks and title size as CSS variables. */
function sleeveStyle(ink: CoverInk, title: string): CSSProperties {
  const longestWord = Math.max(1, ...title.split(/[\s-]+/).map((w) => w.length));
  const size = title.length > 34 ? 64 : title.length > 20 ? 88 : 128;
  return {
    "--ink": ink.ground,
    "--on-ink": readableOn(ink.ground),
    "--band": ink.text,
    "--on-band": readableOn(ink.text),
    "--title-max": `${size}px`,
    "--title-word": longestWord,
  } as CSSProperties;
}

function SleeveNav({ following }: { following: boolean }) {
  return (
    <nav className="record-nav" aria-label="pages">
      <NavMenuButton />
      {NAV.map(([to, label]) => (
        <Link
          key={to}
          to={to}
          {...(following && to === "/sleeve" ? { "aria-current": "page" } : {})}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

function TrackList({
  tracks,
  playingId,
  band,
  onPlay,
}: {
  tracks: readonly Track[];
  playingId: string | undefined;
  /** Replaces the playing song's row; null leaves the row in place. */
  band: React.ReactNode;
  onPlay: (index: number) => void;
}) {
  return (
    <ol className="record-tracks">
      {tracks.map((t, i) =>
        t.id === playingId && band ? (
          <li key={t.id} className="is-band">
            {band}
          </li>
        ) : (
          <li key={t.id} aria-current={t.id === playingId || undefined}>
            <button type="button" onClick={() => onPlay(i)}>
              <span>{t.track ?? i + 1}</span>
              <span>{t.title}</span>
              <span>{fmtDuration(t.duration)}</span>
            </button>
            <TrackRowMenu track={t} />
          </li>
        ),
      )}
    </ol>
  );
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
