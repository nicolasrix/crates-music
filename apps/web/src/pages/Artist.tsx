// An artist, laid out like a sleeve: photo edge to edge, most played songs,
// then every record on a shelf of its own.

import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Play } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { getAlbum, getArtist } from "../api/client";
import type { Album, Artist as ArtistType } from "../api/types";
import { useCoverInk, useCoverInks } from "../color/inkStore";
import { ArtistRowMenu } from "../components/ArtistRowMenu";
import { Cover } from "../components/Cover";
import { EntityRating } from "../components/EntityRating";
import { Layout } from "../components/Layout";
import { RecordNav } from "../components/RecordNav";
import { coverMark } from "../motion/coverMark";
import { arrivedWith } from "../motion/travel";
import { usePlayer } from "../player/PlayerContext";
import { ArtistStrip } from "../shelf/ArtistStrip";
import { PackedShelf } from "../shelf/PackedShelf";
import { recordStyle } from "../shelf/recordStyle";
import { discography, packRows } from "../shelf/shelfLayout";
import { TrackList } from "../shelf/TrackList";
import { usePageInk } from "../shelf/usePageInk";
import { useShelfSize } from "../shelf/useShelfSize";
import { useSimilarArtists } from "../shelf/useSimilar";
import {
  artistSongsQuery,
  artistTracksFrom,
  mostPlayedForArtist,
} from "../sync/artistTracks";
import { usePlayback } from "../sync/usePlayback";
import { useToast } from "../toast/ToastContext";

const NO_ALBUMS: Album[] = [];
const MOST_PLAYED = 10;
/** Albums whose songs stand in for the artist when looking for similar ones. */
const SEED_ALBUMS = 3;

export function Artist({ id }: { id: string }) {
  const q = useQuery({ queryKey: ["artist", id], queryFn: () => getArtist(id) });
  // The photo that was clicked is enough to draw the page while it loads.
  const [known] = useState(() => arrivedWith(`artists/${id}`));
  const artist =
    q.data?.artist ??
    (known && !q.isError && known.mark === `artists/${id}`
      ? { ...known, id }
      : null);
  if (artist) {
    return (
      <Layout head={null}>
        <ArtistPage
          key={id}
          artist={artist}
          albums={q.data?.albums ?? NO_ALBUMS}
          biography={q.data?.biography}
        />
      </Layout>
    );
  }
  return (
    <Layout head={null}>
      <div className="record is-empty">
        <RecordNav />
        <h1>{q.isError ? "can’t find this artist" : "loading…"}</h1>
        {q.isError && (
          <button
            type="button"
            className="record-play"
            onClick={() => void q.refetch()}
          >
            try again
          </button>
        )}
      </div>
    </Layout>
  );
}

function ArtistPage({
  artist,
  albums,
  biography,
}: {
  artist: ArtistType;
  albums: Album[];
  biography: string | undefined;
}) {
  const ink = useCoverInk(artist.coverArt, artist.name);
  usePageInk(ink);
  const { nowPlaying } = usePlayer();
  const { playList } = usePlayback();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [starting, setStarting] = useState(false);
  const source = { kind: "artist", id: artist.id };

  // Our own play counts, not Last.fm's chart. Empty for an artist nobody has
  // played yet, and then the page simply goes straight to the records.
  const songsQ = useQuery(artistSongsQuery(artist.name));
  const songs = useMemo(
    () => mostPlayedForArtist(songsQ.data ?? [], artist, MOST_PLAYED),
    [songsQ.data, artist],
  );

  async function play() {
    setStarting(true);
    try {
      const tracks = await artistTracksFrom(queryClient, artist.name, albums);
      if (tracks.length > 0) playList(tracks, 0, source);
      else toast("no songs to play", { variant: "error" });
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="record" style={recordStyle(ink, artist.name)}>
      <div className="record-top">
        <div className="record-cover" {...coverMark("artists", artist)}>
          <Cover
            coverArt={artist.coverArt}
            seed={artist.name}
            size={1200}
            alt={artist.name}
            loading="eager"
          />
        </div>
        <div className="record-side">
          <RecordNav />
          <h1>{artist.name}</h1>
          <p className="record-by">{albums.length > 0 ? span(albums) : "\u00a0"}</p>
          {biography && <Biography text={biography} />}
          <div className="record-tools">
            <button
              type="button"
              className="record-play"
              disabled={starting || albums.length === 0}
              onClick={() => void play()}
            >
              <Play size={20} fill="currentColor" strokeWidth={0} />
              play this artist
            </button>
            <EntityRating kind="artist" id={artist.id} />
            <ArtistRowMenu artist={artist} />
          </div>
          {songs.length > 0 && (
            <>
              <h2>most played</h2>
              <TrackList
                tracks={songs}
                playingId={nowPlaying?.id}
                ranked
                onPlay={(i) => playList(songs, i, source)}
              />
            </>
          )}
        </div>
      </div>
      <Records albums={albums} />
      <Similar artist={artist} albums={albums} />
    </div>
  );
}

/** "12 records, 1994 to 2016". */
function span(albums: readonly Album[]): string {
  const count = `${albums.length} ${albums.length === 1 ? "record" : "records"}`;
  const years = albums.flatMap((a) => a.year || []);
  if (years.length === 0) return count;
  const [from, to] = [Math.min(...years), Math.max(...years)];
  return from === to ? `${count}, ${from}` : `${count}, ${from} to ${to}`;
}

function Biography({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      className={`record-bio ${open ? "is-open" : ""}`}
      aria-expanded={open}
      onClick={() => setOpen((v) => !v)}
    >
      {text}
    </button>
  );
}

function Records({ albums }: { albums: readonly Album[] }) {
  const ref = useRef<HTMLDivElement>(null);
  const { width, height } = useShelfSize(ref);
  const { inkOf } = useCoverInks(albums);
  const rows = useMemo(
    () =>
      packRows(discography(albums), {
        width,
        faceSize: height,
        faceEvery: 1,
        dividers: false,
      }),
    [albums, width, height],
  );
  return (
    <section className="shelf is-part" ref={ref} aria-label="records">
      <PackedShelf rows={rows} width={width} height={height} inkOf={inkOf} />
    </section>
  );
}

function Similar({
  artist,
  albums,
}: {
  artist: ArtistType;
  albums: readonly Album[];
}) {
  const seeds = useQueries({
    queries: albums.slice(0, SEED_ALBUMS).map((a) => ({
      queryKey: ["album", a.id],
      queryFn: () => getAlbum(a.id),
      staleTime: 5 * 60_000,
    })),
  });
  const ready = seeds.every((s) => !s.isPending);
  const similar = useSimilarArtists(
    ready ? seeds.flatMap((s) => s.data?.tracks.map((t) => t.id) ?? []) : [],
    artist.id,
    artist.id,
  );
  if (similar.length === 0) return null;
  return (
    <section className="record-more">
      <h2>sounds like</h2>
      <ArtistStrip artists={similar} label="similar artists" />
    </section>
  );
}
