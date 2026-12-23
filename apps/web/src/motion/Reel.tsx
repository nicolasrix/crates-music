import type { ReactNode } from "react";

import { useGoingBack } from "./useGoingBack";
import { useOutgoing } from "./useOutgoing";

interface ReelProps {
  id: string;
  className?: string;
  children: ReactNode;
}

/** A reel that turns with the queue: backwards for "previous". */
export function SongReel(props: ReelProps) {
  return <Reel {...props} back={useGoingBack()} />;
}

/** A window onto one item. The next one pushes the last one out, like the
 *  reel of a counter, so the two never overlap. */
export function Reel({
  id,
  back,
  className = "",
  children,
}: ReelProps & { back: boolean }) {
  const gone = useOutgoing(id, children);
  return (
    <div className={`reel ${className} ${gone && back ? "is-back" : ""}`}>
      {/* Keeping its key keeps its element, so a picture is not loaded anew. */}
      {gone && (
        <div key={gone.key} className="reel-out" aria-hidden="true">
          {gone.value}
        </div>
      )}
      <div key={id} className={gone ? "reel-in" : ""}>
        {children}
      </div>
    </div>
  );
}
