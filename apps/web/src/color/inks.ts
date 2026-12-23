// Record inks: one fixed set of colours that every spine and sleeve is
// printed in. Using each cover's exact colour makes a shelf of hundreds look
// muddy, because near-misses sit side by side. Snapping to a shared set keeps
// each record recognisable while the shelf reads as one thing.

import {
  contrastRatio,
  hueDistanceDeg,
  oklchToHex,
  srgbToOklab,
  toPolar,
  type Oklch,
} from "./oklch";

interface Ink extends Oklch {
  hex: string;
  /** Position in a colour-sorted shelf. */
  order: number;
}

/** What a cover contributes to the UI. */
export interface CoverInk {
  /** Spine / page colour. */
  ground: string;
  /** Readable on `ground` (≥ 4.5:1), from the cover when it has one. */
  text: string;
  order: number;
}

const TONES = 5;
const NEUTRAL_ORDER = 100;
export const INK_FAMILIES = [
  "crimson", "red", "orange", "amber", "yellow", "lime", "green",
  "teal", "cyan", "blue", "indigo", "violet", "magenta", "pink",
] as const;
export const NEUTRAL_FAMILY = "black and white";

// Hue, lightness and chroma at which each family is most itself.
const FAMILY_TONE: readonly [h: number, l: number, c: number][] = [
  [8, 0.6, 0.19], [27, 0.58, 0.21], [45, 0.68, 0.18], [68, 0.78, 0.155],
  [92, 0.86, 0.16], [118, 0.78, 0.17], [148, 0.58, 0.14], [178, 0.6, 0.11],
  [212, 0.7, 0.11], [245, 0.58, 0.14], [266, 0.47, 0.2], [295, 0.5, 0.19],
  [330, 0.58, 0.2], [355, 0.74, 0.13],
];

const COLOURED: readonly Ink[] = FAMILY_TONE.flatMap(([h, l, c], family) =>
  [
    { l: 0.87, c: Math.min(0.07, c * 0.5) },
    { l: (l + 0.87) / 2, c: c * 0.72 },
    { l, c },
    { l: (l + 0.33) / 2, c: c * 0.8 },
    { l: 0.33, c: Math.min(0.1, c * 0.55) },
  ].map((t, tone) => ({
    ...t,
    h,
    hex: oklchToHex({ ...t, h }),
    order: family * TONES + tone,
  })),
);

const NEUTRAL: readonly Ink[] = [
  { l: 0.93, c: 0.006, h: 90 },
  { l: 0.72, c: 0.006, h: 90 },
  { l: 0.45, c: 0.006, h: 270 },
  { l: 0.2, c: 0.008, h: 270 },
].map((t, i) => ({ ...t, hex: oklchToHex(t), order: NEUTRAL_ORDER + i }));

const BLACK = "#141414";
const WHITE = "#ffffff";

/** Shown until a cover has been read, and for covers that can't be. */
export const BLANK_INK: CoverInk = {
  ground: NEUTRAL[2]!.hex,
  text: WHITE,
  order: NEUTRAL_ORDER + NEUTRAL.length,
};

export function familyOf(order: number): string {
  return INK_FAMILIES[Math.floor(order / TONES)] ?? NEUTRAL_FAMILY;
}

/** The family's most typical colour, for swatches. */
export function familySwatch(family: string): string {
  const i = (INK_FAMILIES as readonly string[]).indexOf(family);
  return i < 0 ? NEUTRAL[3]!.hex : COLOURED[i * TONES + 2]!.hex;
}

export function readableOn(ground: string): string {
  return contrastRatio(BLACK, ground) > contrastRatio(WHITE, ground)
    ? BLACK
    : WHITE;
}

export function nearestInk(colour: Oklch): Ink {
  if (colour.c < 0.032) {
    return minBy(NEUTRAL, (ink) => Math.abs(ink.l - colour.l));
  }
  return minBy(
    COLOURED,
    (ink) =>
      (hueDistanceDeg(ink.h, colour.h) / 26) ** 2 +
      ((ink.l - colour.l) / 0.1) ** 2 +
      0.7 * ((ink.c - colour.c) / 0.09) ** 2,
  );
}

interface Cluster extends Oklch {
  share: number;
}

/** RGBA pixels of a (small) cover → its inks. Null for an empty image. */
export function inkFromPixels(rgba: ArrayLike<number>): CoverInk | null {
  const clusters = clusterPixels(rgba);
  if (clusters.length === 0) return null;

  // Prefer a real colour over a bigger grey area, as long as there is a fair
  // amount of colour: a red logo on black should give a red record.
  const colourful = clusters.filter(
    (k) => k.c > 0.045 && k.share > 0.07 && k.l > 0.2,
  );
  const colourShare = colourful.reduce((sum, k) => sum + k.share, 0);
  const main =
    colourShare > 0.14
      ? minBy(colourful, (k) => -(k.share ** 0.6) * Math.min(k.c, 0.16))
      : clusters[0]!;
  const ground = nearestInk(main);

  const text = clusters
    .filter((k) => k !== main)
    .sort((a, b) => weight(b) - weight(a))
    .map((k) => nearestInk(k).hex)
    .find((hex) => contrastRatio(hex, ground.hex) >= 4.5);

  return {
    ground: ground.hex,
    text: text ?? readableOn(ground.hex),
    order: ground.order,
  };
}

const weight = (k: Cluster) => Math.sqrt(k.share) * (k.c + 0.05);

const CLUSTERS = 7;
const ROUNDS = 10;

/** Deterministic k-means in OKLab, largest cluster first. */
function clusterPixels(rgba: ArrayLike<number>): Cluster[] {
  const px: [number, number, number][] = [];
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (rgba[i + 3]! < 128) continue;
    px.push(srgbToOklab(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!));
  }
  if (px.length === 0) return [];

  let centres = [px[0]!];
  while (centres.length < CLUSTERS) {
    centres = [
      ...centres,
      minBy(px, (p) => -Math.min(...centres.map((c) => dist(p, c)))),
    ];
  }
  let counts: number[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    const sums = centres.map(() => [0, 0, 0, 0]);
    for (const p of px) {
      let best = 0;
      for (let k = 1; k < centres.length; k++) {
        if (dist(p, centres[k]!) < dist(p, centres[best]!)) best = k;
      }
      const s = sums[best]!;
      s[0]! += p[0];
      s[1]! += p[1];
      s[2]! += p[2];
      s[3]! += 1;
    }
    counts = sums.map((s) => s[3]!);
    centres = sums.map((s, k) =>
      s[3]! > 0
        ? [s[0]! / s[3]!, s[1]! / s[3]!, s[2]! / s[3]!]
        : centres[k]!,
    );
  }
  return centres
    .map(([l, a, b], k) => ({ l, ...toPolar(a, b), share: counts[k]! / px.length }))
    .filter((k) => k.share > 0.015)
    .sort((a, b) => b.share - a.share);
}

function dist(p: readonly number[], q: readonly number[]): number {
  return (p[0]! - q[0]!) ** 2 + (p[1]! - q[1]!) ** 2 + (p[2]! - q[2]!) ** 2;
}

/** First item with the lowest score. `items` must not be empty. */
function minBy<T>(items: readonly T[], score: (item: T) => number): T {
  let best: T = items[0]!;
  let bestScore = score(best);
  for (const item of items) {
    const s = score(item);
    if (s < bestScore) {
      best = item;
      bestScore = s;
    }
  }
  return best;
}
