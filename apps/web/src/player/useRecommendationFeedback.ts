// Hook backing the player's thumb-up / thumb-down widget.
//
// State machine for a single track:
//   - `vote`: what we believe the user has voted in this session.
//   - `cast(next)`: optimistically apply `next`, POST to gateway,
//     reconcile against the server-returned totals.
//
// Votes are remembered per listening session (votes.ts), so the thumb is still
// lit after a reload or when the track plays a second time.
//
// Errors are swallowed (best-effort signal capture). The next user
// gesture will re-emit; we don't want a transient 500 to lock the
// widget out of further votes.

import { useCallback, useEffect, useState } from "react";
import { submitFeedback, type FeedbackVote } from "../api/recommend";
import { getSessionId } from "../rum/session";
import { useSync } from "../sync/SyncContext";
import { loadVote, saveVote } from "./votes";

export interface FeedbackHookState {
  vote: FeedbackVote;
  /** True while a POST is in flight. The buttons disable so a
   *  double-click doesn't double-fire. */
  pending: boolean;
  /** Cast a vote. Passing the *current* vote toggles it off (the
   *  user clicks an already-active thumb to undo). */
  cast: (next: "up" | "down") => void;
}

export function useRecommendationFeedback(
  trackId: string | undefined,
): FeedbackHookState {
  const { state } = useSync();
  const [vote, setVote] = useState<FeedbackVote>(null);
  const [pending, setPending] = useState(false);

  // The recommend-session id lets the gateway scope the downvote-exclusion to
  // the current listening context. The RUM session id is the fallback when no
  // session is active; the vote is still recorded for diagnostics.
  const sessionId = state.playback.session_anchor?.session_id ?? getSessionId();

  useEffect(() => {
    setVote(trackId ? loadVote(sessionId, trackId) : null);
  }, [sessionId, trackId]);

  const cast = useCallback(
    (next: "up" | "down") => {
      if (!trackId || pending) return;
      // Toggle-off: clicking the already-active thumb clears the vote.
      const target: FeedbackVote = vote === next ? null : next;
      // Optimistic update — the widget should feel instant.
      setVote(target);
      saveVote(sessionId, trackId, target);
      setPending(true);
      void submitFeedback({
        trackId,
        vote: target,
        sessionId,
      })
        .catch(() => {
          // Roll back the optimistic update on failure so the UI
          // matches what the server actually persisted.
          setVote(vote);
          saveVote(sessionId, trackId, vote);
        })
        .finally(() => setPending(false));
    },
    [trackId, vote, pending, sessionId],
  );

  return { vote, pending, cast };
}
