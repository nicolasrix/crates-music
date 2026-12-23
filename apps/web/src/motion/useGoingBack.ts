import { useState } from "react";

import { useSync } from "../sync/SyncContext";

/** Whether the queue last moved backwards. Kept on its own because the queue's
 *  position changes a moment before the song it points at is known. */
export function useGoingBack(): boolean {
  const index = useSync().state.playback.now_playing_index;
  const [last, setLast] = useState({ index, back: false });
  if (last.index === index) return last.back;
  const back = index !== null && last.index !== null && index < last.index;
  setLast({ index, back });
  return back;
}
