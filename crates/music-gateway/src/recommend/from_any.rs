//! `POST /v1/recommend/from-any`: first indexed seed wins.

use axum::Json;
use axum::extract::State;
use axum::extract::rejection::JsonRejection;
use axum::http::StatusCode;
use music_core::TrackId;
use music_recommend::provenance::{RecommendationItemRecord, RecommendationKind};
use serde::{Deserialize, Serialize};

use super::filter_stats::{FilterStats, record_call_summary, record_filter_stats};
use super::from_seeds::{DiversityModeWire, QueueContext};
use super::preference::{disliked_exclusions, rescore_ctx};
use super::provenance::record_provenance;
use super::seed::lookup_seed_vector;
use super::slate::apply_queue_filter_to_ann;
use super::{FILTER_BUFFER_FACTOR, MAX_N, MAX_QUEUE, MAX_SEEDS, RecommendItem, default_n};
use crate::principal::AuthPrincipal;
use crate::state::AppState;

// --- /v1/recommend/from-any ------------------------------------------
//
// First-indexed-wins single-seed fallback. The web client previously
// did this by looping over candidates and catching SeedNotEmbeddedError
// from each. Move the loop server-side so a 12-track album is one
// round-trip, not up to 12.

#[derive(Debug, Deserialize)]
pub struct FromAnyRequest {
    pub candidate_seeds: Vec<String>,
    #[serde(default = "default_n")]
    pub n: usize,
    /// See [`QueueContext`] — same semantics as in [`FromSeedsRequest`].
    #[serde(default)]
    pub queue_context: Option<QueueContext>,
    /// See `session_id` on [`FromSeedsRequest`].
    #[serde(default)]
    pub session_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct FromAnyResponse {
    pub seed_used: String,
    pub model_version: Option<String>,
    pub degraded: bool,
    pub results: Vec<RecommendItem>,
}

#[tracing::instrument(
    name = "recommend.from_any",
    skip_all,
    fields(
        candidates_total = tracing::field::Empty,
        candidates_tried = tracing::field::Empty,
        seed_used = tracing::field::Empty,
        requested_n = tracing::field::Empty,
        results = tracing::field::Empty,
        shortfall_reason = tracing::field::Empty,
        result_track_ids_json = tracing::field::Empty,
        filter_capped = tracing::field::Empty,
        filter_dropped_artist = tracing::field::Empty,
        filter_dropped_dedup = tracing::field::Empty,
        filter_dropped_max_sim = tracing::field::Empty,
        filter_admitted_min_sim = tracing::field::Empty,
        filter_admitted_max_sim = tracing::field::Empty,
        filter_sim_gap = tracing::field::Empty,
        filter_admitted_sims_json = tracing::field::Empty,
        filter_dropped_sims_json = tracing::field::Empty,
    ),
)]
#[allow(clippy::too_many_lines)] // First-wins loop + filter dispatch +
// provenance capture + serialization at the HTTP boundary; splitting
// obscures the request lifecycle.
pub async fn from_any(
    State(state): State<AppState>,
    AuthPrincipal(principal): AuthPrincipal,
    payload: Result<Json<FromAnyRequest>, JsonRejection>,
) -> Result<Json<FromAnyResponse>, (StatusCode, &'static str)> {
    let Json(req) = payload.map_err(|_| (StatusCode::BAD_REQUEST, "invalid JSON body"))?;
    // Taste reads scoped to the room's host user (PR E).
    let room = principal.room_id();

    if req.candidate_seeds.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "candidate_seeds must not be empty"));
    }
    if req.candidate_seeds.len() > MAX_SEEDS {
        return Err((StatusCode::BAD_REQUEST, "too many candidate_seeds"));
    }
    if req.n == 0 {
        return Err((StatusCode::BAD_REQUEST, "n must be >= 1"));
    }
    if let Some(qc) = &req.queue_context
        && qc.queue_track_ids.len() > MAX_QUEUE
    {
        return Err((StatusCode::BAD_REQUEST, "too many queue_track_ids"));
    }
    let n = req.n.min(MAX_N);
    // Same buffer rationale as in from_seeds: ask the ANN for a wider
    // top-K so the post-filter walk has room.
    let internal_n = if req.queue_context.is_some() {
        n.saturating_mul(FILTER_BUFFER_FACTOR).min(MAX_N)
    } else {
        n
    };
    tracing::Span::current().record("candidates_total", req.candidate_seeds.len());

    let model_version = state.recommend_model_version().clone();

    // Build the ANN exclusion list once: the chosen seed *plus* any
    // queue ids the client gave us (minus now-playing) *plus* any
    // tracks downvoted in the current recommend-session. Snapshot
    // once — `query_excluding` takes a slice.
    let mut queue_excludes: Vec<TrackId> = match &req.queue_context {
        Some(qc) => qc
            .queue_track_ids
            .iter()
            .filter(|id| Some(id.as_str()) != qc.now_playing_track_id.as_deref())
            .map(|s| TrackId::from(s.as_str()))
            .collect(),
        None => Vec::new(),
    };
    if let Some(sid) = req.session_id.as_deref()
        && !sid.is_empty()
    {
        // Same best-effort policy as in from_seeds: a feedback lookup
        // failure must not surface to the user.
        if let Ok(downvoted) = state.feedback().downvoted_in_session(sid).await {
            queue_excludes.extend(downvoted);
        }
    }
    // Disliked tracks are hard-excluded (always-on, independent of preference).
    queue_excludes.extend(disliked_exclusions(&state, room).await);

    // Try candidates in order, return first one with an ANN entry. Mirrors
    // the TS `startStationFromAny` semantics exactly: first-wins.
    let mut tried = 0usize;
    for cand in &req.candidate_seeds {
        tried += 1;
        let seed_id = TrackId::from(cand.as_str());
        let (vec, _src) = lookup_seed_vector(
            state.ann(),
            state.embedding_store(),
            &seed_id,
            &model_version,
        )
        .await;
        let Some(vector) = vec else {
            continue;
        };

        // Build the exclude slice for this query: seed + queue items.
        let mut excludes_for_query: Vec<TrackId> = Vec::with_capacity(queue_excludes.len() + 1);
        excludes_for_query.push(seed_id.clone());
        excludes_for_query.extend(queue_excludes.iter().cloned());

        let results = state
            .ann()
            .query_excluding(&vector, internal_n, &excludes_for_query)
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "ann query failed"))?;

        let rescore = rescore_ctx(&state, room).await;
        let (filtered, filter_stats) = match &req.queue_context {
            Some(qc) => {
                apply_queue_filter_to_ann(
                    state.metadata_store(),
                    state.ann(),
                    qc,
                    results,
                    n,
                    &rescore,
                )
                .await
            }
            None => (results, FilterStats::default()),
        };

        tracing::Span::current().record("candidates_tried", tried);
        tracing::Span::current().record("seed_used", cand.as_str());
        tracing::Span::current().record("results", filtered.len());
        record_filter_stats(&filter_stats);
        let result_ids: Vec<&str> = filtered.iter().map(|r| r.track_id.as_str()).collect();
        record_call_summary(n, &result_ids, &filter_stats);

        let qc = req.queue_context.as_ref();
        let diversity_mode = qc.and_then(|c| c.diversity_mode.as_ref()).map(|m| match m {
            DiversityModeWire::HardCap => "hard_cap",
            DiversityModeWire::Mmr => "mmr",
            DiversityModeWire::Off => "off",
        });
        let prov_params = serde_json::json!({
            "requested_n": n,
            "candidates_total": req.candidate_seeds.len(),
            "seed_used": cand,
            "diversity": {
                "mode": diversity_mode,
                "mmr_lambda": qc.and_then(|c| c.mmr_lambda),
                "artist_penalty_weight": qc.and_then(|c| c.artist_penalty_weight),
                "max_per_artist": qc.and_then(|c| c.max_per_artist),
                "queue_len": qc.map(|c| c.queue_track_ids.len()),
            },
        });
        let prov_items = filtered
            .iter()
            .map(|r| {
                RecommendationItemRecord::new(r.track_id.as_str(), Some(r.similarity))
                    .with_features(serde_json::json!({ "similarity": r.similarity }))
            })
            .collect();
        record_provenance(
            &state,
            room,
            RecommendationKind::FromAny,
            req.session_id.clone(),
            Some(req.candidate_seeds.clone()),
            None,
            prov_params,
            false,
            prov_items,
        )
        .await;

        return Ok(Json(FromAnyResponse {
            seed_used: cand.clone(),
            model_version: Some(model_version.as_str().to_string()),
            degraded: false,
            results: filtered
                .into_iter()
                .map(|r| RecommendItem {
                    track_id: r.track_id.into_inner(),
                    similarity: r.similarity,
                })
                .collect(),
        }));
    }

    tracing::Span::current().record("candidates_tried", tried);
    Err((StatusCode::NOT_FOUND, "no candidate seed is indexed"))
}
