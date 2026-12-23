// Larger album covers: what the gateway replaced, and what it wants to ask
// about. Admin-only on the server, like the panel that uses it.

import { readTokens } from "../auth/tokens";
import { apiFetch } from "./http";

export type CoverStatus = "auto" | "review" | "approved" | "rejected";

export interface FoundCover {
  album_id: string;
  name: string;
  artist: string;
  status: CoverStatus;
  /** Navidrome's cover id; shows whichever picture is in use. */
  cover_art: string;
  current: [number, number];
  new: [number, number];
  provider: string;
  /** What the catalogue calls it, for telling editions apart. */
  title: string;
}

export interface CoverReport {
  enabled: boolean;
  /** Albums per status, including those without a replacement. */
  counts: Partial<Record<CoverStatus | "fine" | "none" | "retry", number>>;
  covers: FoundCover[];
}

export type CoverChoice = "new" | "current";

const albumPath = (id: string) => `/v1/admin/covers/${encodeURIComponent(id)}`;

export async function getCovers(): Promise<CoverReport> {
  const res = await apiFetch("/v1/admin/covers");
  if (!res.ok) throw new Error(`could not load the covers (HTTP ${res.status})`);
  return (await res.json()) as CoverReport;
}

export async function chooseCover(albumId: string, use: CoverChoice): Promise<void> {
  const res = await apiFetch(albumPath(albumId), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ use }),
  });
  if (!res.ok) throw new Error(`could not save your choice (HTTP ${res.status})`);
}

/** One side of a comparison at full size. An `<img>` can't send headers. */
export function coverSideUrl(albumId: string, side: CoverChoice): string {
  const token = readTokens()?.accessToken ?? "";
  return `${albumPath(albumId)}/${side}?access_token=${encodeURIComponent(token)}`;
}
