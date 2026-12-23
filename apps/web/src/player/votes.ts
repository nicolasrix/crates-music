// Which recommendations have been voted on, so the thumbs still show it after a
// reload. A vote counts for one song in one listening session, as on the gateway.

import type { FeedbackVote } from "../api/recommend";

const STORAGE_KEY = "crates-music.feedback";
const KEEP = 300;

type Entry = [key: string, vote: "up" | "down"];

const keyOf = (sessionId: string, trackId: string) => `${sessionId}:${trackId}`;

function read(): Entry[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter(isEntry) : [];
  } catch {
    return [];
  }
}

const isEntry = (e: unknown): e is Entry =>
  Array.isArray(e) && typeof e[0] === "string" && (e[1] === "up" || e[1] === "down");

export function loadVote(sessionId: string, trackId: string): FeedbackVote {
  const key = keyOf(sessionId, trackId);
  return read().find(([k]) => k === key)?.[1] ?? null;
}

export function saveVote(sessionId: string, trackId: string, vote: FeedbackVote): void {
  const key = keyOf(sessionId, trackId);
  const others = read().filter(([k]) => k !== key);
  const next: Entry[] = vote ? [...others, [key, vote]] : others;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next.slice(-KEEP)));
  } catch {
    /* private mode or full: the vote itself still reaches the gateway */
  }
}
