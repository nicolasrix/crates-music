// Records packed into rows that end flush with the page.

import { useEffect, useMemo, useState } from "react";

import type { Album } from "../api/types";
import type { CoverInk } from "../color/inks";
import { usePlayer } from "../player/PlayerContext";
import { defaultFace, type ShelfRow as Row } from "./shelfLayout";
import { ShelfRow } from "./ShelfRow";
import { usePlayRecord } from "./usePlayRecord";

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
  const [faces, setFaces] = useState<ReadonlyMap<number, string>>(new Map());
  // Row numbers mean something else once the shelf is laid out again.
  useEffect(() => setFaces(new Map()), [rows]);
  const onFace = useMemo(
    () =>
      rows.map(
        (_, i) => (id: string) => setFaces((prev) => new Map(prev).set(i, id)),
      ),
    [rows],
  );
  return rows.map((row, i) => (
    <ShelfRow
      key={i}
      row={row}
      height={height}
      width={width}
      facing={faces.get(i) ?? defaultFace(row, i, nowPlaying?.albumId)}
      inkOf={inkOf}
      onFace={onFace[i]!}
      onPlay={play}
    />
  ));
}
