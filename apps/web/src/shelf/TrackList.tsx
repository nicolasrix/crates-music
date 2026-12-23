import type { ReactNode } from "react";

import type { Track } from "../api/types";
import { TrackRowMenu } from "../components/TrackRowMenu";
import { fmtDuration } from "../utils/format";

/** The track list printed on a sleeve. */
export function TrackList({
  tracks,
  playingId,
  band = null,
  ranked = false,
  onPlay,
}: {
  tracks: readonly Track[];
  playingId: string | undefined;
  /** Replaces the playing song's row; null leaves the row in place. */
  band?: ReactNode;
  /** Number by position and name the album: for charts, not albums. */
  ranked?: boolean;
  onPlay: (index: number) => void;
}) {
  return (
    <ol className="record-tracks">
      {tracks.map((t, i) =>
        t.id === playingId && band ? (
          <li key={t.id} className="is-band">
            {band}
          </li>
        ) : (
          <li key={t.id} aria-current={t.id === playingId || undefined}>
            <button type="button" onClick={() => onPlay(i)}>
              <span>{ranked ? i + 1 : (t.track ?? i + 1)}</span>
              <span>
                {t.title}
                {ranked && t.album && <small>{t.album}</small>}
              </span>
              <span>{fmtDuration(t.duration)}</span>
            </button>
            <TrackRowMenu track={t} />
          </li>
        ),
      )}
    </ol>
  );
}
