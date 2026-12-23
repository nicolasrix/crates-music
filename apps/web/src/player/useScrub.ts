import { useEffect, useRef, useState } from "react";
import { usePlayer } from "./PlayerContext";

const KEY_STEP_S = 5;

// useScrub — pulls position + duration from the underlying <audio> element
// (exposed via PlayerContext) on each animation frame while playing. We
// don't broadcast timeupdate through React state on the context itself
// because it would re-render every consumer 4–60×/s.
//
// Seek model: pointerdown captures the pointer and starts a drag. While
// dragging, the bar shows a *preview* ratio (so the thumb tracks the
// cursor immediately, decoupled from the RAF read of audio.currentTime).
// pointerup commits the preview to audio.currentTime. Click-without-drag
// is just a degenerate drag — same code path.
export function useScrub() {
  const { isPlaying, audio } = usePlayer();
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const rafRef = useRef<number | null>(null);
  const draggingRef = useRef(false);
  const [dragPct, setDragPct] = useState<number | null>(null);

  useEffect(() => {
    if (!audio) return;
    const tick = () => {
      // Don't fight the user: while they're dragging, the preview owns the
      // displayed position. Reading audio.currentTime here would still be
      // safe (we don't write it until release) but the extra setState
      // would just churn re-renders that get overridden by dragPct anyway.
      if (!draggingRef.current) {
        setPosition(audio.currentTime || 0);
        setDuration(audio.duration || 0);
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    if (isPlaying) {
      tick();
    } else {
      setPosition(audio.currentTime || 0);
      setDuration(audio.duration || 0);
    }
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [isPlaying, audio]);

  function ratioFromEvent(
    e: React.PointerEvent<HTMLDivElement>,
    el: HTMLDivElement
  ): number {
    const rect = el.getBoundingClientRect();
    const ratio = (e.clientX - rect.left) / rect.width;
    return Math.max(0, Math.min(1, ratio));
  }

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!audio || !audio.duration) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingRef.current = true;
    setDragPct(ratioFromEvent(e, e.currentTarget) * 100);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    setDragPct(ratioFromEvent(e, e.currentTarget) * 100);
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (dragPct !== null && audio?.duration) {
      audio.currentTime = (dragPct / 100) * audio.duration;
      setPosition(audio.currentTime);
    }
    setDragPct(null);
  };

  const playPct = duration > 0 ? Math.min(100, (position / duration) * 100) : 0;
  const pct = dragPct ?? playPct;
  // While dragging, also show the previewed time on the left readout — this
  // makes "I want to go to ~2:45" land in seconds rather than guess-and-check.
  const previewSeconds =
    dragPct !== null && duration > 0 ? (dragPct / 100) * duration : position;

  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = { ArrowLeft: -KEY_STEP_S, ArrowRight: KEY_STEP_S }[e.key];
    if (!step || !audio?.duration) return;
    e.preventDefault();
    audio.currentTime = Math.max(
      0,
      Math.min(audio.duration, audio.currentTime + step),
    );
    setPosition(audio.currentTime);
  };

  return {
    /** 0..100, following the pointer during a drag. */
    pct,
    seconds: previewSeconds,
    duration,
    dragging: dragPct !== null,
    /** Spread onto the element whose width is the song's length. */
    slider: {
      role: "slider",
      tabIndex: 0,
      "aria-label": "seek",
      "aria-valuemin": 0,
      "aria-valuemax": Math.round(duration),
      "aria-valuenow": Math.round(previewSeconds),
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
      onKeyDown,
    },
  } as const;
}
