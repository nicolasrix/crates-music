// Marks the covers that can travel from one page to the next. The mark names
// the record or artist, so the same one can be found on both pages, and
// carries enough to draw the next page before its data has loaded.

export interface Marked {
  id: string;
  name: string;
  coverArt?: string | undefined;
}

export type MarkedKind = "albums" | "artists";

/** Data attributes for the element that holds a cover. */
export function coverMark(kind: MarkedKind, item: Marked) {
  return {
    "data-cover": `${kind}/${item.id}`,
    "data-cover-name": item.name,
    ...(item.coverArt ? { "data-cover-art": item.coverArt } : {}),
  };
}

/** The mark of the cover a page is about; null when it is about none. */
export function markOfPath(path: string): string | null {
  const m = path.match(/^\/(albums|artists)\/([^/?]+)(?:\?.*)?$/);
  if (!m) return null;
  try {
    return `${m[1]}/${decodeURIComponent(m[2]!)}`;
  } catch {
    return null;
  }
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Whether enough of a cover shows for the eye to follow it. */
export function mostlyInside(box: Box, frame: Box): boolean {
  const width = Math.min(box.right, frame.right) - Math.max(box.left, frame.left);
  const height =
    Math.min(box.bottom, frame.bottom) - Math.max(box.top, frame.top);
  const area = (box.right - box.left) * (box.bottom - box.top);
  return width > 0 && height > 0 && area > 0 && (width * height) / area > 0.4;
}
