// Minimal sRGB-hex → OKLCH conversion. OKLCH is the app's working color
// space (all design tokens in tokens.css are oklch) — its lightness axis
// is perceptually uniform, which is what lets the artwork-tint guardrails
// pin text/background contrast by construction: two colors a fixed L apart
// read with the same contrast at any hue.
//
// Matrices are Björn Ottosson's reference OKLab constants.

export interface Oklch {
  /** Perceptual lightness, 0..1. */
  l: number;
  /** Chroma, 0..~0.37 for sRGB-representable colors. */
  c: number;
  /** Hue angle in degrees, 0..360. Meaningless when c ≈ 0. */
  h: number;
}

function srgbToLinear(u: number): number {
  return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4);
}

/** Parse `#rgb` / `#rrggbb` (case-insensitive, leading `#` optional).
 *  Returns null on anything else rather than guessing. */
export function hexToOklch(hex: string): Oklch | null {
  const raw = hex.startsWith("#") ? hex.slice(1) : hex;
  const expanded =
    raw.length === 3
      ? raw
          .split("")
          .map((ch) => ch + ch)
          .join("")
      : raw;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) return null;

  const [L, a, b] = srgbToOklab(
    parseInt(expanded.slice(0, 2), 16),
    parseInt(expanded.slice(2, 4), 16),
    parseInt(expanded.slice(4, 6), 16),
  );
  return { l: L, ...toPolar(a, b) };
}

/** 8-bit sRGB channels → OKLab [L, a, b]. */
export function srgbToOklab(
  r8: number,
  g8: number,
  b8: number,
): [number, number, number] {
  const r = srgbToLinear(r8 / 255);
  const g = srgbToLinear(g8 / 255);
  const b = srgbToLinear(b8 / 255);
  const lms0 = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const lms1 = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const lms2 = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * lms0 + 0.793617785 * lms1 - 0.0040720468 * lms2,
    1.9779984951 * lms0 - 2.428592205 * lms1 + 0.4505937099 * lms2,
    0.0259040371 * lms0 + 0.7827717662 * lms1 - 0.808675766 * lms2,
  ];
}

/** OKLab a/b → chroma + hue in degrees. */
export function toPolar(a: number, b: number): { c: number; h: number } {
  return {
    c: Math.hypot(a, b),
    h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360,
  };
}

/** OKLCH → `#rrggbb`, giving up chroma (never lightness or hue) until the
 *  colour fits in sRGB. */
export function oklchToHex({ l, c, h }: Oklch): string {
  const rad = (h * Math.PI) / 180;
  for (let chroma = c; ; chroma *= 0.96) {
    const a = chroma * Math.cos(rad);
    const b = chroma * Math.sin(rad);
    const x = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const y = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const z = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const rgb = [
      4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z,
      -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z,
      -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z,
    ];
    if (rgb.every((v) => v >= -0.001 && v <= 1.001) || chroma < 0.002) {
      return "#" + rgb.map(linearToHex).join("");
    }
  }
}

function linearToHex(v: number): string {
  const u = Math.min(1, Math.max(0, v));
  const s = u <= 0.0031308 ? u * 12.92 : 1.055 * u ** (1 / 2.4) - 0.055;
  return Math.round(s * 255)
    .toString(16)
    .padStart(2, "0");
}

/** WCAG contrast ratio between two `#rrggbb` colours. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

function luminance(hex: string): number {
  const ch = (i: number) => srgbToLinear(parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5);
}

/** Shortest angular distance between two hues, 0..180 degrees. */
export function hueDistanceDeg(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}
