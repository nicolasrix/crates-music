import { useRef, useState } from "react";

import type { Track } from "../api/types";
import { EASE, MOVE_MS, reducedMotion } from "../motion/timing";
import { swipedFrom } from "../motion/travel";
import { useSwipe } from "../motion/useSwipe";
import { usePlayer } from "../player/PlayerContext";
import { indexAfter, useRepeat } from "../player/repeat";
import { useSync } from "../sync/SyncContext";

export interface CoverNeighbours {
  before: Track | undefined;
  after: Track | undefined;
}

/** Swiping the cover of the playing page changes the song. The covers of the
 *  songs around it lie right beside it, so one pushes the other along. Within a
 *  record that is the same picture; to another record, the page comes with it. */
export function useCoverSwipe(
  ref: { current: HTMLElement | null },
  enabled: boolean,
): CoverNeighbours {
  const { state, trackMeta } = useSync();
  const { queue, now_playing_index: index } = state.playback;
  const { next, prev } = usePlayer();
  const repeat = useRepeat();
  const following = index === null ? null : indexAfter(index, queue.items.length, repeat);
  const songAt = (i: number) => trackMeta.get(queue.items[i]?.track_id ?? "");
  const live: CoverNeighbours =
    index === null
      ? { before: undefined, after: undefined }
      : { before: songAt(index - 1), after: following === null ? undefined : songAt(following) };
  // The song changes while the covers are still sliding.
  const [held, setHeld] = useState<CoverNeighbours | null>(null);
  const run = useRef<Animation | null>(null);

  const strip = () => ref.current?.querySelector<HTMLElement>(".cover-strip");
  const give = (by: number) => ((by < 0 ? live.after : live.before) ? by : by / 5);
  useSwipe(
    ref,
    {
      axis: "x",
      reach: (el) => el.clientWidth,
      start: () => !run.current,
      move: (by) => {
        const el = strip();
        if (el) el.style.transform = `translateX(${give(by)}px)`;
      },
      end: (by, done) => {
        const el = strip();
        const width = ref.current?.clientWidth ?? 0;
        if (!el) return;
        const from = give(by);
        const other = done < 0 ? live.after : done > 0 ? live.before : undefined;
        const change = () => (done < 0 ? next : prev)();
        const here = index === null ? undefined : songAt(index);
        if (other && other.albumId !== here?.albumId && !reducedMotion()) {
          // The page takes over from here, starting where the finger let go.
          swipedFrom(from);
          change();
          // Nothing came of it, e.g. the connection is gone.
          setTimeout(() => el.style.removeProperty("transform"), 1000);
          return;
        }
        el.style.transform = "";
        if (other) {
          setHeld(live);
          change();
        }
        if (reducedMotion()) {
          setHeld(null);
          return;
        }
        const to = other ? Math.sign(by) * width : 0;
        run.current = el.animate(
          { transform: [`translateX(${from}px)`, `translateX(${to}px)`] },
          { duration: MOVE_MS, easing: EASE },
        );
        run.current.onfinish = run.current.oncancel = () => {
          run.current = null;
          setHeld(null);
        };
      },
    },
    enabled,
  );
  return held ?? live;
}
