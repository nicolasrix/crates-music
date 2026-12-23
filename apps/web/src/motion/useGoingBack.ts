import { useState } from "react";

import { getRepeat, isStepBack } from "../player/repeat";
import { useSync } from "../sync/SyncContext";

/** Whether the queue last moved backwards. Kept on its own because the queue's
 *  position changes a moment before the song it points at is known. */
export function useGoingBack(): boolean {
  const { now_playing_index: index, queue } = useSync().state.playback;
  const [last, setLast] = useState({ index, back: false });
  if (last.index === index) return last.back;
  const back =
    index !== null &&
    last.index !== null &&
    isStepBack(last.index, index, queue.items.length, getRepeat());
  setLast({ index, back });
  return back;
}
