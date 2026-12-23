import { useEffect, useMemo, useRef } from "react";

import type { Track } from "../api/types";
import { useCoverInks } from "../color/inkStore";
import { useListMotion } from "../motion/useListMotion";
import { QueueRow, type QueueActions } from "./QueueRow";
import { useReorder } from "./useReorder";

export interface QueuedSong {
  id: string;
  track: Track | undefined;
}

/** Everything still to come, as a pile of records lying flat. */
export function QueueList({
  songs,
  onPlay,
  onRemove,
  onMove,
}: {
  songs: readonly QueuedSong[];
  onPlay: (id: string) => void;
  onRemove: (id: string) => void;
  /** `to` counts from the first song still to come. */
  onMove: (id: string, to: number) => void;
}) {
  const ref = useRef<HTMLOListElement>(null);
  const keys = useMemo(() => songs.map((s) => s.id), [songs]);
  const covers = useMemo(
    () =>
      songs.map(({ track }) => ({
        coverArt: track?.coverArt,
        name: track?.album ?? track?.title ?? "",
      })),
    [songs],
  );
  const { inkOf } = useCoverInks(covers);
  const skipMotion = useListMotion(ref, keys);
  const { grab, step } = useReorder({ list: ref, keys, skipMotion, onMove });

  // One object for all rows and renders, so a change redraws only its own row.
  const latest = useRef({ onPlay, onRemove, onMove, grab, step });
  useEffect(() => {
    latest.current = { onPlay, onRemove, onMove, grab, step };
  });
  const actions = useMemo<QueueActions>(
    () => ({
      play: (id) => latest.current.onPlay(id),
      remove: (id) => latest.current.onRemove(id),
      playNext: (id) => latest.current.onMove(id, 0),
      grab: (e, id) => latest.current.grab(e, id),
      step: (e, id) => latest.current.step(e, id),
    }),
    [],
  );

  return (
    <ol className="flat" ref={ref}>
      {songs.map(({ id, track }, i) => (
        <QueueRow
          key={id}
          id={id}
          track={track}
          ink={inkOf(covers[i]!)}
          cover={!track?.albumId || track.albumId !== songs[i - 1]?.track?.albumId}
          first={i === 0}
          actions={actions}
        />
      ))}
    </ol>
  );
}
