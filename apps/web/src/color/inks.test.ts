import { describe, expect, it } from "vitest";

import {
  BLANK_INK,
  familyOf,
  INK_FAMILIES,
  inkFromPixels,
  NEUTRAL_FAMILY,
  readableOn,
} from "./inks";
import { contrastRatio, hexToOklch, oklchToHex } from "./oklch";

/** Pixels from [hex, count] blocks. */
function pixels(...blocks: [string, number][]): number[] {
  return blocks.flatMap(([hex, n]) => {
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    return Array.from({ length: n }, () => [...rgb, 255]).flat();
  });
}
const family = (...b: [string, number][]) =>
  familyOf(inkFromPixels(pixels(...b))!.order);

describe("inkFromPixels", () => {
  it("names plain covers by their colour", () => {
    expect(family(["#d9201e", 100])).toBe("red");
    expect(family(["#f5cf2b", 100])).toBe("yellow");
    expect(family(["#2348c8", 100])).toBe("indigo");
    expect(family(["#101010", 100])).toBe(NEUTRAL_FAMILY);
  });

  it("takes a strong colour over a larger black area", () => {
    expect(family(["#0a0a0a", 75], ["#d9201e", 25])).toBe("red");
  });

  it("keeps a cover black when the colour is only a detail", () => {
    expect(family(["#0a0a0a", 95], ["#d9201e", 5])).toBe(NEUTRAL_FAMILY);
  });

  it("gives near-identical covers the same ink", () => {
    const a = inkFromPixels(pixels(["#c8281f", 100]))!;
    const b = inkFromPixels(pixels(["#cc2b24", 100]))!;
    expect(a.ground).toBe(b.ground);
  });

  it("always pairs a ground with readable text", () => {
    for (let r = 0; r < 256; r += 51)
      for (let g = 0; g < 256; g += 51)
        for (let b = 0; b < 256; b += 51) {
          const hex =
            "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
          const ink = inkFromPixels(pixels([hex, 60], ["#8899aa", 40]))!;
          expect(contrastRatio(ink.ground, ink.text)).toBeGreaterThan(4.2);
        }
  });

  it("returns null without visible pixels", () => {
    expect(inkFromPixels([])).toBeNull();
    expect(inkFromPixels([255, 0, 0, 0])).toBeNull();
  });
});

describe("ink helpers", () => {
  it("sorts unread covers after everything else", () => {
    const black = inkFromPixels(pixels(["#000000", 10]))!;
    expect(BLANK_INK.order).toBeGreaterThan(black.order);
    expect(black.order).toBeGreaterThan(INK_FAMILIES.length * 5 - 1);
  });

  it("picks the more readable of black and white", () => {
    expect(readableOn("#ffff00")).toBe("#141414");
    expect(readableOn("#101060")).toBe("#ffffff");
  });
});

describe("oklchToHex", () => {
  it("round-trips a colour inside sRGB", () => {
    const back = hexToOklch(oklchToHex(hexToOklch("#3b7dd8")!))!;
    expect(back.l).toBeCloseTo(hexToOklch("#3b7dd8")!.l, 2);
    expect(back.h).toBeCloseTo(hexToOklch("#3b7dd8")!.h, 0);
  });

  it("gives up chroma, not lightness, outside sRGB", () => {
    expect(hexToOklch(oklchToHex({ l: 0.7, c: 0.4, h: 150 }))!.l).toBeCloseTo(0.7, 1);
  });
});
