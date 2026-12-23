// One plank of the shelf. Spines are placed absolutely from the packed
// layout, so facing a record out only moves its neighbours sideways.

import { Play } from "lucide-react";
import { memo, type CSSProperties } from "react";

import type { Album } from "../api/types";
import { readableOn, type CoverInk } from "../color/inks";
import { AlbumRowMenu } from "../components/AlbumRowMenu";
import { Cover } from "../components/Cover";
import { albumPath } from "../recordPages";
import { Link } from "../router";
import { facePlacement, type ShelfRow as Row } from "./shelfLayout";

interface Props {
  row: Row;
  height: number;
  width: number;
  /** Album facing out, if any. */
  facing: string | null;
  inkOf: (album: Album) => CoverInk;
  onFace: (albumId: string) => void;
  onPlay: (albumId: string) => void;
}

export const ShelfRow = memo(function ShelfRow({
  row,
  height,
  width,
  facing,
  inkOf,
  onFace,
  onPlay,
}: Props) {
  const facingIndex = row.cells.findIndex((c) => c.record?.album.id === facing);
  const placed = facePlacement(row, facingIndex, { width, faceSize: height });

  return (
    <div className="shelf-row" style={{ height }}>
      {row.cells.map((cell, i) => {
        const shift = facingIndex >= 0 && i > facingIndex ? placed.shift : 0;
        const box = {
          width: cell.width,
          transform: `translateX(${cell.x + shift}px)`,
        };
        if (!cell.record) {
          return (
            <div key={`section-${cell.divider}`} className="shelf-divider" style={{ ...box, fontSize: dividerSize(cell.divider ?? "", height) }}>
              {cell.divider}
            </div>
          );
        }
        const { album, title } = cell.record;
        const ink = inkOf(album);
        const style = {
          ...box,
          "--spine": `${cell.width}px`,
          background: ink.ground,
          color: readableOn(ink.ground),
        } as CSSProperties;
        const label = `${album.name}, ${album.artist ?? "unknown artist"}`;
        const text = (
          <span className="shelf-spine-text">
            <b style={{ color: ink.text }}>{title}</b>
            <i>{album.artist}</i>
          </span>
        );
        // Facing out, the spine and its cover both lead to the sleeve.
        return i === facingIndex ? (
          <Link
            key={album.id}
            to={albumPath(album.id)}
            className="shelf-spine"
            style={style}
            aria-label={`open ${label}`}
          >
            {text}
          </Link>
        ) : (
          <button
            key={album.id}
            type="button"
            className="shelf-spine"
            style={style}
            title={label}
            aria-label={`turn around ${label}`}
            onClick={() => onFace(album.id)}
          >
            {text}
          </button>
        );
      })}
      {facingIndex >= 0 && (
        <Face
          key={facing}
          album={row.cells[facingIndex]!.record!.album}
          size={height}
          left={placed.left}
          onPlay={onPlay}
        />
      )}
    </div>
  );
});

/** Long names (genres) shrink until they fit the height of the shelf. */
function dividerSize(text: string, height: number): number {
  return Math.min(60, (height - 20) / (text.length * 0.44));
}

function Face({
  album,
  size,
  left,
  onPlay,
}: {
  album: Album;
  size: number;
  left: number;
  onPlay: (albumId: string) => void;
}) {
  return (
    <div className="shelf-face" style={{ left, width: size }}>
      <Link to={albumPath(album.id)} aria-label={`open ${album.name}`}>
        <Cover
          coverArt={album.coverArt}
          seed={album.name}
          size={600}
          alt={`${album.name} by ${album.artist ?? "unknown artist"}`}
        />
      </Link>
      <button
        type="button"
        className="shelf-play"
        onClick={() => onPlay(album.id)}
        aria-label={`play ${album.name}`}
        title="play"
      >
        <Play size={24} fill="currentColor" strokeWidth={0} />
      </button>
      <AlbumRowMenu album={album} />
    </div>
  );
}
