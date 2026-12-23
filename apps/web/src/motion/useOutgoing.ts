import { useEffect, useRef, useState } from "react";

import { MOVE_MS } from "./timing";

interface Outgoing<T> {
  key: string;
  value: T;
}

/** What was shown under the previous `key`, for as long as it takes to move it
 *  away; null the rest of the time and on the first appearance. */
export function useOutgoing<T>(
  key: string | undefined,
  value: T,
): Outgoing<T> | null {
  const latest = useRef(value);
  const [state, setState] = useState<{
    key: string | undefined;
    gone: Outgoing<T> | null;
  }>({ key, gone: null });
  let gone = state.gone;
  if (state.key !== key) {
    gone =
      state.key === undefined || key === undefined
        ? null
        : { key: state.key, value: latest.current };
    setState({ key, gone });
  }
  useEffect(() => {
    latest.current = value;
  });
  useEffect(() => {
    if (state.gone === null) return;
    const timer = setTimeout(
      () => setState((s) => ({ ...s, gone: null })),
      MOVE_MS,
    );
    return () => clearTimeout(timer);
  }, [state]);
  return gone;
}
