//! `GET /v1/recommend/station`: natural-language playlists.

use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use music_core::TrackId;
use music_recommend::provenance::{RecommendationItemRecord, RecommendationKind};
use serde::{Deserialize, Serialize};

use super::preference::disliked_exclusions;
use super::provenance::record_provenance;
use super::{MAX_N, RecommendItem, default_n};
use crate::principal::AuthPrincipal;
use crate::state::AppState;

// --- /v1/recommend/station -------------------------------------------
//
// "Give me a playlist for `sunny afternoon`." We embed the text on the
// hot path (single round-trip to the sidecar) and reuse the same
// content-ANN as /next.
//
// Length cap: the CLAP text encoder is happy with short prompts; long
// essays don't make better playlists. Refuse at 500 chars so a bad
// client can't push large bodies through.

const MAX_TEXT_LEN: usize = 500;

#[derive(Debug, Deserialize)]
pub struct RecommendStationQuery {
    pub text: String,
    #[serde(default = "default_n")]
    pub n: usize,
}

#[derive(Debug, Serialize)]
pub struct RecommendStationResponse {
    pub query: String,
    pub model_version: Option<String>,
    pub results: Vec<RecommendItem>,
}

#[tracing::instrument(
    name = "recommend.station",
    skip_all,
    fields(
        text_len = q.text.len(),
        n = tracing::field::Empty,
        results = tracing::field::Empty,
    ),
)]
pub async fn station(
    State(state): State<AppState>,
    AuthPrincipal(principal): AuthPrincipal,
    Query(q): Query<RecommendStationQuery>,
) -> Result<Json<RecommendStationResponse>, (StatusCode, &'static str)> {
    // Dislike exclusions + provenance are scoped to the room's host user
    // (PR E); a guest reads the host's profile read-only.
    let room = principal.room_id();
    let trimmed = q.text.trim();
    if trimmed.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "text must not be empty"));
    }
    if trimmed.len() > MAX_TEXT_LEN {
        return Err((StatusCode::BAD_REQUEST, "text too long"));
    }
    if q.n == 0 {
        return Err((StatusCode::BAD_REQUEST, "n must be >= 1"));
    }
    let n = q.n.min(MAX_N);
    tracing::Span::current().record("n", n);

    // Embedder must be reachable AND loaded. We could also accept a
    // probed-but-loading sidecar and let the embed call return 503,
    // but the explicit upfront check gives the client a clearer error.
    let Some(client) = state.embedder().client() else {
        return Err((StatusCode::SERVICE_UNAVAILABLE, "embedder not configured"));
    };
    if !state.embedder().ready() {
        return Err((StatusCode::SERVICE_UNAVAILABLE, "embedder not ready"));
    }

    let model_version = state.recommend_model_version().clone();
    let embed = client.embed_text(trimmed).await.map_err(|e| {
        tracing::warn!(error = %e, "recommend.station: embed_text failed");
        (StatusCode::BAD_GATEWAY, "embedder error")
    })?;

    // Text path: whiten via the cross-modal text mean so the query lands
    // in the same whitened space as the stored audio vectors. Falls back
    // to the audio transform (and to identity) when whitening / text_mean
    // aren't installed. Disliked tracks are hard-excluded (always-on).
    let exclude: Vec<TrackId> = disliked_exclusions(&state, room)
        .await
        .into_iter()
        .collect();
    let results = state
        .ann()
        .query_text(&embed.vector, n, &exclude)
        .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "ann query failed"))?;
    tracing::Span::current().record("results", results.len());

    let prov_items = results
        .iter()
        .map(|r| {
            RecommendationItemRecord::new(r.track_id.as_str(), Some(r.similarity))
                .with_features(serde_json::json!({ "similarity": r.similarity }))
        })
        .collect();
    record_provenance(
        &state,
        room,
        RecommendationKind::Station,
        None,
        None,
        Some(trimmed.to_string()),
        serde_json::json!({ "n": n }),
        false,
        prov_items,
    )
    .await;

    Ok(Json(RecommendStationResponse {
        query: trimmed.to_string(),
        model_version: Some(model_version.as_str().to_string()),
        results: results
            .into_iter()
            .map(|r| RecommendItem {
                track_id: r.track_id.into_inner(),
                similarity: r.similarity,
            })
            .collect(),
    }))
}
