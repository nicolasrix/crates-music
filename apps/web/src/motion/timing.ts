/** One clock for everything that moves: parts that touch have to start, move
 *  and stop together. Kept in step with --move and --ease-move in motion.css. */
export const MOVE_MS = 420;
export const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";

export const reducedMotion = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches;
