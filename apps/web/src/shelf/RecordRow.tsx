// One shelf that scrolls sideways: a playlist, search hits, similar records.
// The first record faces out, so every row opens with a cover.

import { useMemo, useRef, useState } from "react";

import type { Album } from "../api/types";
import { useCoverInks } from "../color/inkStore";
import { lastOpenedAlbum } from "../motion/travel";
import { singleRow, toRecord } from "./shelfLayout";
import { ShelfRow } from "./ShelfRow";
import { usePlayRecord } from "./usePlayRecord";
import { useShelfSize } from "./useShelfSize";

export function RecordRow({
  albums,
  label,
  onPlay,
  scale,
}: {
  albums: readonly Album[];
  label: string;
  /** Defaults to playing the album from the top. */
  onPlay?: (albumId: string) => void;
  scale?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { height } = useShelfSize(ref, scale);
  const { inkOf } = useCoverInks(albums);
  const row = useMemo(() => singleRow(albums.map(toRecord)), [albums]);
  const [picked, setPicked] = useState<string | null>(lastOpenedAlbum);
  const playAlbum = usePlayRecord();

  const last = row.cells.at(-1);
  const facing = albums.some((a) => a.id === picked) ? picked : albums[0]?.id;
  const width = (last ? last.x + last.width : 0) + height;

  return (
    <div className="record-row" ref={ref} role="group" aria-label={label}>
      {height > 0 && last && (
        <div style={{ width }}>
          <ShelfRow
            row={row}
            height={height}
            width={width}
            facing={facing ?? null}
            inkOf={inkOf}
            onFace={setPicked}
            onPlay={onPlay ?? playAlbum}
          />
        </div>
      )}
    </div>
  );
}
