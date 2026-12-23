import type { Artist } from "../api/types";
import { ArtistRowMenu } from "../components/ArtistRowMenu";
import { Cover } from "../components/Cover";
import { coverMark } from "../motion/coverMark";
import { artistPath } from "../recordPages";
import { Link } from "../router";

/** Artist photos edge to edge. Scrolls sideways, or wraps into a wall. */
export function ArtistStrip({
  artists,
  label,
  wrap = false,
}: {
  artists: readonly Artist[];
  label: string;
  wrap?: boolean;
}) {
  return (
    <div
      className={`artist-strip ${wrap ? "is-wall" : ""}`}
      role="group"
      aria-label={label}
    >
      {artists.map((a) => (
        <div key={a.id} className="artist-tile">
          <Link to={artistPath(a.id)}>
            <div className="artist-photo" {...coverMark("artists", a)}>
              <Cover coverArt={a.coverArt} seed={a.name} size={300} alt="" />
            </div>
            <b>
              <span>{a.name}</span>
            </b>
          </Link>
          <ArtistRowMenu artist={a} />
        </div>
      ))}
    </div>
  );
}
