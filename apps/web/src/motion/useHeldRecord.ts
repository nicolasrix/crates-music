import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { getRepeat, isStepBack } from "../player/repeat";
import { changeRecord } from "./travel";

/** Keeps the playing page as it was until the browser has a picture of it, then
 *  changes all of it at once. `ready` is false while the queue has moved on
 *  but its song is not known yet. */
export function useHeldRecord<T extends { id: string; index: number; total: number }>(
  live: T,
  ready: boolean,
): T {
  const [shownId, setShownId] = useState(live.id);
  const latest = useRef(live);
  const [kept, setKept] = useState(live);
  const same = ready && live.id === shownId;
  if (same && kept !== live) setKept(live);
  useLayoutEffect(() => {
    latest.current = live;
  });
  const { id, index, total } = live;
  const keptIndex = kept.index;
  useEffect(() => {
    if (!ready || id === shownId) return;
    changeRecord({
      mark: `albums/${id}`,
      back: isStepBack(keptIndex, index, total, getRepeat()),
      update: () => flushSync(() => setShownId(latest.current.id)),
    });
    // keptIndex cannot change while another record is waiting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, shownId, ready]);
  return same ? live : kept;
}
