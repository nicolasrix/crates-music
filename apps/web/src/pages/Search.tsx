// Search results for ?q=, which the header's search box owns: artists as a
// strip of photos, records as a shelf, songs as a list. "See all" leads to
// /search/{artists,albums,tracks} with every hit of one kind.

import { useQuery } from "@tanstack/react-query";
import type { PlaySource } from "../sync/types";
import { useMemo } from "react";
import { listArtists, searchAll } from "../api/client";
import { Layout } from "../components/Layout";
import { TrackTable } from "../components/TrackTable";
import { Link, useRoute } from "../router";
import { ArtistStrip } from "../shelf/ArtistStrip";
import { RecordRow } from "../shelf/RecordRow";
import { usePlayback } from "../sync/usePlayback";

const SEARCH_SOURCE: PlaySource = { kind: "search" };

const SONGS_SHOWN = 12;

export function Search() {
  const { search } = useRoute();
  const query = new URLSearchParams(search).get("q")?.trim() ?? "";
  const { playList } = usePlayback();

  const q = useQuery({
    queryKey: ["search", query],
    queryFn: () => searchAll(query),
    // No keystroke debounce here — the input doesn't navigate per keystroke.
    // Once we land on /search?q=foo, the query is stable until the user
    // submits a new term. Don't refetch on focus.
    enabled: query.length > 0,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  // Canonical artist registry — used to hydrate the server's search
  // artists with albumCount and other fields the search response omits.
  const knownArtistsQ = useQuery({
    queryKey: ["artists"],
    queryFn: listArtists,
    staleTime: 5 * 60_000,
  });

  // The gateway now fuzzy-matches, derives artists, and relevance-orders
  // server-side (see /v1/search) — re-ranking here would only re-drop the
  // typo hits the server just recovered (an exact-prefix client scorer
  // gives a fuzzy match 0). So we render server order as-is, and
  // only *hydrate* each artist from the canonical registry to recover
  // fields the search response omits (chiefly albumCount for the card).
  const ranked = useMemo(() => {
    if (!q.data) return null;
    const known = new Map((knownArtistsQ.data ?? []).map((a) => [a.id, a]));
    return {
      ...q.data,
      // {...known, ...a} keeps the server's fields while filling anything
      // it left out (albumCount, coverArt); order is preserved.
      artists: q.data.artists.map((a) => {
        const k = known.get(a.id);
        return k ? { ...k, ...a } : a;
      }),
    };
  }, [q.data, knownArtistsQ.data]);

  if (query.length === 0) {
    return (
      <Layout>
        <div className="section">
          <div className="section-head">
            <h2>search</h2>
          </div>
          <p className="lead">
            type in the box above to search records, artists and songs.
          </p>
        </div>
      </Layout>
    );
  }

  const totalHits = ranked
    ? ranked.artists.length + ranked.albums.length + ranked.tracks.length
    : 0;
  const qParam = `?q=${encodeURIComponent(query)}`;

  return (
    <Layout>
      <div className="section">
        <div className="section-head">
          <h2>search</h2>
          {ranked && <span className="count tabular">{totalHits} found</span>}
        </div>
        <p className="lead">
          results for <span className="font-mono">“{query}”</span>.
        </p>

        {q.isLoading && <p className="text-fg-muted text-sm">searching…</p>}
        {q.error && (
          <p className="text-danger text-sm">
            error: {(q.error as Error).message}
          </p>
        )}
      </div>

      {ranked && ranked.artists.length > 0 && (
        <Section
          heading="artists"
          count={ranked.artists.length}
          href={`/search/artists${qParam}`}
        >
          <ArtistStrip artists={ranked.artists} label="matching artists" />
        </Section>
      )}
      {ranked && ranked.albums.length > 0 && (
        <Section
          heading="records"
          count={ranked.albums.length}
          href={`/search/albums${qParam}`}
        >
          <RecordRow albums={ranked.albums} label="matching records" />
        </Section>
      )}
      {ranked && ranked.tracks.length > 0 && (
        <Section
          heading="songs"
          count={ranked.tracks.length}
          href={`/search/tracks${qParam}`}
        >
          <TrackTable
            tracks={ranked.tracks.slice(0, SONGS_SHOWN)}
            showAlbum
            onPlay={(i) => playList(ranked.tracks, i, SEARCH_SOURCE)}
          />
        </Section>
      )}

      {ranked && totalHits === 0 && !q.isLoading && (
        <div className="section">
          <p className="text-fg-muted text-sm">no results.</p>
        </div>
      )}
    </Layout>
  );
}

function Section({
  heading,
  count,
  href,
  children,
}: {
  heading: string;
  count: number;
  /** The page listing every hit of this kind. */
  href: string;
  children: React.ReactNode;
}) {
  return (
    <div className="section">
      <div className="section-head">
        <h2>{heading}</h2>
        <Link to={href} className="section-more">
          {count} found, see all
        </Link>
      </div>
      {children}
    </div>
  );
}
