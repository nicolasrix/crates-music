// A song in the queue: its record lying flat, so you read the spine.

import { ChevronsUp, GripHorizontal, Trash2, X } from "lucide-react";
import { memo, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";

import type { Track } from "../api/types";
import { readableOn, type CoverInk } from "../color/inks";
import { Cover } from "../components/Cover";
import { TrackRowMenu } from "../components/TrackRowMenu";
import { EASE, MOVE_MS, reducedMotion } from "../motion/timing";
import { useSwipe } from "../motion/useSwipe";
import { fmtDuration } from "../utils/format";

export interface QueueActions {
  play: (key: string) => void;
  remove: (key: string) => void;
  playNext: (key: string) => void;
  grab: (e: PointerEvent<HTMLElement>, key: string) => void;
  step: (e: KeyboardEvent, key: string) => void;
}

export const QueueRow = memo(function QueueRow({
  id,
  track,
  ink,
  cover,
  first,
  actions,
}: {
  id: string;
  track: Track | undefined;
  ink: CoverInk;
  /** Only the first of several songs from one record shows its cover. */
  cover: boolean;
  first: boolean;
  actions: QueueActions;
}) {
  const ref = useRef<HTMLLIElement>(null);
  const face = useRef<HTMLDivElement>(null);
  useSwipe(ref, {
    axis: "x",
    reach: (el) => el.clientWidth,
    start: (target) => !target.closest(".flat-handle"),
    move: (by) => {
      ref.current!.dataset.swipe = by < 0 ? "remove" : "next";
      face.current!.style.transform = `translateX(${first && by > 0 ? by / 5 : by}px)`;
    },
    end: (by, done) => {
      const el = face.current!;
      const width = el.clientWidth;
      const out = done < 0;
      const from = first && by > 0 ? by / 5 : by;
      el.style.transform = "";
      const settle = () => {
        delete ref.current?.dataset.swipe;
        if (out) actions.remove(id);
      };
      // It slides back in while it is carried up, on top of the others.
      if (done > 0 && !first) actions.playNext(id);
      if (reducedMotion()) return settle();
      const left = out ? (width + by) / width : 1;
      const run = el.animate(
        { transform: [`translateX(${from}px)`, `translateX(${out ? -width : 0}px)`] },
        { duration: Math.max(120, MOVE_MS * left * 0.7), easing: EASE, fill: out ? "forwards" : "none" },
      );
      run.onfinish = settle;
    },
  });

  const title = track?.title ?? "unknown song";
  return (
    <li
      ref={ref}
      data-row={id}
      className="flat-row"
      style={
        {
          "--ink": ink.ground,
          "--on-ink": readableOn(ink.ground),
          "--title-ink": ink.text,
        } as CSSProperties
      }
    >
      <div className="flat-under" aria-hidden>
        <span>
          <ChevronsUp size={24} /> play next
        </span>
        <span>
          remove <Trash2 size={22} />
        </span>
      </div>
      <div className="flat-face" ref={face}>
        <button
          type="button"
          className="flat-play"
          onClick={() => actions.play(id)}
          aria-label={`play ${title}, ${track?.artist ?? "unknown artist"}`}
        >
          <span className="flat-cover">
            {cover && track && (
              <Cover coverArt={track.coverArt} seed={track.album ?? title} size={100} alt="" />
            )}
          </span>
          <span className="flat-text">
            <b>{title}</b>
            <i>{[track?.artist, track?.album].filter(Boolean).join(", ")}</i>
          </span>
          <span className="flat-time">{fmtDuration(track?.duration)}</span>
        </button>
        <button
          type="button"
          className="flat-tool flat-remove"
          onClick={() => actions.remove(id)}
          aria-label={`remove ${title}`}
          title="remove"
        >
          <X size={20} />
        </button>
        {track && (
          <TrackRowMenu
            track={track}
            showQueueActions={false}
            extraItems={[
              {
                key: "next",
                label: "play next",
                icon: <ChevronsUp size={14} strokeWidth={1.5} />,
                onClick: () => actions.playNext(id),
                disabled: first,
              },
              {
                key: "remove",
                label: "remove from queue",
                icon: <Trash2 size={14} strokeWidth={1.5} />,
                onClick: () => actions.remove(id),
              },
            ]}
          />
        )}
        <button
          type="button"
          className="flat-tool flat-handle"
          onPointerDown={(e) => actions.grab(e, id)}
          onKeyDown={(e) => actions.step(e, id)}
          aria-label={`move ${title}: drag, or use the arrow keys`}
          title="drag to move"
        >
          <GripHorizontal size={22} />
        </button>
      </div>
    </li>
  );
});
