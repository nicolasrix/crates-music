import { useEffect, useState } from "react";

import { MOVE_MS } from "../motion/timing";

const STEP = 4;

/** The rows on screen: the first one, and how many fit. */
export interface Screen {
  from: number;
  fit: number;
}

/** Which rows to draw. A shelf that is laid out again starts with the ones on
 *  screen and gets the rest once things have stopped moving, because hundreds of
 *  records at once would make a phone stutter. */
export function useRowsDrawn(
  rows: readonly unknown[],
  onScreen: () => Screen,
): (row: number) => boolean {
  const [state, setState] = useState({ rows, drawn: Infinity, from: 0, fit: 0 });
  let now = state;
  if (state.rows !== rows) {
    const { from, fit } = onScreen();
    // Another shelf starts at the top, the same one stays where it was.
    now = { rows, drawn: fit, from, fit };
    setState(now);
  }
  const { drawn, from, fit } = now;
  const done = drawn >= rows.length;
  useEffect(() => {
    if (done) return;
    const timer = setTimeout(
      () => setState((s) => ({ ...s, drawn: s.drawn + STEP })),
      drawn === fit ? MOVE_MS * 1.5 : 16,
    );
    return () => clearTimeout(timer);
  }, [done, drawn, fit, rows]);
  return (row) => row < drawn || (row >= from && row < from + fit);
}
