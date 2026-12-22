//! `GET /v1/recommend/next`: single-seed nearest neighbours.

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use music_core::TrackId;
use music_recommend::provenance::{RecommendationItemRecord, RecommendationKind};
use serde::{Deserialize, Serialize};

use super::preference::{affinity_bonuses, disliked_exclusions, rescore_ctx};
use super::provenance::record_provenance;
use super::seed::lookup_seed_vector;
use super::slate::MMR_POOL_BUFFER_FACTOR;
use super::{MAX_N, RecommendItem, default_n};
use crate::principal::AuthPrincipal;
use crate::state::AppState;

#[derive(Debug, Deserialize)]
pub struct RecommendNextQuery {
    pub seed: String,
    #[serde(default = "default_n")]
    pub n: usize,
}

#[derive(Debug, Serialize)]
pub struct RecommendNextResponse {
    pub seed: String,
    pub model_version: Option<String>,
    pub degraded: bool,
    pub results: Vec<RecommendItem>,
}

#[tracing::instrument(
    name = "recommend.next",
    skip_all,
    fields(
        seed = %q.seed,
        n = tracing::field::Empty,
        seed_source = tracing::field::Empty,
        results = tracing::field::Empty,
    ),
)]
pub async fn next(
    State(state): State<AppState>,
    AuthPrincipal(principal): AuthPrincipal,
    Query(q): Query<RecommendNextQuery>,
) -> Result<Json<RecommendNextResponse>, (StatusCode, &'static str)> {
    if q.n == 0 {
        return Err((StatusCode::BAD_REQUEST, "n must be >= 1"));
    }
    // All taste reads are scoped to the room's host user, so a guest gets
    // the host's personalised recs read-only (PR E).
    let room = principal.room_id();
    let n = q.n.min(MAX_N);
    tracing::Span::current().record("n", n);
    let seed_id = TrackId::from(q.seed.clone());
    let model_version = state.recommend_model_version().clone();

    let (seed_vector, source) = lookup_seed_vector(
        state.ann(),
        state.embedding_store(),
        &seed_id,
        &model_version,
    )
    .await;
    tracing::Span::current().record("seed_source", source);
    let Some(vector) = seed_vector else {
        return Err((StatusCode::NOT_FOUND, "seed not embedded"));
    };

    // `/next` is the raw acoustic top-K path (no MMR). We always over-fetch
    // and re-rank by `similarity + bonus` (durable-like boost, always-on,
    // plus the gated decayed-affinity preference), then truncate — so a
    // track the listener loves that sits just outside the raw top-N can be
    // pulled in. The bonus map is empty only when nothing in the pool is
    // liked *and* preference is off, in which case the stable sort is a
    // no-op and results are the plain acoustic top-N.
    //
    // The seed itself is always excluded; disliked tracks are hard-excluded
    // here too (always-on, independent of preference).
    let rescore = rescore_ctx(&state, room).await;
    let mut exclude: Vec<TrackId> = vec![seed_id.clone()];
    exclude.extend(disliked_exclusions(&state, room).await);
    // NB: the autoplay recency/serve-cooldown exclusion is deliberately NOT
    // applied here. `/next` is a one-shot "more like this seed" surface that
    // clients re-invoke on the same seed; suppressing everything it just
    // served would empty the pool. Anti-repetition lives on the autoplay
    // refill path (`from-seeds`) instead.
    let fetch_n = n.saturating_mul(MMR_POOL_BUFFER_FACTOR);
    let mut results = state
        .ann()
        .query_excluding(&vector, fetch_n, &exclude)
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "ann query failed"))?;

    let ids: Vec<TrackId> = results.iter().map(|r| r.track_id.clone()).collect();
    let bonuses = affinity_bonuses(&rescore, &ids).await;
    rescore_ann_by_preference(&mut results, &bonuses);
    results.truncate(n);
    tracing::Span::current().record("results", results.len());

    let prov_items = results
        .iter()
        .map(|r| {
            let bonus = bonuses.get(&r.track_id).copied().unwrap_or(0.0);
            RecommendationItemRecord::new(r.track_id.as_str(), Some(r.similarity + bonus))
                .with_features(serde_json::json!({
                    "similarity": r.similarity,
                    "affinity_bonus": bonus,
                }))
        })
        .collect();
    record_provenance(
        &state,
        room,
        RecommendationKind::Next,
        None,
        Some(vec![q.seed.clone()]),
        None,
        serde_json::json!({ "n": n }),
        false,
        prov_items,
    )
    .await;

    Ok(Json(RecommendNextResponse {
        seed: q.seed,
        model_version: Some(model_version.as_str().to_string()),
        degraded: false,
        results: results
            .into_iter()
            .map(|r| RecommendItem {
                track_id: r.track_id.into_inner(),
                similarity: r.similarity,
            })
            .collect(),
    }))
}

/// Stable re-rank of raw ANN results by `similarity + preference bonus`,
/// descending. Used by the non-MMR `/next` path. The sort is stable, so
/// candidates that tie on the blended score keep their ANN
/// (similarity-descending) order — preference only reorders genuine
/// near-ties, never reshuffles the relevance backbone.
fn rescore_ann_by_preference(
    results: &mut [music_recommend::ann::AnnQueryResult],
    bonuses: &HashMap<TrackId, f32>,
) {
    results.sort_by(|a, b| {
        let blended = |r: &music_recommend::ann::AnnQueryResult| {
            r.similarity + bonuses.get(&r.track_id).copied().unwrap_or(0.0)
        };
        blended(b)
            .partial_cmp(&blended(a))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
}
