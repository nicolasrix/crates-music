// Home's opening banner: the newest album in the library, wearing its own
// artwork. Shares .hero with the detail pages, so the colours and contrast
// guardrails are the same ones.
//
// Newest rather than last played on purpose: play history comes from the one
// Navidrome account every user shares, so "last played" would show one
// person's listening to another.

import { Fragment, type ReactNode } from "react";
import { Play } from "lucide-react";
import type { Album } from "../api/types";
import { Link } from "../router";
import { fmtDuration } from "../utils/format";
import { Cover } from "./Cover";
import { HeroBackdrop } from "./HeroBackdrop";

export function HomeHero({
  album,
  coverUrl,
  onPlay,
}: {
  album: Album;
  /** The same URL the page extracts its palette from, so it loads once. */
  coverUrl: string | null;
  onPlay: () => void;
}) {
  const href = `/albums/${album.id}`;
  return (
    <div className="hero">
      <HeroBackdrop url={coverUrl} />
      {/* Mouse/touch convenience only — the title is the accessible link. */}
      <Link to={href} className="cover-lg" tabIndex={-1} aria-hidden="true">
        <Cover
          coverArt={album.coverArt}
          seed={album.name}
          size={600}
          alt=""
          loading="eager"
        />
      </Link>
      <div className="meta-stack">
        <div className="kind">new in your library</div>
        <h1 className="is-clamped" title={album.name}>
          <Link to={href} className="hero-title-link">
            {album.name}
          </Link>
        </h1>
        <div className="sub">
          {albumDetails(album).map((detail, i) => (
            <Fragment key={i}>
              {i > 0 && <span aria-hidden>·</span>}
              {detail}
            </Fragment>
          ))}
        </div>
        <div className="actions">
          <button
            type="button"
            className="play-disc"
            onClick={onPlay}
            aria-label={`play ${album.name}`}
            title="play album"
          >
            <Play size={20} fill="currentColor" strokeWidth={0} />
          </button>
        </div>
      </div>
    </div>
  );
}

/** Holds the banner's space while albums load, so the page doesn't jump. */
export function HomeHeroPlaceholder() {
  return (
    <div className="hero" aria-hidden="true">
      <div className="cover-lg" />
    </div>
  );
}

function albumDetails(album: Album): ReactNode[] {
  const { artist, artistId, year, songCount, duration } = album;
  return [
    artist && artistId ? (
      <Link to={`/artists/${artistId}`} className="sub-link">
        {artist}
      </Link>
    ) : (
      artist && <span>{artist}</span>
    ),
    year ? <span>{year}</span> : null,
    songCount ? (
      <span>{`${songCount} track${songCount === 1 ? "" : "s"}`}</span>
    ) : null,
    duration ? <span>{fmtDuration(duration)}</span> : null,
  ].filter(Boolean);
}
