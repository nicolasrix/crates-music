// The record pages (shelf, sleeve) use the whole window: no sidebar column,
// and on a sleeve the playing row stands in for the player bar.

export const isRecordPage = (path: string): boolean =>
  path === "/shelf" || path === "/sleeve" || path.startsWith("/sleeve/");

export const sleevePath = (albumId: string): string =>
  `/sleeve/${encodeURIComponent(albumId)}`;

/** The album a sleeve URL names; null for the "whatever is playing" sleeve. */
export function sleeveAlbumId(path: string): string | null {
  const m = path.match(/^\/sleeve\/([^/]+)$/);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
}

/** True when the page itself shows the playing song's controls. */
export function sleeveHasPlayer(
  path: string,
  playingAlbumId: string | undefined,
): boolean {
  if (!playingAlbumId) return false;
  return path === "/sleeve" || sleeveAlbumId(path) === playingAlbumId;
}
