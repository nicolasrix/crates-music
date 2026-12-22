// Wrapper for the gateway's gateway-owned like/dislike, for any rateable
// library entity (track, album, or artist):
//   PUT /v1/library/rating   — set or clear one entity's verdict
//   GET /v1/library/ratings  — every rated entity (kind + id + verdict)
//
// This is *our* taste store, deliberately not Subsonic star/unstar — the
// gateway never writes back to Navidrome. Distinct from the recommendation
// thumbs (api/recommend.ts): this rates the entity itself and is durable.
// A disliked album/artist excludes all its tracks from play; a like boosts
// them (track > album > artist contribution, applied server-side).

import { apiFetch } from "./http";

/** A durable verdict. `null` is neutral (no rating). */
export type Rating = "like" | "dislike" | null;

/** What a rating applies to. Matches the gateway's `kind` wire field. */
export type EntityKind = "track" | "album" | "artist";

export interface RatingRow {
  kind: EntityKind;
  id: string;
  rating: "like" | "dislike";
}

/** Fetch every rated entity. Kind + id + verdict only; the caller hydrates
 *  titles/art client-side (the gateway's metadata lacks cover art). */
export async function getRatings(): Promise<RatingRow[]> {
  const res = await apiFetch("/v1/library/ratings");
  if (!res.ok) throw new Error(`ratings HTTP ${res.status}`);
  const body = (await res.json()) as { ratings: RatingRow[] };
  return body.ratings;
}

/** Set (`"like"`/`"dislike"`) or clear (`null`) one entity's rating. */
export async function putRating(
  kind: EntityKind,
  id: string,
  rating: Rating,
): Promise<void> {
  const res = await apiFetch("/v1/library/rating", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind, id, rating }),
  });
  if (!res.ok) throw new Error(`rating HTTP ${res.status}`);
}
