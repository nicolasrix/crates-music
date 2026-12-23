import { EASE, MOVE_MS, reducedMotion } from "../motion/timing";
import { pulledUp } from "../motion/travel";
import { useSwipe } from "../motion/useSwipe";
import { navigate } from "../router";

const REACH_PX = 220;

/** The player bar is the top edge of the playing page: pulled up, the page
 *  comes with it. */
export function usePullUp(
  ref: { current: HTMLElement | null },
  enabled: boolean,
) {
  useSwipe(
    ref,
    {
      axis: "y",
      reach: () => REACH_PX,
      start: (target) => !target.closest(".scrub, .volume"),
      move: (by) => {
        ref.current!.dataset.pulling = "";
        ref.current!.style.transform = `translateY(${by < 0 ? by : by / 8}px)`;
      },
      end: (by, done) => {
        const bar = ref.current!;
        if (done < 0) {
          pulledUp();
          navigate("/sleeve", bar.querySelector("[data-cover]"));
          return;
        }
        bar.style.transform = "";
        const rest = () => delete bar.dataset.pulling;
        if (reducedMotion()) {
          rest();
          return;
        }
        bar.animate(
          { transform: [`translateY(${by < 0 ? by : by / 8}px)`, "none"] },
          { duration: MOVE_MS / 2, easing: EASE },
        ).onfinish = rest;
      },
    },
    enabled,
  );
}
