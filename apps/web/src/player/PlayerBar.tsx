// Bottom-fixed transport. Three-column grid: now-playing on the left,
// transport+scrubber centered, autoplay toggle right-aligned. Reads the
// active artwork palette from the ArtworkPalette context so the scrubber
// fill tints to match the page the user is on.

import {
  Cast,
  ListMusic,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
  Speaker,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { useRef, useState, type CSSProperties } from "react";
import { artAttrs, useCoverPalette } from "../components/ArtworkPalette";
import { coverArtUrl } from "../api/client";
import { useCoverInk } from "../color/inkStore";
import { readableOn } from "../color/inks";
import { beginTrackDrag, usePointerFine } from "../dnd/trackDrag";
import { Cover } from "../components/Cover";
import { EntityRating } from "../components/EntityRating";
import { TrackRowMenu } from "../components/TrackRowMenu";
import { coverMark } from "../motion/coverMark";
import { SongReel } from "../motion/Reel";
import { Link, useRoute } from "../router";
import { fmtDuration } from "../utils/format";
import { PHONE, useMediaQuery } from "../utils/useMediaQuery";
import { isRecommended } from "../sync/queueSources";
import { useSync } from "../sync/SyncContext";
import { useAutoplay } from "./AutoplayContext";
import { LyricsToggle } from "./LyricsPanel";
import { nextMode, type PlayMode } from "./playMode";
import { usePlayMode } from "./PlayModeContext";
import { usePlayer } from "./PlayerContext";
import { nextRepeat, setRepeat, useRepeat, type RepeatMode } from "./repeat";
import { useRecommendationFeedback } from "./useRecommendationFeedback";
import { usePullUp } from "./usePullUp";
import { useScrub } from "./useScrub";
import { VolumeControl } from "./VolumeControl";

// Wording for the tri-state shuffle button. Kept next to the button
// rather than in playMode.ts: these are UI copy, not part of the mode's
// meaning, and the settings page phrases the same states differently.
const MODE_LABEL: Record<PlayMode, string> = {
  in_order: "in order",
  shuffle: "shuffle",
  smart_shuffle: "shuffle + recommendations",
};

export function PlayerBar({ leaving = false }: { leaving?: boolean }) {
  const {
    nowPlaying,
    isPlaying,
    togglePlay,
    next,
    prev,
    hasNext,
    hasPrev,
  } = usePlayer();
  // Tint the bar from the *playing* track's cover — not the page being
  // browsed. Same 600px URL as the detail pages, so the palette query
  // cache is shared with them.
  const palette = useCoverPalette(
    nowPlaying
      ? coverArtUrl(nowPlaying.coverArt, 600, nowPlaying.album ?? nowPlaying.title)
      : null,
  );
  // Desktop-only: drag the now-playing card onto a sidebar playlist. Same
  // pointer:fine gate as the tracklist rows.
  const pointerFine = usePointerFine();
  // Only used on the record pages, where the bar is printed in solid ink.
  const ink = useCoverInk(
    nowPlaying?.coverArt,
    nowPlaying?.album ?? nowPlaying?.title ?? "",
  );
  // Fade the card while it's the drag source (mirrors the tracklist rows).
  const [dragging, setDragging] = useState(false);

  const barRef = useRef<HTMLDivElement>(null);
  const phone = useMediaQuery(PHONE);
  usePullUp(barRef, phone && !leaving && Boolean(nowPlaying?.albumId));

  // Empty state — keep the chrome bar visible so the layout doesn't shift.
  if (!nowPlaying) {
    return (
      <div className="player">
        <div className="text-fg-faint text-sm px-3">
          nothing playing — pick an album.
        </div>
        <div />
        <div />
      </div>
    );
  }

  const art = artAttrs(palette);
  const style = {
    ...art.style,
    "--ink": ink.ground,
    "--on-ink": readableOn(ink.ground),
  } as CSSProperties;

  return (
    <div
      ref={barRef}
      className={`player ${art.className} ${leaving ? "is-leaving" : ""}`}
      inert={leaving}
      style={style}
    >
      <div
        className={`np${pointerFine ? " is-draggable" : ""}${dragging ? " is-dragging" : ""}`}
        draggable={pointerFine}
        onDragStart={
          pointerFine
            ? (e) => {
                beginTrackDrag(e.dataTransfer, nowPlaying.id, nowPlaying.title);
                setDragging(true);
              }
            : undefined
        }
        onDragEnd={pointerFine ? () => setDragging(false) : undefined}
      >
        <div
          className="cover"
          {...(nowPlaying.albumId
            ? coverMark("albums", {
                id: nowPlaying.albumId,
                name: nowPlaying.album ?? "",
                coverArt: nowPlaying.coverArt,
              })
            : {})}
        >
          <SongReel id={nowPlaying.albumId ?? nowPlaying.id} className="np-cover">
            <Cover
              coverArt={nowPlaying.coverArt}
              seed={nowPlaying.album ?? nowPlaying.title}
              size={100}
              alt=""
            />
          </SongReel>
        </div>
        <SongReel id={nowPlaying.id} className="meta">
          <div className="title">{nowPlaying.title}</div>
          <div className="sub">
            {nowPlaying.artistId && nowPlaying.artist ? (
              // draggable=false so a drag here moves the track (via the .np
              // card's draggable), not the anchor's URL.
              <Link to={`/artists/${nowPlaying.artistId}`} draggable={false}>
                {nowPlaying.artist}
              </Link>
            ) : (
              (nowPlaying.artist ?? "—")
            )}
            <span className="sep"> · </span>
            {nowPlaying.albumId && nowPlaying.album ? (
              <Link to={`/albums/${nowPlaying.albumId}`} draggable={false}>
                {nowPlaying.album}
              </Link>
            ) : (
              (nowPlaying.album ?? "—")
            )}
          </div>
        </SongReel>
        {/* Same shape as the queue rows — the now-playing track is by
            definition already in the queue, so "play next" / "add to
            queue" are hidden. What remains: add to playlist, go to
            album, go to artist. */}
        <TrackRowMenu track={nowPlaying} showQueueActions={false} />
      </div>

      <div className="transport-col">
        <div className="transport">
          <ShuffleButton />
          <RepeatButton />
          <button
            className="icon-btn"
            onClick={prev}
            disabled={!hasPrev}
            aria-label="previous"
            title="previous"
          >
            <SkipBack size={18} strokeWidth={1.5} />
          </button>
          <button
            className="icon-btn play-bar"
            onClick={togglePlay}
            aria-label={isPlaying ? "pause" : "play"}
            title={isPlaying ? "pause" : "play"}
          >
            {isPlaying ? (
              <Pause size={16} fill="currentColor" strokeWidth={0} />
            ) : (
              <Play size={16} fill="currentColor" strokeWidth={0} />
            )}
          </button>
          <button
            className="icon-btn"
            onClick={next}
            disabled={!hasNext}
            aria-label="next"
            title="next"
          >
            <SkipForward size={18} strokeWidth={1.5} />
          </button>
          <AutoplayButton />
        </div>
        <Scrubber />
      </div>

      <PlayerTools trackId={nowPlaying.id} />
    </div>
  );
}

export function ShuffleButton() {
  const { mode, cycleMode } = usePlayMode();
  return (
    <button
      className={`icon-btn shuffle-btn ${mode === "in_order" ? "" : "is-on"}`}
      onClick={cycleMode}
      aria-label={`play mode: ${MODE_LABEL[mode]}`}
      // Tri-state, so the title has to say both what it is now and
      // what one more click gets you — a lit-vs-unlit icon can't.
      title={`${MODE_LABEL[mode]} — click for ${MODE_LABEL[nextMode(mode)]}`}
      aria-pressed={mode !== "in_order"}
    >
      <Shuffle size={18} strokeWidth={1.5} />
      {mode === "smart_shuffle" && (
        <Sparkles className="shuffle-badge" size={10} strokeWidth={2} />
      )}
    </button>
  );
}

const REPEAT_LABEL: Record<RepeatMode, string> = {
  off: "off",
  all: "whole queue",
  one: "this song",
};

export function RepeatButton() {
  const mode = useRepeat();
  const Icon = mode === "one" ? Repeat1 : Repeat;
  const pause = mode === "off" ? "" : ", autoplay waits";
  return (
    <button
      className={`icon-btn ${mode === "off" ? "" : "is-on"}`}
      onClick={() => setRepeat(nextRepeat(mode))}
      aria-label={`repeat: ${REPEAT_LABEL[mode]}`}
      aria-pressed={mode !== "off"}
      title={`repeat: ${REPEAT_LABEL[mode]}${pause}. Click for ${REPEAT_LABEL[nextRepeat(mode)]}.`}
    >
      <Icon size={18} strokeWidth={1.5} />
    </button>
  );
}

export function AutoplayButton() {
  const { autoplay, setAutoplay } = useAutoplay();
  return (
    <button
      className={`icon-btn ${autoplay ? "is-on" : ""}`}
      onClick={() => setAutoplay(!autoplay)}
      aria-label="autoplay"
      title="autoplay (keeps the queue topped up with recommendations)"
    >
      <Sparkles size={18} strokeWidth={1.5} />
    </button>
  );
}

/** Everything about the playing song that isn't transport: ratings, lyrics,
 *  output, volume, queue. Shared by the bar and the sleeve page. */
export function PlayerTools({ trackId }: { trackId: string }) {
  const { outputEnabled, setOutputEnabled, queueLength } = usePlayer();
  const onQueuePage = useRoute().path === "/queue";
  return (
    <div className="right-cluster">
      <EntityRating kind="track" id={trackId} />
      <RecommendationFeedback trackId={trackId} />
      {/* Owns its own open state and the panel it opens, so the bar
          stays a bar — see LyricsPanel for why the panel portals out
          of here rather than rendering as a child. */}
      <LyricsToggle />
      <button
        className={`icon-btn ${outputEnabled ? "is-on" : ""}`}
        onClick={() => setOutputEnabled(!outputEnabled)}
        aria-label={outputEnabled ? "audio plays on this device" : "remote control only (silent)"}
        aria-pressed={outputEnabled}
        title={
          outputEnabled
            ? "Audio output: this device. Tap to make this a silent remote — playback continues on your other device."
            : "Remote control only — this device is silent. Tap to play audio here too."
        }
      >
        {outputEnabled ? (
          <Speaker size={18} strokeWidth={1.5} />
        ) : (
          <Cast size={18} strokeWidth={1.5} />
        )}
      </button>
      <VolumeControl />
      <Link
        to="/queue"
        className={`icon-btn queue-btn ${onQueuePage ? "is-on" : ""}`}
        aria-label={`open queue (${queueLength} item${queueLength === 1 ? "" : "s"})`}
      >
        <ListMusic size={18} strokeWidth={1.5} />
        {queueLength > 0 && <span className="queue-count tabular">{queueLength}</span>}
      </Link>
    </div>
  );
}

function Scrubber() {
  const { pct, seconds, duration, dragging, slider } = useScrub();
  return (
    <div className="scrub">
      <span className="time">{fmtDuration(seconds)}</span>
      <div className={`scrub-bar ${dragging ? "is-dragging" : ""}`} {...slider}>
        <div className="fill" style={{ width: `${pct}%` }} />
        <div className="thumb" style={{ left: `${pct}%` }} />
      </div>
      <span className="time">{fmtDuration(duration)}</span>
    </div>
  );
}

// Thumb-up / thumb-down pill. Labeled "Rate recommendation" so the
// user understands the votes are about *the recommendation choice*
// (was this a good fit to play right now?), not the song itself — no
// risk of the user expecting this to feed a Subsonic-style "favorite"
// or "starred" list. The label is rendered inline rather than as a
// tooltip so it remains visible without hover, since hover-only
// affordances are easy to miss in a persistent player.
//
// Only shown for songs the recommender queued. Rating a song you picked
// yourself would feed it misleading signal.
export function RecommendationFeedback({ trackId }: { trackId: string }) {
  const { vote, pending, cast } = useRecommendationFeedback(trackId);
  const { state } = useSync();
  const idx = state.playback.now_playing_index;
  if (idx === null || !isRecommended(state.playback.queue.items[idx])) return null;

  return (
    <div
      className="rec-feedback"
      role="group"
      aria-label="rate this recommendation"
    >
      <span className="rec-feedback__label" aria-hidden="true">
        rate rec
      </span>
      <button
        type="button"
        className={`rec-feedback__btn up ${vote === "up" ? "is-active" : ""}`}
        aria-label="good recommendation"
        aria-pressed={vote === "up"}
        title="good recommendation"
        disabled={pending}
        onClick={() => cast("up")}
      >
        <ThumbsUp
          size={14}
          strokeWidth={1.75}
          fill={vote === "up" ? "currentColor" : "none"}
        />
      </button>
      <button
        type="button"
        className={`rec-feedback__btn down ${vote === "down" ? "is-active" : ""}`}
        aria-label="poor recommendation"
        aria-pressed={vote === "down"}
        title="poor recommendation"
        disabled={pending}
        onClick={() => cast("down")}
      >
        <ThumbsDown
          size={14}
          strokeWidth={1.75}
          fill={vote === "down" ? "currentColor" : "none"}
        />
      </button>
    </div>
  );
}
