import { useState } from "react";

import type { Track } from "../api/types";
import { TrackRowMenu } from "../components/TrackRowMenu";
import { fmtDuration } from "../utils/format";

/** The track list printed on a sleeve. */
export function TrackList({
  tracks,
  playingId,
  ranked = false,
  onPlay,
}: {
  tracks: readonly Track[];
  playingId: string | undefined;
  /** Number by position and name the album: for charts, not albums. */
  ranked?: boolean;
  onPlay: (index: number) => void;
}) {
  // Fades in only if the page had to wait for it.
  const [late] = useState(tracks.length === 0);
  if (tracks.length === 0) return null;
  return (
    <ol className={late ? "record-tracks is-late" : "record-tracks"}>
      {tracks.map((t, i) => (
        <li key={t.id} aria-current={t.id === playingId || undefined}>
          <button type="button" onClick={() => onPlay(i)}>
            <span>{ranked ? i + 1 : (t.track ?? i + 1)}</span>
            <span>
              <span className="track-title">{t.title}</span>
              {ranked && t.album && <small>{t.album}</small>}
            </span>
            <span>{fmtDuration(t.duration)}</span>
          </button>
          <TrackRowMenu track={t} />
        </li>
      ))}
    </ol>
  );
}
