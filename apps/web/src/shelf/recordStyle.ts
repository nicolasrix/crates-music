import type { CSSProperties } from "react";

import { readableOn, type CoverInk } from "../color/inks";

/** Cover inks and title size, as the CSS variables a record page uses. */
export function recordStyle(ink: CoverInk, title: string): CSSProperties {
  const longestWord = Math.max(1, ...title.split(/[\s-]+/).map((w) => w.length));
  const size = title.length > 34 ? 64 : title.length > 20 ? 88 : 128;
  return {
    "--ink": ink.ground,
    "--on-ink": readableOn(ink.ground),
    "--band": ink.text,
    "--on-band": readableOn(ink.text),
    "--title-max": `${size}px`,
    "--title-word": longestWord,
  } as CSSProperties;
}
