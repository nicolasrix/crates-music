// One plank of the shelf. Spines are placed absolutely from the packed layout;
// a cover opens out of its spine while the others make room (motion/rowPlaces).

import { useQueryClient } from "@tanstack/react-query";
import { Play } from "lucide-react";
import {
  memo,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";

import { coverArtUrl, getAlbum } from "../api/client";
import type { Album } from "../api/types";
import { readableOn, type CoverInk } from "../color/inks";
import { AlbumRowMenu } from "../components/AlbumRowMenu";
import { Cover } from "../components/Cover";
import { coverMark } from "../motion/coverMark";
import { preload } from "../motion/preload";
import { faceKey, rowPlaces, spineKey } from "../motion/rowPlaces";
import { placeStyle, useRowMotion } from "../motion/useRowMotion";
import { albumPath } from "../recordPages";
import { Link, navigate } from "../router";
import type { ShelfRow as Row } from "./shelfLayout";

const FACE_PX = 600;
/** A turn waits this long for its cover, then starts with the bare ink. */
const PATIENCE_MS = 120;

interface Props {
  row: Row;
  height: number;
  width: number;
  /** Album facing out, if any. */
  facing: string | null;
  inkOf: (album: Album) => CoverInk;
  onFace: (albumId: string) => void;
  onPlay: (albumId: string) => void;
  /** The row is new on a page that was already open. */
  arriving?: boolean;
}

const faceUrl = (a: Album) => coverArtUrl(a.coverArt, FACE_PX, a.name);

export const ShelfRow = memo(function ShelfRow({
  row,
  height,
  width,
  facing,
  inkOf,
  onFace,
  onPlay,
  arriving = false,
}: Props) {
  // Records that faced out a moment ago and are still turning back.
  const [turn, setTurn] = useState<{ facing: string | null; leaving: string[] }>(
    { facing, leaving: [] },
  );
  if (turn.facing !== facing) {
    const leaving = [...turn.leaving, turn.facing].filter(
      (id): id is string => id !== null && id !== facing,
    );
    setTurn({ facing, leaving });
  }
  const { leaving } = turn;
  const places = useMemo(
    () => rowPlaces(row, facing, leaving, { width, faceSize: height }),
    [row, facing, leaving, width, height],
  );
  const ref = useRef<HTMLDivElement>(null);
  useRowMotion(ref, row, places, arriving, () =>
    setTurn((t) => (t.leaving.length > 0 ? { ...t, leaving: [] } : t)),
  );

  const queryClient = useQueryClient();
  const wanted = useRef<string | null>(null);
  const turnAround = (album: Album) => {
    wanted.current = album.id;
    // Opening it is the likely next step.
    void queryClient.prefetchQuery({
      queryKey: ["album", album.id],
      queryFn: () => getAlbum(album.id),
      staleTime: 60_000,
    });
    const patience = new Promise((done) => setTimeout(done, PATIENCE_MS));
    void Promise.race([preload(faceUrl(album)), patience]).then(() => {
      if (wanted.current === album.id) onFace(album.id);
    });
  };

  return (
    <div className="shelf-row" style={{ height }} ref={ref}>
      {row.cells.map((cell) => {
        const key = cell.record
          ? spineKey(cell.record.album.id)
          : `divider:${cell.divider}`;
        const box = {
          width: cell.width,
          transform: placeStyle(places.get(key)!),
        };
        if (!cell.record) {
          return (
            <div
              key={key}
              data-place={key}
              className="shelf-divider"
              style={{ ...box, fontSize: dividerSize(cell.divider ?? "", height) }}
            >
              {cell.divider}
            </div>
          );
        }
        const { album, title } = cell.record;
        const ink = inkOf(album);
        const out = album.id === facing;
        const label = `${album.name}, ${album.artist ?? "unknown artist"}`;
        // One element for both states: swapping it would cut the turn short.
        return (
          <a
            key={key}
            data-place={key}
            href={albumPath(album.id)}
            className="shelf-spine"
            style={
              {
                ...box,
                "--spine": `${cell.width}px`,
                "--type": `${typeSize(cell.width)}px`,
                background: ink.ground,
                color: readableOn(ink.ground),
              } as CSSProperties
            }
            title={label}
            aria-label={`${out ? "open" : "turn around"} ${label}`}
            {...(out ? {} : { role: "button" })}
            onPointerEnter={() => void preload(faceUrl(album))}
            onClick={(e: MouseEvent<HTMLAnchorElement>) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey) return;
              e.preventDefault();
              if (out) navigate(albumPath(album.id), e.currentTarget);
              else turnAround(album);
            }}
          >
            <span className="shelf-spine-text">
              <b style={{ color: ink.text }}>{title}</b>
              <i>{album.artist}</i>
            </span>
          </a>
        );
      })}
      {row.cells.map(({ record }) => {
        const key = record && faceKey(record.album.id);
        const place = key && places.get(key);
        return place ? (
          <Face
            key={key}
            place={key}
            album={record.album}
            ink={inkOf(record.album).ground}
            size={height}
            transform={placeStyle(place)}
            leaving={record.album.id !== facing}
            onPlay={onPlay}
          />
        ) : null;
      })}
    </div>
  );
});

/** Whole pixels: the browser has to prepare the letters for every size anew,
 *  which is most of the work in drawing a shelf. */
const typeSize = (spine: number) =>
  Math.round(Math.min(27, Math.max(15, spine * 0.62)));

/** Long names (genres) shrink until they fit the height of the shelf. */
function dividerSize(text: string, height: number): number {
  return Math.min(60, (height - 20) / (text.length * 0.44));
}

function Face({
  album,
  place,
  ink,
  size,
  transform,
  leaving,
  onPlay,
}: {
  album: Album;
  place: string;
  ink: string;
  size: number;
  transform: string;
  leaving: boolean;
  onPlay: (albumId: string) => void;
}) {
  return (
    <div
      className="shelf-face"
      data-place={place}
      inert={leaving}
      style={{ width: size, transform, background: ink }}
    >
      <Link
        to={albumPath(album.id)}
        aria-label={`open ${album.name}`}
        {...(leaving ? {} : coverMark("albums", album))}
      >
        <Cover
          coverArt={album.coverArt}
          seed={album.name}
          size={FACE_PX}
          alt={`${album.name} by ${album.artist ?? "unknown artist"}`}
        />
      </Link>
      <div className="shelf-shade" />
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
