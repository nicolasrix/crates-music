import { useLayoutEffect } from "react";

import { readableOn, type CoverInk } from "../color/inks";

/** Tells the scrolling area around a record page what the page is printed in,
 *  for the scrollbar beside it (styles/scrollbar.css). Null until that is known. */
export function usePageInk(ink: CoverInk | null) {
  const ground = ink?.ground;
  useLayoutEffect(() => {
    if (!ground) return;
    const main = document.querySelector<HTMLElement>(".shell > main");
    main?.style.setProperty("--page", ground);
    main?.style.setProperty("--on-page", readableOn(ground));
    return () => {
      main?.style.removeProperty("--page");
      main?.style.removeProperty("--on-page");
    };
  }, [ground]);
}
