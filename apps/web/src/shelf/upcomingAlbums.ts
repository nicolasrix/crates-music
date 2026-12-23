import type { Track } from "../api/types";
import type { PlaybackState } from "../sync/types";

export interface UpcomingAlbum {
  /** Queue position of the album's first upcoming song. */
  index: number;
  track: Track;
}

/** The albums the queue moves on to after the playing one, in order. */
export function upcomingAlbums(
  { queue, now_playing_index }: Pick<PlaybackState, "queue" | "now_playing_index">,
  trackMeta: ReadonlyMap<string, Track>,
  max: number,
): UpcomingAlbum[] {
  if (now_playing_index === null) return [];
  const playing = queue.items[now_playing_index];
  const seen = new Set([playing && trackMeta.get(playing.track_id)?.albumId]);
  const out: UpcomingAlbum[] = [];
  for (let i = now_playing_index + 1; i < queue.items.length; i++) {
    if (out.length === max) break;
    const track = trackMeta.get(queue.items[i]!.track_id);
    if (!track?.albumId || seen.has(track.albumId)) continue;
    seen.add(track.albumId);
    out.push({ index: i, track });
  }
  return out;
}
