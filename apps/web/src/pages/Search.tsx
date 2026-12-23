// Library-wide search results. Reads ?q= from the URL — the sidebar input
// owns the input field and navigates here on submit. Keeping the input
// outside this page means the search box stays mounted (and focused)
// across navigation between /search?q=… and other routes.
//
// Layout is a single-screen overview: artists and albums sit side-by-side
// at the top, tracks span full width below. Each section is capped so
// the entire page is visible without scrolling — top 3 hero cards plus
// (for tracks) a small table of next-best results. "see all N →" links
// route to /search/{artists,albums,tracks}?q=… for full bucket browsing.

import { useQuery } from "@tanstack/react-query";
import type { PlaySource } from "../sync/types";
import { useMemo } from "react";
import { listArtists, searchAll } from "../api/client";
import { AlbumHeroCard } from "../components/AlbumHeroCard";
import { AlbumTable } from "../components/AlbumTable";
import { ArtistHeroCard } from "../components/ArtistHeroCard";
import { ArtistTable } from "../components/ArtistTable";
import { Layout } from "../components/Layout";
import { TrackHeroCard } from "../components/TrackHeroCard";
import { TrackTable } from "../components/TrackTable";
import { usePageTint } from "../components/usePageTint";
import { trackTint } from "../color/pageTint";
import { Link, useRoute } from "../router";
import { usePlayback } from "../sync/usePlayback";

const SEARCH_SOURCE: PlaySource = { kind: "search" };

const TOP_RESULTS = 3;
// Each section shows a small table of next-best results after the
// hero strip. Five rows is the sweet spot: tall enough to be useful,
// short enough that all three sections still fit on a typical
// viewport (the goal is "everything visible at once").
const REST_LIMIT = 5;

export function Search() {
  const { search } = useRoute();
  const query = new URLSearchParams(search).get("q")?.trim() ?? "";
  const { playSingle, playList, playAlbum } = usePlayback();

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
  // Shared cache key with Artists/Home, so this is a no-op fetch when the
  // user has already visited those pages.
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

  // Albums first: their art is more colourful than artist photos.
  const palette = usePageTint(
    [ranked?.albums[0], trackTint(ranked?.tracks[0]), ranked?.artists[0]],
    q.isLoading,
  );

  if (query.length === 0) {
    return (
      <Layout breadcrumb="search" palette={palette}>
        <div className="section">
          <div className="section-head">
            <h2>search</h2>
          </div>
          <p className="lead">
            type a query in the sidebar to search your library.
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
    <Layout breadcrumb={`search · ${query}`} palette={palette}>
      <div className="section">
        <div className="section-head">
          <h2>search</h2>
          {ranked && <span className="count tabular">{totalHits} hits</span>}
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

      {ranked && (() => {
        const artistsSection = ranked.artists.length > 0 && (
          <SectionWithTop
            heading="artists"
            items={ranked.artists}
            restLimit={REST_LIMIT}
            seeAllHref={`/search/artists${qParam}`}
            renderHero={(a) => <ArtistHeroCard key={a.id} artist={a} />}
            renderRest={(rest) => <ArtistTable artists={rest} />}
          />
        );
        const albumsSection = ranked.albums.length > 0 && (
          <SectionWithTop
            heading="albums"
            items={ranked.albums}
            restLimit={REST_LIMIT}
            seeAllHref={`/search/albums${qParam}`}
            renderHero={(a) => (
              <AlbumHeroCard
                key={a.id}
                album={a}
                onPlay={() => void playAlbum(a.id)}
              />
            )}
            renderRest={(rest) => (
              <AlbumTable
                albums={rest}
                onPlayAlbum={(a) => void playAlbum(a.id)}
              />
            )}
          />
        );
        // Two-column wrap only when both buckets have content. Otherwise
        // a single bucket flows full-width like a normal section so the
        // page doesn't end up with a half-empty grid row.
        if (artistsSection && albumsSection) {
          return (
            <div className="search-grid">
              {artistsSection}
              {albumsSection}
            </div>
          );
        }
        return (
          <>
            {artistsSection}
            {albumsSection}
          </>
        );
      })()}

      {ranked && ranked.tracks.length > 0 && (
        <SectionWithTop
          heading="tracks"
          items={ranked.tracks}
          restLimit={REST_LIMIT}
          seeAllHref={`/search/tracks${qParam}`}
          renderHero={(t) => (
            <TrackHeroCard
              key={t.id}
              track={t}
              onPlay={() => playSingle(t, SEARCH_SOURCE)}
            />
          )}
          renderRest={(rest) => {
            // TrackTable types `tracks` as mutable; the slice we pass in
            // is read-only. Spread to a fresh array to satisfy the
            // signature without changing TrackTable.
            const arr = [...rest];
            return (
              <TrackTable
                tracks={arr}
                showAlbum
                onPlay={(i) => playList(arr, i, SEARCH_SOURCE)}
              />
            );
          }}
        />
      )}

      {ranked && totalHits === 0 && !q.isLoading && (
        <div className="section">
          <p className="text-fg-muted text-sm">no results.</p>
        </div>
      )}
    </Layout>
  );
}

// One section with a "top results" hero strip plus a capped remainder
// and a "see all" link when there's more behind the cap. Keeps the
// three sections (artists / albums / tracks) consistent without
// repeating the splitting + see-all logic at every call site.
function SectionWithTop<T>({
  heading,
  items,
  renderHero,
  renderRest,
  restLimit,
  seeAllHref,
}: {
  heading: string;
  items: readonly T[];
  renderHero: (item: T) => React.ReactNode;
  renderRest: (items: readonly T[]) => React.ReactNode;
  /** How many items to render after the hero strip. 0 = none. Items
   *  beyond TOP_RESULTS + restLimit are reachable via seeAllHref. */
  restLimit: number;
  /** Destination for the "see all N →" link in the section head. Shown
   *  only when items.length exceeds what the section displays. */
  seeAllHref: string;
}) {
  const top = items.slice(0, TOP_RESULTS);
  const rest = items.slice(TOP_RESULTS, TOP_RESULTS + restLimit);
  const visibleCount = top.length + rest.length;
  const hasMore = items.length > visibleCount;
  return (
    <div className="section">
      <div className="section-head">
        <h2>{heading}</h2>
        {hasMore ? (
          <Link to={seeAllHref} className="section-more">
            see all {items.length} →
          </Link>
        ) : (
          <span className="count tabular">{items.length}</span>
        )}
      </div>
      <div className="hero-strip">{top.map((item) => renderHero(item))}</div>
      {rest.length > 0 && renderRest(rest)}
    </div>
  );
}
