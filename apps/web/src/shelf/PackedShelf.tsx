// Records packed into rows that end flush with the page.

import { useEffect, useMemo, useRef, useState } from "react";

import type { Album } from "../api/types";
import type { CoverInk } from "../color/inks";
import { lastOpenedAlbum } from "../motion/travel";
import { useGoneRows } from "../motion/useGoneRows";
import { usePlayer } from "../player/PlayerContext";
import { defaultFace, type ShelfRow as Row } from "./shelfLayout";
import { ShelfRow } from "./ShelfRow";
import { useRowsDrawn } from "./useRowsDrawn";
import { usePlayRecord } from "./usePlayRecord";

const NO_FACES: ReadonlyMap<number, string> = new Map();

export function PackedShelf({
  rows,
  width,
  height,
  inkOf,
}: {
  rows: readonly Row[];
  width: number;
  height: number;
  inkOf: (album: Album) => CoverInk;
}) {
  const { nowPlaying } = usePlayer();
  const play = usePlayRecord();
  // Row numbers mean something else once the shelf is laid out again.
  const [faces, setFaces] = useState<{ of: unknown; at: ReadonlyMap<number, string> }>(
    { of: rows, at: NO_FACES },
  );
  const turned = faces.of === rows ? faces.at : NO_FACES;
  // The record that was just looked at is still in your hand.
  const [inHand] = useState(lastOpenedAlbum);
  const onFace = useMemo(
    () =>
      rows.map((_, i) => (id: string) =>
        setFaces((prev) => ({
          of: rows,
          at: new Map(prev.of === rows ? prev.at : NO_FACES).set(i, id),
        })),
      ),
    [rows],
  );
  const [shown, setShown] = useState(false);
  useEffect(() => setShown(rows.length > 0), [rows.length]);
  const ref = useRef<HTMLDivElement>(null);
  useGoneRows(ref, rows);
  const isDrawn = useRowsDrawn(rows, () => {
    const top = ref.current?.getBoundingClientRect().top ?? 0;
    return {
      from: Math.max(0, Math.floor(-top / height)),
      fit: Math.ceil(innerHeight / height) + 1,
    };
  });
  const planks = rows.map((row, i) => !isDrawn(i) ? (
    <div key={i} className="shelf-row" style={{ height }} />
  ) : (
    <ShelfRow
      key={i}
      row={row}
      height={height}
      width={width}
      facing={
        turned.get(i) ??
        recordIn(row, inHand) ??
        defaultFace(row, i, nowPlaying?.albumId)
      }
      inkOf={inkOf}
      onFace={onFace[i]!}
      onPlay={play}
      arriving={shown}
    />
  ));
  return (
    <div className="shelf-planks" ref={ref}>
      {planks}
    </div>
  );
}

const recordIn = (row: Row, id: string | null): string | null =>
  id && row.cells.some((c) => c.record?.album.id === id) ? id : null;
