// The playing song, as a band that fills up while it plays. The whole band is
// the seek bar; the controls sit on top of it.

import { Pause, Play, SkipBack, SkipForward } from "lucide-react";

import type { Track } from "../api/types";
import { TrackRowMenu } from "../components/TrackRowMenu";
import { SongReel } from "../motion/Reel";
import { usePlayer } from "../player/PlayerContext";
import { useScrub } from "../player/useScrub";
import { fmtDuration } from "../utils/format";

export function PlayingBand({ track }: { track: Track }) {
  const { isPlaying, togglePlay, next, prev, hasNext, hasPrev } = usePlayer();
  const { pct, seconds, duration, slider } = useScrub();
  return (
    <div className="band">
      <div className="band-seek" {...slider}>
        <div className="band-fill" style={{ width: `${pct}%` }} />
      </div>
      <SongReel id={track.id} className="band-title">
        {track.title}
      </SongReel>
      <span className="band-time">
        {fmtDuration(seconds)} / {fmtDuration(duration || track.duration)}
      </span>
      <div className="band-controls">
        <button type="button" onClick={prev} disabled={!hasPrev} aria-label="previous" title="previous">
          <SkipBack size={24} fill="currentColor" />
        </button>
        <button
          type="button"
          onClick={togglePlay}
          aria-label={isPlaying ? "pause" : "play"}
          title={isPlaying ? "pause" : "play"}
        >
          {isPlaying ? (
            <Pause size={34} fill="currentColor" strokeWidth={0} />
          ) : (
            <Play size={34} fill="currentColor" strokeWidth={0} />
          )}
        </button>
        <button type="button" onClick={next} disabled={!hasNext} aria-label="next" title="next">
          <SkipForward size={24} fill="currentColor" />
        </button>
        <TrackRowMenu track={track} showQueueActions={false} />
      </div>
    </div>
  );
}
