// Where records live in the URL, and where the routes of the previous design
// went. Old addresses keep working: they are in bookmarks and home screens.

import type { ShelfSort } from "./shelf/shelfLayout";

export type ShelfView = ShelfSort | "playlists";

export const SHELF_VIEWS: readonly { view: ShelfView; label: string }[] = [
  { view: "colour", label: "colour" },
  { view: "genre", label: "genre" },
  { view: "artist", label: "artist" },
  { view: "year", label: "year" },
  { view: "playlists", label: "playlists" },
  { view: "added", label: "added" },
  { view: "played", label: "most played" },
  { view: "random", label: "random" },
  { view: "singles", label: "singles" },
];

export const shelfPath = (view: ShelfView): string => `/?by=${view}`;

/** The shelf a query string asks for; null when it names none we know. */
export function shelfViewFrom(search: string): ShelfView | null {
  const by = new URLSearchParams(search).get("by");
  return SHELF_VIEWS.find((v) => v.view === by)?.view ?? null;
}

export const albumPath = (id: string): string =>
  `/albums/${encodeURIComponent(id)}`;
export const artistPath = (id: string): string =>
  `/artists/${encodeURIComponent(id)}`;

const LISTS: Record<string, ShelfView> = {
  recent: "added",
  "most-played": "played",
  random: "random",
};

/** New address of a retired route, or null if `path` is current. */
export function movedTo(path: string): string | null {
  if (path === "/shelf" || path === "/station") return "/";
  if (path === "/albums" || path === "/artists") return shelfPath("artist");
  const list = path.match(/^\/(?:albums|artists)\/(recent|most-played|random)$/);
  if (list) return shelfPath(LISTS[list[1]!]!);
  const sleeve = path.match(/^\/sleeve\/([^/]+)$/);
  return sleeve ? `/albums/${sleeve[1]}` : null;
}

/** The id in `/albums/:id` or `/artists/:id`; null for anything else. */
export function detailId(
  path: string,
  section: "albums" | "artists",
): string | null {
  const id = path.match(/^\/(albums|artists)\/([^/]+)$/);
  if (!id || id[1] !== section || movedTo(path)) return null;
  try {
    return decodeURIComponent(id[2]!);
  } catch {
    return null;
  }
}

/** True when the page itself holds the playing song's controls, so the player
 *  bar is not needed. */
export function sleeveHasPlayer(
  path: string,
  playingAlbumId: string | undefined,
): boolean {
  if (!playingAlbumId) return false;
  return path === "/sleeve" || detailId(path, "albums") === playingAlbumId;
}
